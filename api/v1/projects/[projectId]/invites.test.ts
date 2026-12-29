import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@vercel/functions', () => ({ waitUntil: vi.fn() }))
vi.mock('../../../_lib/auth.js', () => ({ requireUser: vi.fn() }))
vi.mock('../../../_lib/project-invite-email.js', () => ({
  getProjectInviteDashboardUrl: vi.fn(() => 'https://app.example/dashboard'),
  getProjectInviteEmailIdempotencyKey: vi.fn(() => 'project-invite/test'),
  sendProjectInviteEmail: vi.fn(),
}))
vi.mock('../../../_lib/store.js', () => ({
  createInvite: vi.fn(),
  createNotification: vi.fn(),
  deleteProjectInvite: vi.fn(),
  findUserIdByEmail: vi.fn(),
  getProject: vi.fn(),
  getProjectMember: vi.fn(),
  listProjectInvites: vi.fn(),
  reserveInvite: vi.fn(),
}))

import handler from './invites.js'
import { waitUntil } from '@vercel/functions'
import { requireUser } from '../../../_lib/auth.js'
import {
  getProjectInviteDashboardUrl,
  getProjectInviteEmailIdempotencyKey,
  sendProjectInviteEmail,
} from '../../../_lib/project-invite-email.js'
import {
  createInvite,
  createNotification,
  deleteProjectInvite,
  findUserIdByEmail,
  getProject,
  getProjectMember,
  listProjectInvites,
  reserveInvite,
} from '../../../_lib/store.js'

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

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

beforeEach(() => {
  vi.mocked(requireUser).mockReset()
  vi.mocked(getProjectMember).mockReset()
  vi.mocked(createInvite).mockReset()
  vi.mocked(reserveInvite).mockReset().mockResolvedValue(0)
  vi.mocked(findUserIdByEmail).mockReset()
  vi.mocked(createNotification).mockReset()
  vi.mocked(getProject).mockReset().mockResolvedValue({ name: 'Demo project' } as never)
  vi.mocked(sendProjectInviteEmail).mockReset().mockResolvedValue({ skipped: false })
  vi.mocked(getProjectInviteDashboardUrl).mockClear()
  vi.mocked(waitUntil).mockReset()
  vi.mocked(listProjectInvites).mockReset()
  vi.mocked(deleteProjectInvite).mockReset()
})

describe('api/v1/projects/[projectId]/invites', () => {
  it('handles preflight OPTIONS', async () => {
    const res = mockRes()
    await call({ method: 'OPTIONS', query: { projectId: 'p' }, headers: {} }, res)
    expect(res.statusCode).toBe(204)
  })

  it('rejects unsupported methods + unauthenticated + missing projectKey', async () => {
    // unsupported method
    let res = mockRes()
    await call({ method: 'PUT', query: { projectId: 'p' }, headers: {} }, res)
    expect(res.statusCode).toBe(405)

    // unauthenticated
    vi.mocked(requireUser).mockImplementationOnce(async (_q, r) => {
      r.status(401).json({ error: 'Unauthorized' }); return null
    })
    res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: {}, headers: {} }, res)
    expect(res.statusCode).toBe(401)

    // missing projectKey
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
    res = mockRes()
    await call({ method: 'GET', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(400)
  })

  it('enforces admin membership for every method', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })

    // non-member
    vi.mocked(getProjectMember).mockResolvedValueOnce(null)
    let res = mockRes()
    await call({ method: 'GET', query: { projectId: 'p' }, headers: {} }, res)
    expect(res.statusCode).toBe(403)

    // member but not admin
    vi.mocked(getProjectMember).mockResolvedValueOnce({ role: 'member' })
    res = mockRes()
    await call({ method: 'GET', query: { projectId: 'p' }, headers: {} }, res)
    expect(res.statusCode).toBe(403)
  })

  it('GET lists pending invites', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
    vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })
    vi.mocked(listProjectInvites).mockResolvedValueOnce([{ email: 'x@y.z' }] as never)
    const res = mockRes()
    await call({ method: 'GET', query: { projectId: 'p' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual([{ email: 'x@y.z' }])
  })

  it('DELETE cancels an invite (missing email, not found, success)', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
    vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })

    // missing email
    let res = mockRes()
    await call({ method: 'DELETE', query: { projectId: 'p' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    // not found
    vi.mocked(deleteProjectInvite).mockResolvedValueOnce(false)
    res = mockRes()
    await call({ method: 'DELETE', query: { projectId: 'p', email: 'X@Y.Z' }, headers: {} }, res)
    expect(res.statusCode).toBe(404)

    // success (email normalized)
    vi.mocked(deleteProjectInvite).mockResolvedValueOnce(true)
    res = mockRes()
    await call({ method: 'DELETE', query: { projectId: 'p', email: 'X@Y.Z' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(deleteProjectInvite).toHaveBeenCalledWith('p', 'x@y.z')
  })

  it('POST validates email + already_invited + happy paths + errors', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
    vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })

    // no body → invalid email
    let res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    // non-string email → invalid
    res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 123 }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    // bad email string
    res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'nope' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    // already_invited
    vi.mocked(createInvite).mockRejectedValueOnce(new Error('already_invited'))
    res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z' }, headers: {} }, res)
    expect(res.statusCode).toBe(409)

    vi.mocked(createInvite).mockRejectedValueOnce(new Error('agent_seat_limit_reached'))
    res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'seat@y.z' }, headers: {} }, res)
    expect(res.statusCode).toBe(409)

    // happy path: invitee exists → notification fired
    vi.mocked(createInvite).mockResolvedValueOnce({ projectKey: 'p', email: 'x@y.z', createdAt: 'created-1' } as never)
    vi.mocked(findUserIdByEmail).mockResolvedValueOnce('invitee-1')
    res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z', role: 'admin' }, headers: {} }, res)
    expect(res.statusCode).toBe(201)
    expect(createNotification).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'invitee-1', kind: 'invite.received',
    }))
    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise))
    const latestEmail = vi.mocked(waitUntil).mock.calls[vi.mocked(waitUntil).mock.calls.length - 1]?.[0]
    await latestEmail
    expect(sendProjectInviteEmail).toHaveBeenCalledWith({
      recipient: 'x@y.z',
      projectName: 'Demo project',
      inviterEmail: 'a@b.c',
      role: 'admin',
      dashboardUrl: 'https://app.example/dashboard',
      idempotencyKey: 'project-invite/test',
    })
    expect(getProjectInviteEmailIdempotencyKey).toHaveBeenCalledWith('p', 'x@y.z', 'created-1')
    expect(getProjectInviteDashboardUrl).toHaveBeenCalledWith('p', 'x@y.z')

    // Guest is an explicit, persisted feedback-only role.
    vi.mocked(createInvite).mockResolvedValueOnce({ projectKey: 'p', email: 'guest@y.z', role: 'guest' } as never)
    vi.mocked(findUserIdByEmail).mockResolvedValueOnce(null)
    res = mockRes()
    await call({
      method: 'POST',
      query: { projectId: 'p' },
      body: { email: 'guest@y.z', role: 'guest' },
      headers: {},
    }, res)
    expect(res.statusCode).toBe(201)
    expect(createInvite).toHaveBeenLastCalledWith({
      projectKey: 'p', email: 'guest@y.z', role: 'guest', invitedBy: 'u',
    })

    // Unknown roles are rejected instead of silently escalating or falling back.
    res = mockRes()
    await call({
      method: 'POST',
      query: { projectId: 'p' },
      body: { email: 'x@y.z', role: 'viewer' },
      headers: {},
    }, res)
    expect(res.statusCode).toBe(400)

    // happy path: invitee has no account → notification skipped
    vi.mocked(createInvite).mockResolvedValueOnce({ projectKey: 'p', email: 'x@y.z' } as never)
    vi.mocked(findUserIdByEmail).mockResolvedValueOnce(null)
    vi.mocked(createNotification).mockClear()
    res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z' }, headers: {} }, res)
    expect(res.statusCode).toBe(201)
    expect(createNotification).not.toHaveBeenCalled()

    // notif emit fails → invite still returns 201 (fanout is fire-and-forget)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(createInvite).mockResolvedValueOnce({ projectKey: 'p', email: 'x@y.z' } as never)
    vi.mocked(findUserIdByEmail).mockResolvedValueOnce('invitee-1')
    vi.mocked(createNotification).mockRejectedValueOnce(new Error('notif down'))
    res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z' }, headers: {} }, res)
    expect(res.statusCode).toBe(201)
    expect(warnSpy).toHaveBeenCalled()
    warnSpy.mockRestore()

    // generic 500
    vi.mocked(createInvite).mockRejectedValueOnce(new Error('db down'))
    res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z' }, headers: {} }, res)
    expect(res.statusCode).toBe(500)

    // non-Error throw → 500
    vi.mocked(createInvite).mockImplementationOnce(() => { throw 'string-not-error' })
    res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z' }, headers: {} }, res)
    expect(res.statusCode).toBe(500)
    expect(res.body).toMatchObject({ error: 'Internal server error' })
  })

  it.each([[600, '10 minutes'], [61, '2 minutes'], [60, '1 minute']])('refuses an invite over the limit for %i seconds', async (wait, when) => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
    vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })
    vi.mocked(reserveInvite).mockResolvedValueOnce(wait)
    const res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z' }, headers: {} }, res)
    expect(res.statusCode).toBe(429)
    expect(res.headers['Retry-After']).toBe(String(wait))
    expect(res.body).toEqual({ error: `Invite limit reached. Try again in ${when}.` })
    expect(createInvite).not.toHaveBeenCalled()
    expect(waitUntil).not.toHaveBeenCalled()
    expect(createNotification).not.toHaveBeenCalled()
  })

  it('counts only allowed requests and sends nothing when the limiter fails', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
    vi.mocked(getProjectMember).mockResolvedValueOnce({ role: 'member' }).mockResolvedValue({ role: 'admin' })
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z' }, headers: {} }, mockRes())
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'nope' }, headers: {} }, mockRes())
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z', role: 'viewer' }, headers: {} }, mockRes())
    expect(reserveInvite).not.toHaveBeenCalled()

    vi.mocked(reserveInvite).mockRejectedValueOnce(new Error('limiter down'))
    const res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z' }, headers: {} }, res)
    expect(reserveInvite).toHaveBeenCalledWith('u', 'p')
    expect(res.statusCode).toBe(500)
    expect(res.body).toEqual({ error: 'Internal server error' })
    expect(createInvite).not.toHaveBeenCalled()
    expect(waitUntil).not.toHaveBeenCalled()
  })

  it('schedules email before notification lookup completes', async () => {
    const lookup = deferred<string | null>()
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
    vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })
    vi.mocked(createInvite).mockResolvedValue({ projectKey: 'p', email: 'x@y.z' } as never)
    vi.mocked(findUserIdByEmail).mockReturnValue(lookup.promise)

    const res = mockRes()
    const response = call({
      method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z' }, headers: {},
    }, res)

    await vi.waitFor(() => expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise)))
    expect(res.statusCode).toBe(200)
    lookup.resolve(null)
    await response
    expect(res.statusCode).toBe(201)
  })

  it('does not fail a persisted invite when background scheduling throws', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
    vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })
    vi.mocked(createInvite).mockResolvedValue({ projectKey: 'p', email: 'x@y.z' } as never)
    vi.mocked(findUserIdByEmail).mockResolvedValue(null)
    vi.mocked(waitUntil).mockImplementationOnce(() => { throw new Error('runtime unavailable') })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const res = mockRes()
    await call({ method: 'POST', query: { projectId: 'p' }, body: { email: 'x@y.z' }, headers: {} }, res)

    expect(res.statusCode).toBe(201)
    expect(warnSpy).toHaveBeenCalledWith('Project invite email scheduling failed', expect.any(Error))
    warnSpy.mockRestore()
  })

  it('falls back to the project key and isolates background email failures', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
    vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })
    vi.mocked(createInvite).mockResolvedValue({ projectKey: 'p', email: 'x@y.z' } as never)
    vi.mocked(findUserIdByEmail).mockResolvedValue(null)
    vi.mocked(getProject).mockResolvedValue(null)
    vi.mocked(sendProjectInviteEmail).mockRejectedValue(new Error('resend down'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const res = mockRes()
    await call({
      method: 'POST',
      query: { projectId: 'p' },
      body: { email: 'x@y.z' },
      headers: { host: 'attacker.example', 'x-forwarded-proto': 'http' },
    }, res)

    expect(res.statusCode).toBe(201)
    await vi.mocked(waitUntil).mock.calls[0]?.[0]
    expect(sendProjectInviteEmail).toHaveBeenCalledWith(expect.objectContaining({
      projectName: 'p',
      dashboardUrl: 'https://app.example/dashboard',
    }))
    expect(warnSpy).toHaveBeenCalledWith('Project invite email failed', expect.any(Error))
    warnSpy.mockRestore()
  })

  it('warns when background email configuration is missing', async () => {
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'a@b.c' })
    vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' })
    vi.mocked(createInvite).mockResolvedValue({ projectKey: 'p', email: 'x@y.z' } as never)
    vi.mocked(findUserIdByEmail).mockResolvedValue(null)
    vi.mocked(sendProjectInviteEmail).mockResolvedValue({ skipped: true })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const res = mockRes()
    await call({
      method: 'POST',
      query: { projectId: 'p' },
      body: { email: 'x@y.z' },
      headers: {},
    }, res)

    expect(res.statusCode).toBe(201)
    await vi.mocked(waitUntil).mock.calls[0]?.[0]
    expect(warnSpy).toHaveBeenCalledWith('Project invite email skipped: email configuration is missing')
    warnSpy.mockRestore()
  })
})
