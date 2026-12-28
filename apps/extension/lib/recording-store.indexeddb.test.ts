import { beforeEach, expect, it, vi } from 'vitest'
import type { LocalRecording } from './recording'

const rows = new Map<string, LocalRecording>()
const legacyRows = new Map<string, Omit<LocalRecording, 'ownerId'>>()
let upgrade = true
let hasLegacy = false
let openFailure = false
let requestFailure = false
let transactionFailure = false
let transactionAbort = false

function request(result?: unknown, error?: Error) {
  const value: Record<string, unknown> = { result, error: error ?? null, onsuccess: null, onerror: null }
  queueMicrotask(() => {
    const handler = error ? value.onerror : value.onsuccess
    if (typeof handler === 'function') handler({})
  })
  return value
}

const key = (ownerId: string, id: string) => JSON.stringify([ownerId, id])
const objectStore = {
  createIndex: vi.fn(),
  index: vi.fn(() => ({ getAll: (ownerId: string) => request([...rows.values()].filter(row => row.ownerId === ownerId)) })),
  add: vi.fn((value: LocalRecording) => rows.set(key(value.ownerId, value.id), value)),
  put(value: LocalRecording) { if (!requestFailure) rows.set(key(value.ownerId, value.id), value); return request(value.id) },
  get(id: string[]) { return request(rows.get(JSON.stringify(id)), requestFailure ? new Error('get failed') : undefined) },
  delete(id: string[]) { if (!requestFailure) rows.delete(JSON.stringify(id)); return request() },
}

const legacyStore = {
  getAll: () => request([...legacyRows.values()]),
  get: (id: string) => request(legacyRows.get(id), requestFailure ? new Error('get failed') : undefined),
  openCursor() {
    const pending = { result: null as unknown, onsuccess: null as (() => void) | null }
    const entries = [...legacyRows.entries()]
    const next = () => queueMicrotask(() => {
      const entry = entries.shift()
      pending.result = entry ? { value: entry[1], delete: () => legacyRows.delete(entry[0]), continue: next } : null
      pending.onsuccess?.()
    })
    next()
    return pending
  },
}

const database = {
  objectStoreNames: { contains: () => hasLegacy },
  createObjectStore: vi.fn(() => objectStore), close: vi.fn(),
  transaction: vi.fn((name: string, _mode: string) => {
    const tx: Record<string, unknown> = { objectStore: () => name === 'recordings' ? legacyStore : objectStore, oncomplete: null, onerror: null, error: new Error('transaction failed') }
    setTimeout(() => {
      const handler = transactionAbort ? tx.onabort : transactionFailure ? tx.onerror : tx.oncomplete
      if (typeof handler === 'function') handler({})
    })
    return tx
  }),
}

beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks()
  rows.clear(); legacyRows.clear(); upgrade = true; hasLegacy = false
  openFailure = false; requestFailure = false; transactionFailure = false; transactionAbort = false
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open: vi.fn(() => {
      const opened = {
        result: database, transaction: { objectStore: () => legacyStore },
        error: openFailure ? new Error('open failed') : null,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
      }
      queueMicrotask(() => {
        if (openFailure) opened.onerror?.()
        else {
          if (upgrade) { upgrade = false; opened.onupgradeneeded?.() }
          setTimeout(() => opened.onsuccess?.())
        }
      })
      return opened
    }),
  } })
})

const older: LocalRecording = {
  ownerId: 'ada', id: 'older', title: 'Older', source: 'tab', status: 'ready', durationMs: 1,
  createdAt: '2026-10-23', authorName: 'Ada', marks: [], transcript: [], transcriptionStatus: 'ready',
}

it('partitions IndexedDB reads, writes, and deletes by owner, even with the same recording ID', async () => {
  const store = await import('./recording-store')
  await store.saveLocalRecording(older)
  await store.saveLocalRecording({ ...older, id: 'newer', createdAt: '2026-10-24' })
  await store.saveLocalRecording({ ...older, ownerId: 'bea', title: 'Bea’s recording' })
  expect(database.createObjectStore).toHaveBeenCalledWith('owned-recordings', { keyPath: ['ownerId', 'id'] })
  expect((await store.listLocalRecordings('ada')).map((item) => item.id)).toEqual(['newer', 'older'])
  expect((await store.listLocalRecordings('bea')).map((item) => item.title)).toEqual(['Bea’s recording'])
  expect(await store.getLocalRecording('bea', 'newer')).toBeUndefined()
  await store.deleteLocalRecording('bea', 'newer')
  await store.deleteLocalRecording('bea', 'older')
  expect(await store.getLocalRecording('bea', 'older')).toBeUndefined()
  expect(await store.getLocalRecording('ada', 'older')).toEqual(older)
  expect(await store.getLocalRecording('ada', 'newer')).toBeDefined()
})

it('migrates recordings with a known owner and retains unowned or conflicting data in the legacy store', async () => {
  const store = await import('./recording-store')
  hasLegacy = true
  const { ownerId: _, ...legacy } = older
  const cloud = { id: 'remote', authorId: 'ada', shareId: null, uploads: {}, manifest: { version: 'record.v1' as const, durationMs: 1_000, events: [], artifacts: [] } }
  legacyRows.set('uploaded', { ...legacy, id: 'uploaded', cloud, screenBlob: new Blob(['previous media']) })
  legacyRows.set('staged', { ...legacy, id: 'staged', cloudUploadOwnerId: 'bea' })
  legacyRows.set('same', { ...legacy, id: 'same', cloud, cloudUploadOwnerId: 'ada' })
  legacyRows.set('unowned', { ...legacy, id: 'unowned' })
  legacyRows.set('conflicting', { ...legacy, id: 'conflicting', cloud, cloudUploadOwnerId: 'bea' })
  expect((await store.listLocalRecordings('ada')).map(row => row.id)).toEqual(['uploaded', 'same'])
  expect((await store.listLocalRecordings('bea')).map(row => row.id)).toEqual(['staged'])
  expect(await (await store.getLocalRecording('ada', 'uploaded'))?.screenBlob?.text()).toBe('previous media')
  expect(await store.getLocalRecording('bea', 'unowned')).toBeUndefined()
  expect([...legacyRows.keys()]).toEqual(['unowned', 'conflicting'])
})

it('reports database, request, and transaction failures', async () => {
  const store = await import('./recording-store')
  openFailure = true
  await expect(store.getLocalRecording('ada', 'x')).rejects.toThrow('open failed')
  openFailure = false; requestFailure = true
  await expect(store.getLocalRecording('ada', 'x')).rejects.toThrow('get failed')
  requestFailure = false; transactionFailure = true
  await expect(store.getLocalRecording('ada', 'x')).rejects.toThrow('transaction failed')
})

it('rejects an aborted transaction instead of reporting a durable save', async () => {
  const store = await import('./recording-store')
  transactionAbort = true
  await expect(store.getLocalRecording('ada', 'x')).rejects.toThrow('interrupted')
})

it('ignores damaged owner values without losing the rest of the upgrade', async () => {
  const store = await import('./recording-store')
  hasLegacy = true
  const { ownerId: _, ...legacy } = older
  const damaged = [{ id: 'ada' }, ['ada'], 7, '']
  damaged.forEach((authorId, index) => legacyRows.set(`damaged-${index}`, { ...legacy, id: `damaged-${index}`, cloud: { authorId } as never }))
  legacyRows.set('good', { ...legacy, id: 'good', cloudUploadOwnerId: 'ada' })
  expect((await store.listLocalRecordings('ada')).map(row => row.id)).toEqual(['good'])
  expect((await store.listUnlinkedRecordings()).map(row => row.id)).toEqual(['damaged-0', 'damaged-1', 'damaged-2', 'damaged-3'])
})

it('offers unlinked recordings as a date, a length and their original files only', async () => {
  const store = await import('./recording-store')
  await store.saveLocalRecording(older)
  expect(await store.listUnlinkedRecordings()).toEqual([])
  hasLegacy = true
  expect(await store.listUnlinkedRecordings()).toEqual([])
  const screenBlob = new Blob(['screen']), cameraBlob = new Blob(['camera']), audioBlob = new Blob(['audio'])
  const { ownerId: _, ...legacy } = older
  legacyRows.set('full', { ...legacy, id: 'full', screenBlob, cameraBlob, audioBlob })
  legacyRows.set('video', { ...legacy, id: 'video', screenBlob, cameraBlob: new Blob() })
  expect(await store.listUnlinkedRecordings()).toEqual(['full', 'video'].map(id => ({ id, createdAt: older.createdAt, durationMs: older.durationMs })))
  expect(await store.unlinkedRecordingMedia('full')).toEqual([['', screenBlob], ['-camera', cameraBlob], ['-audio', audioBlob]])
  expect(await store.unlinkedRecordingMedia('video')).toEqual([['', screenBlob]])
  expect(await store.unlinkedRecordingMedia('missing')).toEqual([])
  expect(database.transaction.mock.calls.filter(([name]) => name === 'recordings').every(([, mode]) => mode === 'readonly')).toBe(true)
  requestFailure = true
  await expect(store.unlinkedRecordingMedia('full')).rejects.toThrow('get failed')
})
