import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('./supabase.js', () => ({ getServiceSupabase: vi.fn() }))
import { getServiceSupabase } from './supabase.js'
import { protectProjectScreenshots } from './private-project.js'
const row = { id: 'c', image_url: 'https://local.test/storage/v1/object/public/feedback-images/p/a.png', screenshot_storage_path: null }
let db: any, storage: any, query: any
beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', 'https://local.test')
  query = { not: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), range: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(), upsert: vi.fn().mockReturnThis(), then: (yes: any) => Promise.resolve({ data: [row], error: null }).then(yes) }
  storage = { download: vi.fn().mockResolvedValue({ data: new Blob(['image'], { type: 'image/png' }), error: null }), upload: vi.fn().mockResolvedValue({ error: null }), remove: vi.fn().mockResolvedValue({ error: null }) }
  db = { from: vi.fn(() => query), storage: { from: vi.fn(() => storage) } }
  vi.mocked(getServiceSupabase).mockReturnValue(db)
})
it('copies old images, records recovery state, deletes public objects and clears public links', async () => {
  await protectProjectScreenshots('p')
  expect(storage.upload).toHaveBeenCalledWith('widget/c', expect.any(Blob), { contentType: 'image/png', upsert: true })
  expect(storage.remove).toHaveBeenCalledWith(['p/a.png'])
  expect(query.update).toHaveBeenCalledWith({ screenshot_storage_path: 'widget/c' })
  expect(query.update).toHaveBeenCalledWith({ image_url: null })
})
it('retries removal without copying twice, and skips comments without images', async () => {
  query.then = (yes: any) => Promise.resolve({ data: [{ ...row, screenshot_storage_path: 'protected' }, { image_url: null }], error: null }).then(yes)
  await protectProjectScreenshots('p')
  expect(storage.download).not.toHaveBeenCalled()
  expect(storage.remove).toHaveBeenCalledOnce()
  query.then = (yes: any) => Promise.resolve({ data: null, error: null }).then(yes)
  await protectProjectScreenshots('p')
})
it.each(['https://other.test/a.png', 'https://local.test/unrecognized', 'https://local.test/storage/v1/object/public/feedback-images/other/a.png'])('refuses unsupported image locations: %s', async (image_url) => {
  query.then = (yes: any) => Promise.resolve({ data: [{ ...row, image_url }], error: null }).then(yes)
  await expect(protectProjectScreenshots('p')).rejects.toThrow(/Screenshot/)
  expect(storage.download).not.toHaveBeenCalled()
})
it.each(['download', 'upload', 'remove'] as const)('fails closed on %s errors', async (method) => {
  storage[method].mockResolvedValue({ error: new Error('failed') })
  await expect(protectProjectScreenshots('p')).rejects.toThrow(/Could not/)
})
it.each([0, 1, 2])('fails closed on database error at step %i', async (step) => {
  let call = 0
  query.then = (yes: any) => Promise.resolve({ data: [row], error: call++ === step ? new Error('failed') : null }).then(yes)
  await expect(protectProjectScreenshots('p')).rejects.toThrow(/Could not/)
})
it('rejects a missing download body', async () => {
  storage.download.mockResolvedValue({ data: null, error: null })
  await expect(protectProjectScreenshots('p')).rejects.toThrow('Could not read')
})

it('drains remaining public images without skipping rows when comments are deleted', async () => {
  let call = 0
  query.then = (yes: any) => Promise.resolve({ data: call++ ? [] : Array.from({ length: 100 }, () => ({ image_url: null })), error: null }).then(yes)
  await protectProjectScreenshots('p')
  expect(query.range).toHaveBeenNthCalledWith(2, 0, 99)
  expect(query.not).toHaveBeenCalledWith('image_url', 'is', null)
})

it.each(['p', 'MyApp', 'acme.com', 'my app'])('stores a copy named after the comment for project %s, and a retry reuses it', async (key) => {
  const old = `${key}/a.png`
  const stored = { ...row, image_url: encodeURI(`https://local.test/storage/v1/object/public/feedback-images/${old}`) }
  query.update.mockImplementation((change: object) => { Object.assign(stored, change); return query })
  query.then = (yes: any) => Promise.resolve({ data: [stored], error: null }).then(yes)
  storage.remove.mockResolvedValueOnce({ error: new Error('failed') })
  await expect(protectProjectScreenshots(key)).rejects.toThrow('Could not remove')
  await protectProjectScreenshots(key)
  expect(storage.download.mock.calls).toEqual([[old]])
  expect(storage.upload.mock.calls.map(([path]: [string]) => path)).toEqual(['widget/c'])
  expect(storage.remove.mock.calls).toEqual([[[old]], [[old]]])
  expect(stored).toMatchObject({ image_url: null, screenshot_storage_path: 'widget/c' })
})
it('keeps an existing stored path when finishing an earlier run', async () => {
  query.then = (yes: any) => Promise.resolve({ data: [{ ...row, screenshot_storage_path: 'widget/p/c' }], error: null }).then(yes)
  await protectProjectScreenshots('p')
  expect(storage.upload).not.toHaveBeenCalled()
  expect(query.update.mock.calls).toEqual([[{ image_url: null }]])
})
it.each([
  ['p', 'p/%2e%2e%2fother/a.png'], ['p', 'p/%2E%2E%2Fother%2Fa.png'], ['p', 'p/x%2f..%2f..%2fa.png'], ['p', 'p/a.png%3Fx'], ['p', 'p/a.png%23x'], ['p', 'p/%252e%252e/a.png'],
  ['..', '..%2fa.png'], ['../feedback-images', '..%2ffeedback-images%2fa.png'], ['q?x', 'q%3Fx/a.png'], ['h#x', 'h%23x/a.png'], ['%2e%2e/x', '%252e%252e/x/a.png'],
])('accepts only plain image paths inside the project', async (key, path) => {
  for (const screenshot_storage_path of [null, 'widget/p/c']) {
    query.then = (yes: any) => Promise.resolve({ data: [{ ...row, screenshot_storage_path, image_url: `https://local.test/storage/v1/object/public/feedback-images/${path}` }], error: null }).then(yes)
    await expect(protectProjectScreenshots(key)).rejects.toThrow('Screenshot is outside this project')
  }
  expect(storage.download).not.toHaveBeenCalled()
  expect(storage.upload).not.toHaveBeenCalled()
  expect(storage.remove).not.toHaveBeenCalled()
})
it('leaves a file in a nested folder to the project it belongs to', async () => {
  query.then = (yes: any) => Promise.resolve({ data: [{ ...row, image_url: row.image_url.replace('p/a.png', 'p/x/a.png') }], error: null }).then(yes)
  await expect(protectProjectScreenshots('p')).rejects.toThrow('Screenshot is outside this project')
  expect(storage.download).not.toHaveBeenCalled()
})
it('skips a comment whose file went away with it', async () => {
  storage.download.mockResolvedValue({ data: null, error: new Error('gone') })
  let call = 0
  query.then = (yes: any) => Promise.resolve({ data: call++ ? [] : [row], error: null }).then(yes)
  await protectProjectScreenshots('p')
  expect(storage.upload).not.toHaveBeenCalled()
  expect(query.update).not.toHaveBeenCalled()
})
it.each([null, new Error('failed')])('queues the copy of a comment deleted before it was linked (%s)', async (error) => {
  const responses = [{ data: [row], error: null }, { data: [], error: null }, { data: null, error }]
  query.then = (yes: any) => Promise.resolve(responses.shift()).then(yes)
  const run = protectProjectScreenshots('p')
  await (error ? expect(run).rejects.toThrow('Could not remove copied screenshot') : run)
  expect(db.from).toHaveBeenLastCalledWith('extension_image_cleanup_jobs')
  expect(query.upsert).toHaveBeenCalledWith({ storage_path: 'widget/c' }, { ignoreDuplicates: true })
  expect(storage.remove).not.toHaveBeenCalled()
})
