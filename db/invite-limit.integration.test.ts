// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import postgres from 'postgres'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@vercel/functions', () => ({ waitUntil: vi.fn() }))
vi.mock('../api/_lib/project-invite-email.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api/_lib/project-invite-email.js')>(),
  sendProjectInviteEmail: vi.fn().mockResolvedValue({ skipped: false }),
}))

import { waitUntil } from '@vercel/functions'
import { sendProjectInviteEmail } from '../api/_lib/project-invite-email.js'
import { withTrustedUser } from '../api/_lib/trusted-user.js'
import handler from '../api/v1/projects/[projectId]/invites.js'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'
import { mcpReserveWindowSql } from './schema'

it('ships the windowed limiter from the schema source', () => {
  expect(readFileSync('db/migrations/0067_invite_limit.sql', 'utf8').trim()).toBe(mcpReserveWindowSql.trim())
})

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('invite limit on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused', { max: 4 })
  const projects: string[] = [], users: string[] = []
  type Person = { userId: string; email: string }

  async function person(): Promise<Person> {
    const userId = randomUUID(), email = `${userId}@limit.test`
    users.push(userId)
    await sql`insert into auth.users (id, email, email_confirmed_at) values (${userId}, ${email}, now())`
    return { userId, email }
  }
  async function project(admins: Person[], members: Person[] = []) {
    const key = `limit-${randomUUID()}`
    projects.push(key)
    await sql`insert into projects (public_key, slug, name) values (${key}, ${key}, 'Limit test')`
    for (const [index, { userId }] of admins.entries()) await sql`insert into project_members (project_key, user_id, role, is_owner) values (${key}, ${userId}, 'admin', ${index === 0})`
    for (const { userId } of members) await sql`insert into project_members (project_key, user_id, role) values (${key}, ${userId}, 'member')`
    return key
  }
  async function call(who: Person, method: string, projectId: string, email: string) {
    const result = { status: 0, body: null as unknown, headers: {} as Record<string, string> }
    const res = {
      setHeader: (key: string, value: string) => { result.headers[key] = value },
      status: (code: number) => { result.status = code; return res },
      json: (body: unknown) => { result.body = body; return res },
    }
    const req = { method, query: { projectId, email }, body: { email, role: 'guest' }, headers: {} } as unknown as VercelRequest
    await withTrustedUser(req, who, async () => { await handler(req, res as unknown as VercelResponse) })
    return result
  }
  const invite = (who: Person, key: string, email = `${randomUUID()}@limit.test`) => call(who, 'POST', key, email)
  async function inviteMany(who: Person, key: string, count: number) {
    for (let i = 0; i < count; i++) expect((await invite(who, key)).status).toBe(201)
  }
  const pending = async (key: string) => (await sql`select email from project_invites where project_key = ${key}`).length
  const counters = (...ids: string[]) => sql`select key, attempts from mcp_limits where key = any(${ids.flatMap((id) => [`invite-user:${id}`, `invite-project:${id}`])})`

  // Emails go out after the response, so wait for that work before counting or resetting.
  async function takeSentEmails() {
    await Promise.all(vi.mocked(waitUntil).mock.calls.map(([task]) => task))
    const sent = vi.mocked(sendProjectInviteEmail).mock.calls.length
    vi.mocked(waitUntil).mockClear()
    vi.mocked(sendProjectInviteEmail).mockClear()
    return sent
  }

  afterEach(async () => { await takeSentEmails() })
  afterAll(async () => {
    try {
      await sql`delete from mcp_limits where key = any(${[...users.map((id) => `invite-user:${id}`), ...projects.map((key) => `invite-project:${key}`)]})`
      if (projects.length) await sql`delete from projects where public_key = any(${projects})`
      if (users.length) await sql`delete from auth.users where id = any(${users})`
    } finally {
      await sql.end()
    }
  })

  it('allows a person 20 invites across projects and again after the window', async () => {
    const sender = await person(), other = await person()
    const a = await project([sender, other]), b = await project([sender])
    await inviteMany(sender, a, 10)
    await inviteMany(sender, b, 10)

    const refused = await invite(sender, a)
    expect(refused).toMatchObject({ status: 429, body: { error: expect.stringMatching(/^Invite limit reached\. Try again in (9|10) minutes\.$/) } })
    expect(Number(refused.headers['Retry-After'])).toBeGreaterThan(500)
    expect(Number(refused.headers['Retry-After'])).toBeLessThanOrEqual(600)
    expect((await invite(sender, b)).status).toBe(429)
    expect([await pending(a), await pending(b)]).toEqual([10, 10])
    expect(await takeSentEmails()).toBe(20)
    // The sender's refusals take nothing from the project.
    await inviteMany(other, a, 10)

    await sql`update mcp_limits set window_start = window_start - interval '9 minutes' where key = ${`invite-user:${sender.userId}`}`
    expect((await invite(sender, b)).body).toEqual({ error: 'Invite limit reached. Try again in 1 minute.' })
    await sql`update mcp_limits set window_start = window_start - interval '1 minute' where key = ${`invite-user:${sender.userId}`}`
    await inviteMany(sender, b, 1)
  })

  it('counts every admin of a project together', async () => {
    const first = await person(), second = await person()
    const shared = await project([first, second]), own = await project([second])
    await inviteMany(first, shared, 10)
    await inviteMany(second, shared, 10)
    expect((await invite(first, shared)).status).toBe(429)
    expect((await invite(second, shared)).status).toBe(429)
    expect(await pending(shared)).toBe(20)
    await inviteMany(second, own, 1)
  })

  it('counts cancelled and duplicate invites, but not invalid requests', async () => {
    const admin = await person(), member = await person()
    const key = await project([admin], [member])
    expect((await invite(admin, key, 'not-an-address')).status).toBe(400)
    expect((await invite(member, key)).status).toBe(403)
    expect(await counters(admin.userId, member.userId, key)).toHaveLength(0)

    const email = `${randomUUID()}@limit.test`
    for (let i = 0; i < 19; i++) {
      expect((await invite(admin, key, email)).status).toBe(201)
      expect((await call(admin, 'DELETE', key, email)).status).toBe(200)
    }
    await inviteMany(admin, key, 1)
    expect((await invite(admin, key, email)).status).toBe(429)

    const again = await person(), other = await project([again])
    expect((await invite(again, other, email)).status).toBe(201)
    expect((await invite(again, other, email)).status).toBe(409)
    expect((await counters(again.userId, other)).map((row) => row.attempts)).toEqual([2, 2])
  })

  it('accepts exactly 20 of 30 requests sent at the same moment', async () => {
    const admins = [await person(), await person()]
    for (const senders of [[admins[0]], admins]) {
      await sql`delete from mcp_limits where key = any(${admins.map((who) => `invite-user:${who.userId}`)})`
      const key = await project(admins)
      const statuses = (await Promise.all(Array.from({ length: 30 }, (_, i) => invite(senders[i % senders.length], key)))).map((result) => result.status)
      expect(statuses.filter((status) => status === 201)).toHaveLength(20)
      expect(statuses.filter((status) => status === 429)).toHaveLength(10)
      expect(await pending(key)).toBe(20)
      expect(await takeSentEmails()).toBe(20)
    }
  })

  it('keeps counters in use through cleanup and leaves the minute limiter alone', async () => {
    const id = randomUUID(), window = `invite-user:${id}`, minute = `invite-project:${id}`
    projects.push(id); users.push(id)
    const reserve = async () => (await sql`select mcp_reserve_window(${window}, 1, interval '10 minutes') as wait`)[0].wait
    expect(await reserve()).toBe(0)
    await sql`update mcp_limits set window_start = now() - interval '9 minutes' where key = ${window}`
    await sql`select mcp_cleanup()`
    expect(await reserve()).toBeGreaterThan(0)

    const perMinute = async () => (await sql`select mcp_reserve(${minute}, 1) as allowed`)[0].allowed
    expect(await perMinute()).toBe(true)
    await sql`update mcp_limits set window_start = window_start - interval '1 minute' where key = ${minute}`
    expect(await perMinute()).toBe(true)
  })
})
