import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../../../_lib/auth.js', () => ({ requireProjectCapability: vi.fn(), requireUser: vi.fn() }))
vi.mock('../../../_lib/extension-comments.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../_lib/extension-comments.js')>()
  return { ...actual, createExtensionComment: vi.fn(), listExtensionComments: vi.fn() }
})
import handler from './index.js'
import { requireProjectCapability, requireUser } from '../../../_lib/auth.js'
import { createExtensionComment, ExtensionCommentError, listExtensionComments } from '../../../_lib/extension-comments.js'

const res = () => ({ statusCode: 200, body: null as unknown, headers: {} as Record<string, string>, status(code: number) { this.statusCode = code; return this }, json(body: unknown) { this.body = body; return this }, end() { return this }, setHeader(k: string, v: string) { this.headers[k] = v } })
const call = (req: unknown, response: unknown) => (handler as unknown as (a: unknown, b: unknown) => Promise<unknown>)(req, response)

beforeEach(() => {
  vi.mocked(requireUser).mockReset()
  vi.mocked(requireProjectCapability).mockReset().mockResolvedValue({ role: 'member' })
  vi.mocked(createExtensionComment).mockReset()
  vi.mocked(listExtensionComments).mockReset()
})

describe('extension comments collection endpoint', () => {
  it('preserves pagination and negotiates point anchors with extension widgets', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'u@example.com' })
    const point = { id: 'point', targetType: 'element_point', anchor: { elementX: 0, elementY: 1 } }
    const result = { items: [point], page: 1, limit: 20, total: 1 }
    vi.mocked(listExtensionComments).mockResolvedValue(result as never)
    const old = res(), current = res()
    await call({ method: 'GET', query: {}, headers: {} }, old)
    await call({ method: 'GET', query: { elementPointAnchors: '1' }, headers: {} }, current)
    expect(old.body).toEqual({ ...result, items: [{ ...point, anchor: null }] })
    expect(current.body).toEqual(result)
  })
  it('handles preflight, method, and authentication gates', async () => {
    let response = res(); await call({ method: 'OPTIONS', headers: {} }, response); expect(response.statusCode).toBe(204)
    response = res(); await call({ method: 'DELETE', headers: {} }, response); expect(response.statusCode).toBe(405)
    vi.mocked(requireUser).mockResolvedValue(null)
    response = res(); await call({ method: 'GET', headers: {} }, response); expect(listExtensionComments).not.toHaveBeenCalled()
  })
  it('lists and creates comments', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'u@example.com' })
    vi.mocked(listExtensionComments).mockResolvedValue({ items: [], page: 1, limit: 20, total: 0 })
    let response = res(); await call({ method: 'GET', query: {}, headers: {} }, response); expect(response.statusCode).toBe(200)
    vi.mocked(createExtensionComment).mockResolvedValue({ id: 'c' } as never)
    response = res(); await call({ method: 'POST', body: undefined, headers: {} }, response); expect(response.statusCode).toBe(201); expect(createExtensionComment).toHaveBeenCalledWith('u', {}, null, 'u@example.com', 'shared')
  })
  it('requires project membership before listing or creating project feedback', async () => {
    const user = { userId: 'u', email: 'u@example.com' }
    vi.mocked(requireUser).mockResolvedValue(user)
    vi.mocked(listExtensionComments).mockResolvedValue({ items: [], page: 1, limit: 20, total: 0 })
    vi.mocked(createExtensionComment).mockResolvedValue({ id: 'c' } as never)

    let response = res()
    await call({ method: 'GET', query: { projectId: 'project' }, headers: {} }, response)
    expect(requireProjectCapability).toHaveBeenCalledWith(expect.anything(), response, user, 'project', 'feedback:read')
    expect(listExtensionComments).toHaveBeenCalledWith('u', expect.objectContaining({ projectId: 'project' }), undefined)

    response = res()
    await call({ method: 'POST', body: { projectId: 'project' }, headers: {} }, response)
    expect(createExtensionComment).toHaveBeenCalledWith('u', { projectId: 'project' }, 'project', 'u@example.com', 'shared')

    vi.mocked(requireProjectCapability).mockResolvedValueOnce({ role: 'member' })
    response = res()
    await call({ method: 'POST', body: { projectId: 'project', visibility: 'internal' }, headers: {} }, response)
    expect(createExtensionComment).toHaveBeenLastCalledWith(
      'u', { projectId: 'project', visibility: 'internal' }, 'project', 'u@example.com', 'internal',
    )

    vi.mocked(requireProjectCapability).mockResolvedValueOnce({ role: 'guest' })
    response = res()
    await call({ method: 'POST', body: { projectId: 'project', visibility: 'internal' }, headers: {} }, response)
    expect(response.statusCode).toBe(403)
    expect(response.body).toEqual({ error: expect.stringContaining('Nothing was sent. Choose Shared') })
    expect(createExtensionComment).toHaveBeenCalledTimes(2)

    response = res()
    await call({ method: 'POST', body: { visibility: 'internal' }, headers: {} }, response)
    expect(createExtensionComment).toHaveBeenLastCalledWith('u', { visibility: 'internal' }, null, 'u@example.com', 'shared')

    vi.mocked(requireProjectCapability).mockResolvedValueOnce({ role: 'guest' })
    response = res()
    await call({ method: 'GET', query: { projectId: 'project' }, headers: {} }, response)
    expect(listExtensionComments).toHaveBeenLastCalledWith('u', expect.objectContaining({ projectId: 'project' }), 'shared')

    vi.mocked(requireProjectCapability).mockResolvedValueOnce(null)
    response = res()
    await call({ method: 'POST', body: { projectId: 'private-project' }, headers: {} }, response)
    expect(createExtensionComment).not.toHaveBeenCalledWith('u', expect.anything(), 'private-project', expect.anything())

    response = res()
    await call({ method: 'POST', body: { projectId: 42 }, headers: {} }, response)
    expect(response.statusCode).toBe(400)

    response = res()
    await call({ method: 'POST', body: { projectId: 'project', visibility: 'secret' }, headers: {} }, response)
    expect(response.statusCode).toBe(400)
  })
  it('returns expected and unexpected failures', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'u@example.com' })
    vi.mocked(listExtensionComments).mockRejectedValueOnce(new ExtensionCommentError(400, 'bad')).mockRejectedValueOnce(new Error('down'))
    let response = res(); await call({ method: 'GET', query: {}, headers: {} }, response); expect(response.statusCode).toBe(400)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    response = res(); await call({ method: 'GET', query: {}, headers: {} }, response); expect(response.statusCode).toBe(500); spy.mockRestore()
  })
})
