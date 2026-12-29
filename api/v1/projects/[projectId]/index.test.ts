vi.mock('../../../_lib/private-project.js', () => ({ protectProjectScreenshots: vi.fn() }))
import { protectProjectScreenshots } from '../../../_lib/private-project.js'
import { beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest'

vi.mock('../../../_lib/auth.js', () => ({ requireUser: vi.fn() }))
vi.mock('../../../_lib/store.js', () => ({
  deleteOwnedProject: vi.fn(),
  getProject: vi.fn().mockResolvedValue(null),
  getProjectMember: vi.fn(),
  updateProject: vi.fn(),
}))

import handler from './index.js'
import { requireUser } from '../../../_lib/auth.js'
import { deleteOwnedProject, getProject, getProjectMember, updateProject } from '../../../_lib/store.js'

function mockRes() {
  return {
    statusCode: 200,
    body: null as unknown,
    headers: {} as Record<string, string>,
    status(code: number) { this.statusCode = code; return this },
    json(data: unknown) { this.body = data; return this },
    end() { return this },
    setHeader(key: string, value: string) { this.headers[key] = value },
  }
}
const call = (req: unknown, res: unknown) =>
  (handler as unknown as (req: unknown, res: unknown) => Promise<unknown>)(req, res)

beforeEach(() => {
  vi.mocked(requireUser).mockReset()
  vi.mocked(getProjectMember).mockReset()
  vi.mocked(updateProject).mockReset()
})

describe('api/v1/projects/[projectId] PATCH (rename)', () => {
  it('handles preflight OPTIONS', async () => {
    const res = mockRes()
    await call({ method: 'OPTIONS', query: { projectId: 'p' }, headers: {} }, res)
    expect(res.statusCode).toBe(204)
  })

  it('rejects non-PATCH + unauthenticated', async () => {
    let res = mockRes()
    await call({ method: 'GET', query: { projectId: 'p' }, headers: {} }, res)
    expect(res.statusCode).toBe(405)

    vi.mocked(requireUser).mockImplementationOnce(async (_q, r) => {
      r.status(401).json({ error: 'Unauthorized' }); return null
    })
    res = mockRes()
    await call({ method: 'PATCH', query: { projectId: 'p' }, body: { name: 'x' }, headers: {} }, res)
    expect(res.statusCode).toBe(401)
  })

  it('validates projectKey + name', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })

    // missing projectKey
    let res = mockRes()
    await call({ method: 'PATCH', query: {}, body: { name: 'x' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    // missing/blank name (also covers non-string body.name + absent body)
    res = mockRes()
    await call({ method: 'PATCH', query: { projectId: 'p' }, body: { name: '   ' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    res = mockRes()
    await call({ method: 'PATCH', query: { projectId: 'p' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    // too long
    res = mockRes()
    await call({ method: 'PATCH', query: { projectId: 'p' }, body: { name: 'a'.repeat(81) }, headers: {} }, res)
    expect(res.statusCode).toBe(400)
  })

  it('enforces admin role', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })

    vi.mocked(getProjectMember).mockResolvedValueOnce(null)
    let res = mockRes()
    await call({ method: 'PATCH', query: { projectId: 'p' }, body: { name: 'New' }, headers: {} }, res)
    expect(res.statusCode).toBe(403)

    vi.mocked(getProjectMember).mockResolvedValueOnce({ role: 'member' })
    res = mockRes()
    await call({ method: 'PATCH', query: { projectId: 'p' }, body: { name: 'New' }, headers: {} }, res)
    expect(res.statusCode).toBe(403)
  })

  it('renames, 404s a missing project, and 500s on error', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
    vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })

    // success
    vi.mocked(updateProject).mockResolvedValueOnce({ publicKey: 'p', name: 'New' } as never)
    let res = mockRes()
    await call({ method: 'PATCH', query: { projectId: 'p' }, body: { name: '  New  ' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(updateProject).toHaveBeenCalledWith('p', { name: 'New' }, 'u')
    expect(res.body).toMatchObject({ name: 'New' })

    // not found
    vi.mocked(updateProject).mockResolvedValueOnce(null)
    res = mockRes()
    await call({ method: 'PATCH', query: { projectId: 'p' }, body: { name: 'New' }, headers: {} }, res)
    expect(res.statusCode).toBe(404)

    // error
    vi.mocked(updateProject).mockRejectedValueOnce(new Error('db down'))
    res = mockRes()
    await call({ method: 'PATCH', query: { projectId: 'p' }, body: { name: 'New' }, headers: {} }, res)
    expect(res.statusCode).toBe(500)
  })

  describe('allowedOrigins', () => {
    beforeEach(() => {
      vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
      vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })
    })

    it('normalizes and dedupes domains before saving, without requiring a name', async () => {
      vi.mocked(updateProject).mockResolvedValueOnce({ publicKey: 'p', allowedOrigins: ['example.com', 'app.foo.io'] } as never)
      const res = mockRes()
      await call({
        method: 'PATCH',
        query: { projectId: 'p' },
        body: { allowedOrigins: ['Example.com/', 'https://app.foo.io/path', 'example.com'] },
        headers: {},
      }, res)
      expect(res.statusCode).toBe(200)
      expect(updateProject).toHaveBeenCalledWith('p', { allowedOrigins: ['example.com', 'app.foo.io'] }, 'u')
    })

    it('accepts an empty array to disable the allowlist', async () => {
      vi.mocked(updateProject).mockResolvedValueOnce({ publicKey: 'p', allowedOrigins: [] } as never)
      const res = mockRes()
      await call({ method: 'PATCH', query: { projectId: 'p' }, body: { allowedOrigins: [] }, headers: {} }, res)
      expect(res.statusCode).toBe(200)
      expect(updateProject).toHaveBeenCalledWith('p', { allowedOrigins: [] }, 'u')
    })

    it('updates name and allowlist together', async () => {
      vi.mocked(updateProject).mockResolvedValueOnce({ publicKey: 'p', name: 'New', allowedOrigins: ['example.com'] } as never)
      const res = mockRes()
      await call({
        method: 'PATCH',
        query: { projectId: 'p' },
        body: { name: 'New', allowedOrigins: ['example.com'] },
        headers: {},
      }, res)
      expect(res.statusCode).toBe(200)
      expect(updateProject).toHaveBeenCalledWith('p', { name: 'New', allowedOrigins: ['example.com'] }, 'u')
    })

    it('still validates the name when sent alongside allowedOrigins', async () => {
      const res = mockRes()
      await call({
        method: 'PATCH',
        query: { projectId: 'p' },
        body: { name: '   ', allowedOrigins: ['example.com'] },
        headers: {},
      }, res)
      expect(res.statusCode).toBe(400)
      expect(updateProject).not.toHaveBeenCalled()
    })

    it('rejects malformed allowlists', async () => {
      // not an array
      let res = mockRes()
      await call({ method: 'PATCH', query: { projectId: 'p' }, body: { allowedOrigins: 'example.com' }, headers: {} }, res)
      expect(res.statusCode).toBe(400)

      // over the entry limit
      res = mockRes()
      await call({ method: 'PATCH', query: { projectId: 'p' }, body: { allowedOrigins: Array(51).fill('example.com') }, headers: {} }, res)
      expect(res.statusCode).toBe(400)

      // non-string entry
      res = mockRes()
      await call({ method: 'PATCH', query: { projectId: 'p' }, body: { allowedOrigins: [42] }, headers: {} }, res)
      expect(res.statusCode).toBe(400)

      // unparseable domain
      res = mockRes()
      await call({ method: 'PATCH', query: { projectId: 'p' }, body: { allowedOrigins: ['not a domain'] }, headers: {} }, res)
      expect(res.statusCode).toBe(400)

      expect(updateProject).not.toHaveBeenCalled()
    })
  })
})

it('validates privacy options and protects screenshots before enabling privacy', async () => {
  vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'u@test' })
  vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })
  vi.mocked(updateProject).mockResolvedValue({ publicKey: 'p' } as never)
  for (const body of [{ widgetPrivate: 'true' }, { feedbackAccess: 'everyone' }]) {
    const res = mockRes(); await call({ method: 'PATCH', headers: {}, query: { projectId: 'p' }, body }, res); expect(res.statusCode).toBe(400)
  }
  const res = mockRes()
  await call({ method: 'PATCH', headers: {}, query: { projectId: 'p' }, body: { widgetPrivate: true, feedbackAccess: 'admins' } }, res)
  expect(res.statusCode).toBe(200)
  expect(protectProjectScreenshots).toHaveBeenCalledWith('p')
  expect(updateProject).toHaveBeenCalledWith('p', { widgetPrivate: true, feedbackAccess: 'admins' }, 'u')
  vi.mocked(protectProjectScreenshots).mockRejectedValueOnce(new Error('Storage failed'))
  const failed = mockRes(); await call({ method: 'PATCH', headers: {}, query: { projectId: 'p' }, body: { widgetPrivate: true } }, failed)
  expect(failed.statusCode).toBe(500)
})

it('asks the admin to retry if an email currently holds the delivery fence', async () => {
  vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'u@test' })
  vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })
  vi.mocked(updateProject).mockRejectedValueOnce(new Error('feedback_delivery_in_progress'))
  const res = mockRes()
  await call({ method: 'PATCH', headers: {}, query: { projectId: 'p' }, body: { feedbackAccess: 'admins' } }, res)
  expect(res.statusCode).toBe(409)
  expect(res.body).toEqual({ error: expect.stringContaining('Retry') })
})

it.each([
  [{ feedbackAccess: 'admins' }, { widgetPrivate: true, feedbackAccess: 'team' }],
  [{ widgetPrivate: true }, { widgetPrivate: false, feedbackAccess: 'admins' }],
  [{ widgetPrivate: false, feedbackAccess: 'admins' }, null],
])('uses current privacy settings for partial updates: %j', async (body, existing) => {
  vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'u@test' })
  vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })
  vi.mocked(getProject).mockResolvedValue(existing as never)
  vi.mocked(updateProject).mockResolvedValue({ publicKey: 'p' } as never)
  const res = mockRes()
  await call({ method: 'PATCH', headers: {}, query: { projectId: 'p' }, body }, res)
  expect(res.statusCode).toBe(200)
})

it('denies the commit when admin access is revoked during screenshot protection', async () => {
  vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'u@test' })
  vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })
  vi.mocked(protectProjectScreenshots).mockImplementationOnce(async () => {
    vi.mocked(updateProject).mockRejectedValueOnce(new Error('forbidden'))
  })
  const res = mockRes()
  await call({ method: 'PATCH', headers: {}, query: { projectId: 'p' }, body: { widgetPrivate: true } }, res)
  expect(res.statusCode).toBe(403)
  expect(updateProject).toHaveBeenCalledWith('p', { widgetPrivate: true }, 'u')
})

it('reports a retryable conflict while an outbound tracker dispatch is unresolved',async()=>{
 vi.mocked(requireUser).mockResolvedValue({userId:'u',email:'u@test'})
 vi.mocked(getProjectMember).mockResolvedValue({role:'admin'})
 vi.mocked(updateProject).mockRejectedValueOnce(new Error('tracker_dispatch_in_progress'))
 const res=mockRes();await call({method:'PATCH',query:{projectId:'p'},headers:{},body:{widgetPrivate:true}},res)
 expect(res.statusCode).toBe(409);expect(res.body).toEqual({error:expect.stringContaining('tracker export')})
})

describe('api/v1/projects/[projectId] DELETE', () => {
  const remove = async (projectId = 'p') => {
    const res = mockRes()
    await call({ method: 'DELETE', query: { projectId }, headers: {} }, res)
    return res
  }
  beforeEach(() => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'u@test' })
    vi.mocked(deleteOwnedProject).mockReset()
  })

  it('deletes an owned project and answers 204', async () => {
    vi.mocked(deleteOwnedProject).mockResolvedValueOnce('deleted')
    const res = await remove()
    expect(res.statusCode).toBe(204)
    expect(deleteOwnedProject).toHaveBeenCalledWith('p', 'u')
  })

  it('answers 404 for an unknown project, 403 for anyone but the owner, and 400 without a key', async () => {
    vi.mocked(deleteOwnedProject).mockResolvedValueOnce('not_found')
    expect((await remove()).statusCode).toBe(404)
    vi.mocked(deleteOwnedProject).mockResolvedValueOnce('forbidden')
    expect((await remove()).statusCode).toBe(403)
    expect((await remove('')).statusCode).toBe(400)
    expect(deleteOwnedProject).toHaveBeenCalledTimes(2)
  })

  it.each([[1, '1 document whose creator is no longer an admin or member. Move it to another project or delete it first.'], [3, '3 documents whose creators are no longer admins or members. Move them to another project or delete them first.']])('answers 409 with what to do while admins still hold %i documents', async (count, reason) => {
    vi.mocked(deleteOwnedProject).mockRejectedValueOnce(new Error(`project_has_documents:${count}`))
    const res = await remove()
    expect(res.statusCode).toBe(409)
    const error = `This project has ${reason} Archived documents must be restored before moving.`
    expect(res.body).toEqual({ error })
    vi.stubEnv('CRRT_DEPLOYMENT_MODE', 'cloud')
    onTestFinished(() => { vi.unstubAllEnvs() })
    vi.mocked(deleteOwnedProject).mockRejectedValueOnce(new Error(`project_has_documents:${count}`))
    expect((await remove()).body).toEqual({ error: `${error} Without an active plan you can still delete them, but not move or restore them.` })
  })

  it('answers 409 while a tracker export or delivery holds the project, and 500 otherwise', async () => {
    for (const code of ['tracker_dispatch_in_progress', 'feedback_delivery_in_progress', 'project_membership_busy']) {
      vi.mocked(deleteOwnedProject).mockRejectedValueOnce(new Error(code))
      expect((await remove()).statusCode).toBe(409)
    }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(deleteOwnedProject).mockRejectedValueOnce('db down')
    expect((await remove()).statusCode).toBe(500)
  })
})
