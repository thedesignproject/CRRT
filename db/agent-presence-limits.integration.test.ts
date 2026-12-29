// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hashToken } from '../api/_lib/tokens.js'
import opsHandler from '../api/v1/agent/shares/[slug]/ops.js'
import presenceHandler from '../api/v1/agent/shares/[slug]/presence.js'
import stateHandler from '../api/v1/agent/shares/[slug]/state.js'
import { actionTools } from '../server/mcp/actions.js'
import { ALL_SCOPES } from '../server/mcp/auth.js'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'
import { agentPresenceLimitSql, agentPresenceRateSql } from './schema'

it('ships the presence limits from the schema source', () => {
  expect(readFileSync('db/migrations/0070_agent_presence_limits.sql', 'utf8').trim()).toBe(agentPresenceLimitSql.trim())
  expect(readFileSync('db/migrations/0071_agent_presence_rate.sql', 'utf8').trim()).toBe(agentPresenceRateSql.trim())
  expect(agentPresenceRateSql).toContain("mcp_reserve_window('agent-presence:' || p_share::text,120,interval '1 minute')")
  expect(agentPresenceLimitSql).toContain("hashtextextended('crrt-presence:' || p_share::text,0)")
  expect(agentPresenceLimitSql).toContain('PERFORM public.agent_dispatch_guard(p_actor,p_connection,p_work,p_op);')
  expect(agentPresenceLimitSql.match(/EXCEPTION WHEN raise_exception THEN NULL;/g)).toHaveLength(1)
})

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('agent presence limits on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused', { max: 8 })
  const project = `presence-${randomUUID()}`, owner = randomUUID(), client = randomUUID(), connection = randomUUID()
  const actor = { user_id: owner, email: `${owner}@presence.test`, connection_id: connection, scope: ALL_SCOPES }
  const shares: string[] = []

  beforeAll(async () => {
    await sql`insert into auth.users (id, email, email_confirmed_at) values (${owner}, ${actor.email}, now())`
    await sql`insert into billing_accounts (user_id, plan, subscription_status, period_start, period_end) values (${owner}, 'studio', 'active', now(), now() + interval '1 month')`
    await sql`select claim_project(${owner}, ${project}, 'Presence limits')`
    await sql`insert into mcp_clients (id, name, redirect_uris) values (${client}, 'Presence', array['http://127.0.0.1/callback'])`
    await sql`insert into mcp_connections (id, user_id, client_id, resource, scope) values (${connection}, ${owner}, ${client}, 'http://127.0.0.1/api/mcp/v1', ${ALL_SCOPES})`
  })
  afterAll(async () => {
    try {
      await sql`delete from mcp_limits where key = any(${shares.map((id) => `agent-presence:${id}`)})`
      await sql`delete from comments where project_id = ${project}`
      await sql`delete from projects where public_key = ${project}`
      await sql`delete from mcp_clients where id = ${client}`
      await sql`delete from billing_accounts where user_id = ${owner}`
      await sql`delete from cloud_usage where owner_id = ${owner}`
      await sql`delete from auth.users where id = ${owner}`
    } finally {
      await sql.end()
    }
  })

  async function comment() {
    const [{ id }] = await sql`insert into comments (project_id, comment, url, element, x, y, status, implementation_status, visibility, created_by, created_by_user_id)
      values (${project}, 'Fix this', 'https://app.test/page', '#target', 0, 0, 'approved', 'unassigned', 'shared', 'public', ${owner}) returning id`
    return id as string
  }
  /** An HTTP handoff and an MCP work session on the same share. */
  async function share() {
    const token = randomUUID(), slug = randomUUID(), feedback = [await comment(), await comment()]
    const [{ id }] = await sql`insert into feedback_shares (project_id, scope_type, slug, access_token_hash, access_token_ciphertext, created_by, expires_at)
      values (${project}, 'selection', ${slug}, ${hashToken(token)}, 'x', 'reviewer', now() + interval '1 day') returning id`
    for (const item of feedback) await sql`insert into feedback_share_items (share_id, comment_id) values (${id}, ${item})`
    await sql`insert into mcp_workflows (share_id, connection_id, request_key, request_hash) values (${id}, ${connection}, ${randomUUID()}, ${'0'.repeat(64)})`
    shares.push(id)
    return { id: id as string, slug, token, feedback }
  }
  type Share = Awaited<ReturnType<typeof share>>

  async function send(handler: typeof presenceHandler, target: Share, method: string, agent: string, body: unknown, token = target.token) {
    const result = { status: 0, body: {} as Record<string, any>, headers: {} as Record<string, string> }
    const res = {
      setHeader: (key: string, value: string) => { result.headers[key] = value },
      status: (code: number) => { result.status = code; return res },
      json: (value: Record<string, unknown>) => { result.body = value; return res },
    }
    await handler({ method, query: { slug: target.slug }, headers: { authorization: `Bearer ${token}`, 'x-agent-id': agent, 'idempotency-key': randomUUID() }, body } as unknown as VercelRequest, res as unknown as VercelResponse)
    return result
  }
  const report = (target: Share, agent: string, body: Record<string, unknown> = { status: 'working', summary: 'Busy' }, token?: string) => send(presenceHandler, target, 'POST', agent, body, token)
  const tool = (name: string, target: Share, input: Record<string, unknown>) =>
    actionTools.find((item) => item.name === name)!.run({ workId: target.id, agentId: 'worker', promptVersion: '1', ...input }, actor)
  const reportMcp = (target: Share, input: Record<string, unknown> = {}) => tool('report_agent_presence', target, { status: 'working', summary: 'Busy', ...input })
  const progress = (target: Share, feedbackId: string, action: string) => tool('update_feedback_progress', target, { feedbackId, action, summary: `Now ${action}`, idempotencyKey: randomUUID() })

  const agents = async (target: Share) => (await sql`select agent_id from agent_presence where share_id = ${target.id} order by agent_id`).map((row) => row.agent_id as string)
  const events = async (target: Share, type = 'presence.updated') => (await sql`select id from feedback_events where share_id = ${target.id} and event_type = ${type}`).length
  const used = async (target: Share) => (await sql`select attempts from mcp_limits where key = ${`agent-presence:${target.id}`}`)[0]?.attempts ?? 0
  const fill = (target: Share, count: number, secondsAgo = 0) => sql`insert into agent_presence (share_id, agent_id, status, summary, last_seen_at)
    select ${target.id}, 'agent-' || lpad(n::text, 3, '0'), 'working', 'Busy', now() - make_interval(secs => ${secondsAgo} + n * 0.001) from generate_series(1, ${count}::int) n`
  const useUp = (target: Share) => sql`insert into mcp_limits (key, window_start, attempts) values (${`agent-presence:${target.id}`}, clock_timestamp(), 120)
    on conflict (key) do update set window_start = excluded.window_start, attempts = 120`

  it('accepts the longest allowed values over HTTP and MCP, and stores nothing longer', async () => {
    const target = await share()
    expect((await report(target, 'a'.repeat(64), { status: 's'.repeat(64), summary: 'x'.repeat(2000) })).status).toBe(200)
    await reportMcp(target, { agentId: 'b'.repeat(64), summary: 'x'.repeat(2000) })
    const before = [await agents(target), await events(target), await used(target)]
    expect(before).toEqual([['a'.repeat(64), `mcp:${target.id}:${'b'.repeat(64)}`], 2, 2])

    for (const [agent, body, error] of [
      ['a'.repeat(65), { status: 'working' }, 'Agent ID must be at most 64 characters'],
      ['a', { status: 's'.repeat(65) }, 'Presence status must be at most 64 characters'],
      ['a', { status: 'working', summary: 'x'.repeat(2001) }, 'Presence summary must be at most 2000 characters'],
    ] as const) expect(await report(target, agent, body)).toMatchObject({ status: 400, body: { error } })
    for (const input of [{ agentId: 'b'.repeat(65) }, { status: 's'.repeat(65) }, { summary: 'x'.repeat(2001) }]) await expect(reportMcp(target, input)).rejects.toThrow()
    expect([await agents(target), await events(target), await used(target)]).toEqual(before)
  })

  it('refuses a new agent beyond 50 active ones, and always updates a known one', async () => {
    const target = await share()
    await fill(target, 49)
    expect((await report(target, 'fiftieth')).status).toBe(200)
    const full = await agents(target)
    expect(full).toHaveLength(50)

    const refused = await report(target, 'extra')
    expect(refused).toMatchObject({ status: 429, headers: { 'Retry-After': '90' }, body: { error: expect.stringContaining('maximum of 50 active agents') } })
    await expect(reportMcp(target)).rejects.toThrow('agent_limit_reached')
    expect(await events(target)).toBe(1)
    // A refused agent stores nothing, so it does not count either.
    expect(await used(target)).toBe(1)
    expect((await report(target, 'agent-001', { status: 'idle', summary: 'Known' })).status).toBe(200)
    expect(await agents(target)).toEqual(full)
    expect((await send(stateHandler, target, 'GET', 'reader', undefined)).body.presence).toHaveLength(50)
  })

  it('removes only the longest silent agents, and only when a new one needs the place', async () => {
    const target = await share()
    await fill(target, 60, 91)
    expect((await report(target, 'agent-060')).status).toBe(200)
    expect(await agents(target)).toHaveLength(60)
    expect((await report(target, 'new')).status).toBe(200)
    const kept = await agents(target)
    expect(kept).toEqual([...Array.from({ length: 48 }, (_, i) => `agent-${String(i + 1).padStart(3, '0')}`), 'agent-060', 'new'])
    expect(await events(target)).toBe(1)
    expect((await report(target, 'agent-059')).status).toBe(200)
    expect(await agents(target)).toHaveLength(50)
  })

  it('keeps the cap when new and known agents report at the same moment', async () => {
    const target = await share()
    await fill(target, 45)
    const names = [...Array.from({ length: 15 }, (_, i) => `new-${i}`), ...Array.from({ length: 15 }, (_, i) => `agent-${String(i + 1).padStart(3, '0')}`)]
    const statuses = (await Promise.all(names.map((name) => report(target, name, { status: 'idle', summary: 'Together' })))).map((result) => result.status)
    expect(statuses.slice(0, 15).filter((status) => status === 200)).toHaveLength(5)
    expect(statuses.slice(0, 15).filter((status) => status === 429)).toHaveLength(10)
    expect(statuses.slice(15)).toEqual(Array(15).fill(200))
    expect(await agents(target)).toHaveLength(50)
  })

  it('accepts 120 updates a minute per share from HTTP and MCP together, then opens again', async () => {
    const target = await share(), other = await share()
    const statuses = (await Promise.all(Array.from({ length: 119 }, (_, i) => report(target, `agent-${i % 10}`, { status: 'working', summary: `Step ${i}` })))).map((result) => result.status)
    expect(statuses).toEqual(Array(119).fill(200))
    await reportMcp(target)
    const stored = [await agents(target), await events(target)]

    const refused = await report(target, 'agent-1', { status: 'idle', summary: 'Later' })
    expect(refused).toMatchObject({ status: 429, body: { error: expect.stringMatching(/^Presence update limit reached\. Keep working and retry in \d+s\.$/) } })
    expect(Number(refused.headers['Retry-After'])).toBeGreaterThan(0)
    expect(Number(refused.headers['Retry-After'])).toBeLessThanOrEqual(60)
    await expect(reportMcp(target)).rejects.toMatchObject({ status: 429, code: 'rate_limited' })
    expect([await agents(target), await events(target)]).toEqual(stored)
    expect((await report(other, 'agent-1')).status).toBe(200)

    await sql`update mcp_limits set window_start = window_start - interval '1 minute' where key = ${`agent-presence:${target.id}`}`
    expect((await report(target, 'agent-1')).status).toBe(200)
  })

  it('records all work and serves the share while it is at both limits', async () => {
    const target = await share(), [first, second] = target.feedback
    await fill(target, 50)
    await useUp(target)
    const full = await agents(target)
    const status = async (id: string) => (await sql`select implementation_status from comments where id = ${id}`)[0].implementation_status

    for (const [action, expected] of [['claim', 'claimed'], ['start', 'in_progress'], ['note', 'in_progress'], ['block', 'blocked'], ['start', 'in_progress'], ['complete', 'ready_for_testing']]) {
      expect(await progress(target, first, action), action).toMatchObject({ outcome: 'applied', implementationStatus: expected })
      expect(await status(first)).toBe(expected)
    }
    for (const [type, count] of [['comment.claimed', 1], ['comment.started', 2], ['comment.noted', 1], ['comment.blocked', 1], ['comment.ready_for_testing', 1], ['presence.updated', 0]] as const) expect(await events(target, type), type).toBe(count)

    for (const [op, expected] of [['claim', 'claimed'], ['start', 'in_progress'], ['block', 'blocked'], ['complete', 'ready_for_testing']]) {
      expect((await send(opsHandler, target, 'POST', 'http-worker', { op: `comment.${op}`, commentId: second })).status, op).toBe(200)
      expect(await status(second)).toBe(expected)
    }

    const [{ updated_at: updated }] = await sql`select updated_at::text from comments where id = ${first}`
    const resolved = await actionTools.find((item) => item.name === 'set_feedback_status')!.run({ projectId: project, feedbackId: first, status: 'done',
      expectedUpdatedAt: updated.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00'), userRequested: true, reason: 'Checked' }, actor)
    expect(resolved).toMatchObject({ implementationStatus: 'done' })

    expect(await agents(target)).toEqual(full)
    expect(await send(stateHandler, target, 'GET', 'reader', undefined)).toMatchObject({ status: 200, body: { comments: expect.any(Array) } })
  })

  it('counts presence recorded with work, and saves the work of a known agent over the limit', async () => {
    const target = await share(), [feedback] = target.feedback
    await progress(target, target.feedback[1], 'claim')
    expect(await used(target)).toBe(1)
    await useUp(target)
    const before = [await agents(target), await events(target), await used(target)]
    for (const [action, type] of [['claim', 'claimed'], ['start', 'started'], ['block', 'blocked'], ['complete', 'ready_for_testing']]) {
      expect(await progress(target, feedback, action), action).toMatchObject({ outcome: 'applied' })
      expect(await sql`select id from feedback_events where comment_id = ${feedback} and event_type = ${`comment.${type}`}`, action).toHaveLength(1)
    }
    expect((await sql`select implementation_status from comments where id = ${feedback}`)[0].implementation_status).toBe('ready_for_testing')
    expect([await agents(target), await events(target), await used(target)]).toEqual(before)
  })

  it('counts every spelling of a share ID together', async () => {
    const target = await share()
    await reportMcp(target)
    await reportMcp({ ...target, id: target.id.toUpperCase() })
    expect(await sql`select key, attempts from mcp_limits where key ilike ${`agent-presence:${target.id}`}`).toEqual([{ key: `agent-presence:${target.id}`, attempts: 2 }])
  })

  it('counts nothing for a revoked share', async () => {
    const target = await share()
    await sql`update feedback_shares set revoked_at = now() where id = ${target.id}`
    await expect(reportMcp(target)).rejects.toThrow()
    expect((await report(target, 'agent')).status).toBe(410)
    expect(await used(target)).toBe(0)
  })

  it('returns the 50 most recent live agents of a share that already had more', async () => {
    const target = await share()
    await fill(target, 200)
    // All seen at one moment, more recently than the others.
    await sql`insert into agent_presence (share_id, agent_id, status, last_seen_at) select ${target.id}, 'tie-' || lpad(n::text, 3, '0'), 'idle', now() + interval '1 second' from generate_series(40, 1, -1) n`
    const names = (await send(stateHandler, target, 'GET', 'reader', undefined)).body.presence.map((item: { agentId: string }) => item.agentId)
    expect(names).toEqual([...Array.from({ length: 40 }, (_, i) => `tie-${String(i + 1).padStart(3, '0')}`), ...Array.from({ length: 10 }, (_, i) => `agent-${String(i + 1).padStart(3, '0')}`)])
  })

  it('stores presence with work again once there is a place', async () => {
    const target = await share()
    await fill(target, 50)
    await progress(target, target.feedback[0], 'claim')
    await sql`update agent_presence set last_seen_at = now() - interval '91 seconds' where share_id = ${target.id} and agent_id = 'agent-050'`
    await progress(target, target.feedback[0], 'start')
    expect(await agents(target)).toEqual([...Array.from({ length: 49 }, (_, i) => `agent-${String(i + 1).padStart(3, '0')}`), `mcp:${target.id}:worker`])
  })

  it('answers wrong and revoked tokens as before, without using the allowance', async () => {
    const target = await share()
    const wrong = await report(target, 'agent', undefined, 'wrong')
    expect(wrong.status).toBe(401)
    expect(await used(target)).toBe(0)
    await useUp(target)
    await fill(target, 50)
    expect(await report(target, 'agent', undefined, 'wrong')).toEqual(wrong)
    expect(await report(target, 'agent', { status: 's'.repeat(65) }, 'wrong')).toEqual(wrong)
    await sql`update feedback_shares set revoked_at = now() where id = ${target.id}`
    expect(await report(target, 'agent')).toMatchObject({ status: 410, body: { error: 'Share revoked' } })
    expect(await used(target)).toBe(120)
  })

  it('lets only the service role run the replaced functions', async () => {
    const grants = await sql`select p.proname, r.role from pg_proc p cross join (values ('public'), ('anon'), ('authenticated'), ('service_role')) r(role)
      where p.pronamespace = 'public'::regnamespace and p.proname in ('write_agent_presence', 'mcp_work_operation') and has_function_privilege(r.role, p.oid, 'EXECUTE') order by 1`
    expect(grants.map((row) => `${row.proname} ${row.role}`)).toEqual(['mcp_work_operation service_role', 'write_agent_presence service_role'])
  })
})
