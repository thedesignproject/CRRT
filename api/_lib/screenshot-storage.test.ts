import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import issueScreenshot from '../v1/comments/[commentId]/issue-screenshot.js'
import { listExtensionComments } from './extension-comments.js'
import { issueScreenshotToken } from './issue-screenshot.js'
import { isPlainStoragePath, signScreenshot } from './screenshot-storage.js'
import { listProjectComments } from './store.js'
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
  for (const stored of [path, `my%20app/${path}`, `${path}%20`]) {
    expect(await signScreenshot(getServiceSupabase(), stored)).toEqual({ data: null, error: { message: 'Object not found' } })
  }
  expect(fetchMock).not.toHaveBeenCalled()
})

it('shows older screenshots with an encoded space in lists and issue links', async () => {
  vi.stubEnv('WIDGET_AUTH_SECRET', 'test-secret')
  const signRoot = 'https://storage.test/storage/v1/object/sign/extension-feedback-images'
  const older = { id: '11111111-1111-4111-8111-111111111111', project_id: 'my%20app', url: 'https://example.test', element: 'body', x: 1, y: 1, screenshot_storage_path: 'my%20app/1-a.png', github_issue_url: 'https://github.com/acme/repo/issues/1' }
  const normal = { ...older, id: '22222222-2222-4222-8222-222222222222', screenshot_storage_path: 'widget/0b0e.png' }
  const signed: string[] = []
  fetchMock.mockImplementation(async (input: string) => {
    const url = new URL(input)
    if (url.pathname.startsWith('/rest/')) return Response.json(url.searchParams.has('id') ? [older] : [older, normal])
    signed.push(url.href)
    return Response.json({ signedURL: '/object/sign/ok' })
  })

  const both = [`${signRoot}/my%20app/1-a.png`, `${signRoot}/widget/0b0e.png`]
  expect((await listProjectComments('my%20app')).every(comment => comment.imageUrl)).toBe(true)
  expect(signed.splice(0).sort()).toEqual(both)
  expect((await listExtensionComments(older.id, { projectId: 'my%20app' })).items.every(comment => comment.screenshotUrl)).toBe(true)
  expect(signed.splice(0).sort()).toEqual(both)

  const res: any = { setHeader() {}, status(code: number) { this.code = code; return this }, json() { return this }, end() { return this } }
  const token = issueScreenshotToken(older.project_id, older.id, older.screenshot_storage_path)
  await issueScreenshot({ method: 'GET', headers: {}, query: { commentId: older.id, token } } as any, res)
  expect(res.code).toBe(302)
  expect(signed).toEqual([both[0]])
})
