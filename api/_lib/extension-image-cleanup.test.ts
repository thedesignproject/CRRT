import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('./supabase.js', () => ({ getServiceSupabase: vi.fn() }))
import { getServiceSupabase } from './supabase.js'
import { processExtensionImageCleanup, processPublicImageCleanup } from './extension-image-cleanup.js'

function setup(responses: unknown[], remove = vi.fn().mockResolvedValue({ error: null })) {
  const queries: any[] = []
  const from = vi.fn(() => {
    const result = responses.shift()
    const q: any = { then: (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject) }
    for (const method of ['select', 'in', 'lte', 'order', 'limit', 'delete', 'eq', 'update', 'not', 'gt', 'abortSignal']) q[method] = vi.fn(() => q)
    queries.push(q)
    return q
  })
  const bucket = vi.fn(() => ({ remove }))
  vi.mocked(getServiceSupabase).mockReturnValue({ from, storage: { from: bucket } } as never)
  return { queries, from, remove, bucket }
}
beforeEach(() => { vi.restoreAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}) })
it('removes only persisted deleted paths and acknowledges after storage success', async () => {
  const fake = setup([{ data: [{ storage_path: 'u/a.png', attempts: 0 }] }, {}])
  await processExtensionImageCleanup(['u/a.png'])
  expect(fake.queries[0].in).toHaveBeenCalledWith('storage_path', ['u/a.png'])
  expect(fake.remove).toHaveBeenCalledExactlyOnceWith(['u/a.png'])
  expect(fake.queries[1].delete).toHaveBeenCalledOnce()
  expect(fake.queries[1].eq.mock.calls).toEqual([['storage_path', 'u/a.png'], ['attempts', 0]])
})
it('cron reads at most 100 due jobs, and handles null/empty queues', async () => {
  const fake = setup([{ data: null }])
  await processExtensionImageCleanup()
  expect(fake.queries[0].lte).toHaveBeenCalledWith('next_attempt_at', expect.any(String))
  expect(fake.queries[0].order).toHaveBeenCalledWith('next_attempt_at')
  expect(fake.queries[0].limit).toHaveBeenCalledWith(100)
  expect(fake.remove).not.toHaveBeenCalled()
})
it.each(['storage', 'network', 'ack'])('keeps a durable retry after %s failure', async (failure) => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-14T00:00:00Z'))
  const remove = vi.fn()
  if (failure === 'network') remove.mockRejectedValueOnce(new Error('network'))
  else remove.mockResolvedValueOnce({ error: failure === 'storage' ? { message: 'storage' } : null })
  const responses: unknown[] = [{ data: [{ storage_path: 'u/a.png', attempts: 8 }] }]
  if (failure === 'ack') responses.push({ error: { message: 'db' } })
  responses.push({})
  const fake = setup(responses, remove)
  await processExtensionImageCleanup()
  expect(fake.queries[fake.queries.length - 1].update).toHaveBeenCalledWith({ attempts: 9, next_attempt_at: '2026-10-14T01:00:00.000Z' })
  expect(fake.queries[fake.queries.length - 1].eq).toHaveBeenCalledWith('attempts', 8)
  vi.useRealTimers()
})
it('reports queue read and retry persistence failures while retaining the job', async () => {
  setup([{ error: { message: 'read down' } }])
  await expect(processExtensionImageCleanup()).rejects.toThrow('read down')
  const fake = setup([{ data: [{ storage_path: 'a', attempts: 0 }] }, { error: { message: 'retry down' } }], vi.fn().mockResolvedValue({ error: { message: 'storage down' } }))
  await expect(processExtensionImageCleanup()).rejects.toThrow('retry down')
  expect(fake.queries[1].delete).not.toHaveBeenCalled()
})

const publicRoot = 'https://local.test/storage/v1/object/public/feedback-images/'
const publicJob = (name: string, attempts = 0) => ({ id: name, project_id: 'p', image_url: `${publicRoot}p/${name}.png`, attempts })
const signal = new AbortController().signal
it('reads a project once, to the last page, and removes only files no remaining comment shows', async () => {
  vi.stubEnv('SUPABASE_URL', 'https://local.test')
  const fake = setup([
    { data: [publicJob('a'), publicJob('b')] },
    { data: [{ id: '1', image_url: 'https://other.test/a.png' }] }, { data: [{ id: '2', image_url: `${publicRoot}p/%62.png` }] }, { data: [] }, {}, {},
  ])
  await processPublicImageCleanup(signal)
  expect(fake.queries[0].lte).toHaveBeenCalledWith('next_attempt_at', expect.any(String))
  expect(fake.queries[0].limit).toHaveBeenCalledWith(100)
  const reads = fake.queries.filter((q) => q.not.mock.calls.length)
  expect(reads.map((q) => [q.eq.mock.calls, q.gt.mock.calls])).toEqual([[], ['1'], ['2']].map((last) => [[['project_id', 'p']], last.map((id) => ['id', id])]))
  expect(reads.every((q) => q.order.mock.calls[0][0] === 'id' && q.abortSignal.mock.calls[0][0] === signal)).toBe(true)
  expect(fake.bucket.mock.calls).toEqual([['feedback-images']])
  expect(fake.remove).toHaveBeenCalledExactlyOnceWith(['p/a.png'])
  expect(fake.queries.filter((q) => q.delete.mock.calls.length).map((q) => q.eq.mock.calls[0]).sort()).toEqual([['id', 'a'], ['id', 'b']])
})
it('finishes a public job that names none of our files without reading comments', async () => {
  const fake = setup([{ data: [{ ...publicJob('a'), image_url: 'not a url' }] }, {}])
  await processPublicImageCleanup(signal)
  expect(fake.remove).not.toHaveBeenCalled()
  expect(fake.queries[1].delete).toHaveBeenCalledOnce()
})
it('keeps the files and retries each job when the comments cannot all be read', async () => {
  vi.stubEnv('SUPABASE_URL', 'https://local.test')
  const fake = setup([{ data: [publicJob('a'), publicJob('b', 3)] }, { data: [{ id: '1', image_url: 'https://other.test/a.png' }] }, { error: { message: 'read down' } }, {}, {}])
  await processPublicImageCleanup(signal)
  expect(fake.remove).not.toHaveBeenCalled()
  expect(fake.queries.flatMap((q) => q.update.mock.calls.map(([change]: any) => change.attempts))).toEqual([1, 4])
  expect(fake.queries.flatMap((q) => q.delete.mock.calls)).toEqual([])
})
it('starts no more public jobs once its time is up, and reports a failed queue read', async () => {
  const fake = setup([{ data: [publicJob('a')] }])
  await processPublicImageCleanup(AbortSignal.abort())
  expect(fake.queries).toHaveLength(1)
  setup([{ error: { message: 'queue down' } }])
  await expect(processPublicImageCleanup(signal)).rejects.toThrow('queue down')
})
