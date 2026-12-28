import type { LocalRecording } from './recording'

const DATABASE = 'crrt-record-demo'
const LEGACY_STORE = 'recordings'
const STORE = 'owned-recordings'
const OWNER_INDEX = 'ownerId'
const VERSION = 2
const memory = new Map<string, LocalRecording>()

function hasIndexedDb() {
  return typeof indexedDB !== 'undefined'
}

const ownerValue = (value: unknown) => typeof value === 'string' && value ? value : undefined

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      const store = db.createObjectStore(STORE, { keyPath: ['ownerId', 'id'] })
      store.createIndex(OWNER_INDEX, 'ownerId')
      if (!db.objectStoreNames.contains(LEGACY_STORE)) return
      const legacy = request.transaction!.objectStore(LEGACY_STORE).openCursor()
      legacy.onsuccess = () => {
        const cursor = legacy.result
        if (!cursor) return
        const recording = cursor.value as Omit<LocalRecording, 'ownerId'>
        const cloudOwner = ownerValue(recording.cloud?.authorId)
        const uploadOwner = ownerValue(recording.cloudUploadOwnerId)
        const ownerId = cloudOwner || uploadOwner
        // An unowned or conflicting capture stays in the legacy store, where it can only be downloaded.
        if (ownerId && (!cloudOwner || !uploadOwner || cloudOwner === uploadOwner)) {
          store.add({ ...recording, ownerId })
          cursor.delete()
        }
        cursor.continue()
      }
    }
    /* v8 ignore next -- browsers attach the underlying DOMException to failed IDB requests */
    request.onerror = () => reject(request.error ?? new Error('Could not open local recordings.'))
    request.onsuccess = () => resolve(request.result)
  })
}

async function transaction<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await database()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const request = operation(tx.objectStore(STORE))
    /* v8 ignore next -- browsers attach the underlying DOMException to failed IDB requests */
    request.onerror = () => reject(request.error ?? new Error('Local recording storage failed.'))
    tx.oncomplete = () => { db.close(); resolve(request.result) }
    tx.onabort = () => { db.close(); reject(new Error('Local recording storage was interrupted.')) }
    /* v8 ignore next -- browsers attach the underlying DOMException to failed IDB transactions */
    tx.onerror = () => reject(tx.error ?? new Error('Local recording storage failed.'))
  })
}

function requireOwner(ownerId: string) {
  if (typeof ownerId !== 'string' || !ownerId) throw new Error('A recording owner is required.')
}

function memoryKey(ownerId: string, id: string) {
  return JSON.stringify([ownerId, id])
}

export function saveLocalRecording(recording: LocalRecording) {
  requireOwner(recording.ownerId)
  if (!hasIndexedDb()) { memory.set(memoryKey(recording.ownerId, recording.id), recording); return Promise.resolve(recording.id) }
  return transaction('readwrite', (store) => store.put(recording))
}

export function getLocalRecording(ownerId: string, id: string) {
  requireOwner(ownerId)
  if (!hasIndexedDb()) return Promise.resolve(memory.get(memoryKey(ownerId, id)))
  return transaction<LocalRecording | undefined>('readonly', (store) => store.get([ownerId, id]))
}

export async function listLocalRecordings(ownerId: string) {
  requireOwner(ownerId)
  const recordings = hasIndexedDb()
    ? await transaction<LocalRecording[]>('readonly', (store) => store.index(OWNER_INDEX).getAll(ownerId))
    : [...memory.values()].filter(recording => recording.ownerId === ownerId)
  return recordings.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function deleteLocalRecording(ownerId: string, id: string) {
  requireOwner(ownerId)
  if (!hasIndexedDb()) { memory.delete(memoryKey(ownerId, id)); return Promise.resolve(undefined) }
  return transaction('readwrite', (store) => store.delete([ownerId, id]))
}

export type UnlinkedRecording = Pick<LocalRecording, 'id' | 'createdAt' | 'durationMs'>

// Captures the upgrade could not link to an account. Read-only: nothing writes to this store.
async function readUnlinked<T>(operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  if (!hasIndexedDb()) return undefined
  const db = await database()
  try {
    if (!db.objectStoreNames.contains(LEGACY_STORE)) return undefined
    return await new Promise<T>((resolve, reject) => {
      const request = operation(db.transaction(LEGACY_STORE, 'readonly').objectStore(LEGACY_STORE))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } finally { db.close() }
}

export async function listUnlinkedRecordings(): Promise<UnlinkedRecording[]> {
  const rows = await readUnlinked<LocalRecording[]>(store => store.getAll()) ?? []
  return rows.map(({ id, createdAt, durationMs }) => ({ id, createdAt, durationMs }))
}

export async function unlinkedRecordingMedia(id: string) {
  const recording = await readUnlinked<LocalRecording | undefined>(store => store.get(id))
  return [['', recording?.screenBlob], ['-camera', recording?.cameraBlob], ['-audio', recording?.audioBlob]]
    .filter((part): part is [string, Blob] => part[1] instanceof Blob && part[1].size > 0)
}
