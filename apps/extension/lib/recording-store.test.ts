import { beforeEach, expect, it } from 'vitest'
import type { LocalRecording } from './recording'
import { deleteLocalRecording, getLocalRecording, listLocalRecordings, listUnlinkedRecordings, saveLocalRecording } from './recording-store'

const recording = (id: string, createdAt: string): LocalRecording => ({ ownerId: 'owner',
  id, createdAt, title: id, source: 'tab', status: 'ready', durationMs: 1_000,
  authorName: 'Tomás', marks: [], transcript: [], transcriptionStatus: 'ready',
})

beforeEach(async () => {
  const existing = await listLocalRecordings('owner')
  await Promise.all(existing.map((item) => deleteLocalRecording('owner', item.id)))
})

it('saves, sorts, reads, and deletes local recordings', async () => {
  await saveLocalRecording(recording('older', '2026-10-23T00:00:00Z'))
  await saveLocalRecording(recording('newer', '2026-10-24T00:00:00Z'))
  expect((await listLocalRecordings('owner')).map((item) => item.id)).toEqual(['newer', 'older'])
  expect((await getLocalRecording('owner', 'older'))?.title).toBe('older')
  await deleteLocalRecording('owner', 'older')
  expect(await getLocalRecording('owner', 'older')).toBeUndefined()
  expect(await listUnlinkedRecordings()).toEqual([])
})

it('partitions memory fallback and rejects missing owners', async () => {
  const first = recording('same', '2026-10-24T00:00:00Z')
  const second = { ...first, ownerId: 'other', title: 'Other' }
  await saveLocalRecording(first)
  await saveLocalRecording(second)
  expect(await getLocalRecording('owner', 'same')).toEqual(first)
  expect(await listLocalRecordings('other')).toEqual([second])
  await deleteLocalRecording('other', 'same')
  expect(await getLocalRecording('owner', 'same')).toEqual(first)
  expect(await listLocalRecordings('other')).toEqual([])
  await expect(listLocalRecordings(undefined!)).rejects.toThrow('owner')
  expect(() => getLocalRecording('', 'same')).toThrow('owner')
  expect(() => saveLocalRecording({ ...first, ownerId: '' })).toThrow('owner')
  expect(() => deleteLocalRecording('', 'same')).toThrow('owner')
})
