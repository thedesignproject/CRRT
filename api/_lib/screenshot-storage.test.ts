import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isPlainStoragePath, signScreenshot } from './screenshot-storage.js'
import { getServiceSupabase } from './supabase.js'

const fetchMock = vi.fn()
beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', 'https://storage.test')
  vi.stubEnv('SUPABASE_SECRET_KEY', 'test-key')
  fetchMock.mockReset().mockImplementation(async () => Response.json({ signedURL: '/object/sign/signed?token=t' }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it.each(['widget/0b0e.png', 'widget/acme/c', 'MyApp/1-a.png', 'acme.com/1-a.png', 'my app/1-a.png', 'a..b/1.png', 'café/1.png'])('signs the stored path: %s', async (path) => {
  const { data } = await signScreenshot(getServiceSupabase(), path)
  expect(data?.signedUrl).toBe('https://storage.test/storage/v1/object/sign/signed?token=t')
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(decodeURIComponent(new URL(fetchMock.mock.calls[0][0]).pathname)).toBe(`/storage/v1/object/sign/extension-feedback-images/${path}`)
})

it.each([
  '../other/1.png', '../../../../a/b?/1.png', 'p/../1.png', 'p/./1.png', 'p/..', '..', 'q?x/1.png', 'h#x/1.png', 'p?', 'p#',
  '%2e%2e/x/1.png', 'p/%2e%2e%2fx.png', 'p/%252e%252e/x.png', 'p\\..\\x.png', 'p/.\t./x.png', 'p/%', 'p/a.png ',
])('has no screenshot for a path that is not plain', async (path) => {
  expect(isPlainStoragePath(path)).toBe(false)
  expect(await signScreenshot(getServiceSupabase(), path)).toEqual({ data: null, error: { message: 'Object not found' } })
  expect(fetchMock).not.toHaveBeenCalled()
})
