// @vitest-environment node
import { randomUUID } from 'node:crypto'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@vercel/functions', () => ({ waitUntil: vi.fn() }))

import { waitUntil } from '@vercel/functions'
import { getNonPersistentSupabase, getServiceSupabase } from '../api/_lib/supabase.js'
import acceptInvite from '../api/v1/invites/accept.js'
import listInvites from '../api/v1/invites/index.js'
import projectInvites from '../api/v1/projects/[projectId]/invites.js'
import projectMember from '../api/v1/projects/[projectId]/members/[userId].js'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('project emails for signed-in users on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused')
  const project = `emails-${randomUUID()}`
  type Person = { id: string; email: string; token: string }
  type Handler = (req: VercelRequest, res: VercelResponse) => Promise<unknown>
  const people: Person[] = []
  let admin: Person, member: Person, invitee: Person
  let limiterReply: Response | undefined
  let sent: { to: string; key: string | null; text: string }[] = []

  async function person(): Promise<Person> {
    const email = `${randomUUID()}@emails.test`, password = randomUUID()
    const { data } = await getServiceSupabase().auth.admin.createUser({ email, password, email_confirm: true })
    const login = await getNonPersistentSupabase().auth.signInWithPassword({ email, password })
    const signedIn = { id: data.user!.id, email, token: login.data.session!.access_token }
    people.push(signedIn)
    return signedIn
  }
  async function call(handler: Handler, who: Person, method: string, query = {}, body = {}) {
    const result = { status: 0, body: null as unknown }
    const res = {
      setHeader: () => {},
      status: (code: number) => { result.status = code; return res },
      json: (value: unknown) => { result.body = value; return res },
    }
    await handler({ method, query, body, headers: { authorization: `Bearer ${who.token}` } } as unknown as VercelRequest, res as unknown as VercelResponse)
    return result
  }
  const invite = (role = 'guest') => call(projectInvites, admin, 'POST', { projectId: project }, { email: invitee.email, role })
  const cancel = () => call(projectInvites, admin, 'DELETE', { projectId: project, email: invitee.email })
  const changeRole = (who: Person, role: string, userId = who.id) => call(projectMember, admin, 'PATCH', { projectId: project, userId }, { role })
  const storedRole = async (who: Person) => (await sql`select role from project_members where project_key = ${project} and user_id = ${who.id}`)[0]?.role
  async function takeSent() {
    await Promise.all(vi.mocked(waitUntil).mock.calls.map(([task]) => task))
    vi.mocked(waitUntil).mockClear()
    return sent.splice(0)
  }

  beforeAll(async () => {
    [admin, member, invitee] = [await person(), await person(), await person()]
    await sql`insert into projects (public_key, slug, name) values (${project}, ${project}, 'Email test')`
    await sql`insert into project_members (project_key, user_id, role, is_owner) values (${project}, ${admin.id}, 'admin', true), (${project}, ${member.id}, 'member', false)`
  })
  beforeEach(() => {
    sent = []
    limiterReply = undefined
    vi.stubEnv('RESEND_API_KEY', 'fake')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.startsWith('https://api.resend.com/')) {
        const { to, text } = JSON.parse(String(init?.body))
        sent.push({ to, text, key: new Headers(init?.headers).get('Idempotency-Key') })
        return new Response('{}')
      }
      if (limiterReply && url.endsWith('/rpc/mcp_reserve_window')) return limiterReply.clone()
      return realFetch(input, init)
    })
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
  afterAll(async () => {
    try {
      await sql`delete from mcp_limits where key like ${`%${project}%`} or key = ${`invite-user:${admin.id}`}`
      await sql`delete from projects where public_key = ${project}`
      await sql`delete from auth.users where id = any(${people.map((who) => who.id)})`
    } finally {
      await sql.end()
    }
  })

  it('always changes the role and emails at most ten changes an hour per member', async () => {
    const other = await person()
    await sql`insert into project_members (project_key, user_id, role) values (${project}, ${other.id}, 'member')`
    const flip = async (count: number) => {
      for (let i = 0; i < count; i++) {
        const role = await storedRole(member) === 'member' ? 'guest' : 'member'
        // Both spellings of the ID are the same member.
        expect(await changeRole(member, role, i % 2 ? member.id.toUpperCase() : member.id)).toMatchObject({ status: 200, body: { role, changed: true } })
        expect(await storedRole(member)).toBe(role)
      }
      return takeSent()
    }
    expect(await flip(10)).toHaveLength(10)
    expect(await flip(3)).toEqual([])
    expect(vi.mocked(console.warn).mock.calls).toEqual(Array(3).fill(['Project role change email skipped: limit reached']))

    expect((await changeRole(other, 'guest')).status).toBe(200)
    expect(await takeSent()).toMatchObject([{ to: other.email }])

    const key = `role-email:${project}:${member.id}`
    await sql`update mcp_limits set window_start = window_start - interval '59 minutes' where key = ${key}`
    expect(await flip(1)).toEqual([])
    await sql`update mcp_limits set window_start = window_start - interval '1 minute' where key = ${key}`
    expect(await flip(1)).toMatchObject([{ to: member.email }])
  })

  it.each([
    ['fails', () => new Response('{"message":"down"}', { status: 500 })],
    ['replies with nothing', () => new Response('null', { headers: { 'content-type': 'application/json' } })],
  ])('when the limiter %s, changes the role without an email and refuses the invite', async (_how, reply) => {
    limiterReply = reply()
    const role = await storedRole(member) === 'member' ? 'guest' : 'member'
    expect((await changeRole(member, role)).status).toBe(200)
    expect(await storedRole(member)).toBe(role)
    expect((await invite()).status).toBe(500)
    expect((await call(projectInvites, admin, 'GET', { projectId: project })).body).toEqual([])
    expect(await takeSent()).toEqual([])
  })

  it('emails each new invite once and lets the invitee accept it', async () => {
    expect((await invite('guest')).status).toBe(201)
    expect((await invite('guest')).status).toBe(409)
    const first = await takeSent()
    expect(first).toMatchObject([{ to: invitee.email, text: expect.stringContaining('as guest') }])

    expect((await cancel()).status).toBe(200)
    expect((await invite('member')).status).toBe(201)
    const second = await takeSent()
    expect(second).toMatchObject([{ to: invitee.email, text: expect.stringContaining('as member') }])
    expect(second[0].key).toMatch(/^project-invite\//)
    expect(second[0].key).not.toBe(first[0].key)

    const pending = [{ projectKey: project, email: invitee.email, role: 'member' }]
    expect(await call(projectInvites, admin, 'GET', { projectId: project })).toMatchObject({ status: 200, body: pending })
    expect(await call(listInvites, invitee, 'GET')).toMatchObject({ status: 200, body: pending })
    expect((await call(acceptInvite, invitee, 'POST', {}, { projectKey: project })).status).toBe(200)
    expect(await storedRole(invitee)).toBe('member')
    expect(await call(listInvites, invitee, 'GET')).toEqual({ status: 200, body: [] })
  })

  it('emails and counts the invite that replaces an expired one', async () => {
    invitee = await person()
    const uses = async () => (await sql`select attempts from mcp_limits where key = ${`invite-project:${project}`}`)[0].attempts
    expect((await invite('guest')).status).toBe(201)
    const [first] = await takeSent()
    await sql`update project_invites set expires_at = now() where project_key = ${project}`
    expect(await call(listInvites, invitee, 'GET')).toEqual({ status: 200, body: [] })
    expect((await call(acceptInvite, invitee, 'POST', {}, { projectKey: project })).status).toBe(404)
    expect((await call(projectInvites, admin, 'GET', { projectId: project })).body)
      .toEqual([expect.objectContaining({ email: invitee.email, role: 'guest', expiresAt: expect.any(String) })])

    const before = await uses()
    expect(await invite('member')).toMatchObject({ status: 201, body: { role: 'member' } })
    expect(await uses()).toBe(before + 1)
    const sentAgain = await takeSent()
    expect(sentAgain).toMatchObject([{ to: invitee.email, text: expect.stringContaining('as member') }])
    expect(sentAgain[0].key).not.toBe(first.key)

    expect((await invite('guest')).status).toBe(409)
    expect(await takeSent()).toEqual([])
    expect((await call(acceptInvite, invitee, 'POST', {}, { projectKey: project })).status).toBe(200)
    expect(await storedRole(invitee)).toBe('member')
  })
})
