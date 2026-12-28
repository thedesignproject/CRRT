// @vitest-environment node
import { randomUUID } from 'node:crypto'
import type { VercelRequest } from '@vercel/node'
import postgres from 'postgres'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { hashProof, pkceChallenge } from '../api/_lib/extension-auth-contracts.js'
import { createWidgetHandoff, exchangeWidgetHandoff, requireWidgetSession, revokeWidgetSession } from '../api/_lib/widget-session.js'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('widget sessions on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused')
  const projects: string[] = []
  const users: string[] = []
  const origin = 'https://widget.test'
  const state = 'a'.repeat(43)
  const verifier = 'b'.repeat(43)

  async function fixture(storybook = false) {
    const projectKey = `widget-${randomUUID()}`
    const userId = randomUUID()
    const email = `${userId}@widget.test`
    const connection = storybook ? randomUUID() : null
    projects.push(projectKey)
    users.push(userId)
    await sql`insert into auth.users (id, email) values (${userId}, ${email})`
    await sql`insert into public.projects (public_key, slug, name, allowed_origins)
      values (${projectKey}, ${projectKey}, 'Widget test', array['widget.test'])`
    if (connection) {
      await sql`insert into public.storybook_connections (id, project_key, created_by, code_hash, expires_at)
        values (${connection}, ${projectKey}, ${userId}, ${hashProof(connection)}, now() + interval '3 minutes')`
    }
    const handoff = async () => {
      const { code } = await createWidgetHandoff(
        { projectKey, origin, state, codeChallenge: pkceChallenge(verifier) },
        { userId, email },
        connection,
      )
      return { code, state, verifier, projectKey }
    }
    return { userId, projectKey, connection, handoff }
  }

  function bearer(token: string, requestOrigin = origin) {
    return { headers: { authorization: `Bearer ${token}`, origin: requestOrigin } } as VercelRequest
  }

  async function expectUnused(code: string) {
    expect(await sql`select token_hash from public.widget_auth_sessions where code_hash = ${hashProof(code)}`)
      .toEqual([{ token_hash: null }])
  }

  afterAll(async () => {
    try {
      if (projects.length) await sql`delete from public.projects where public_key = any(${projects})`
      if (users.length) await sql`delete from auth.users where id = any(${users})`
    } finally {
      await sql.end()
    }
  })

  it.each([
    'public.exchange_widget_handoff(text,text,text,text,text,uuid,text)',
    'public.read_widget_session(text,text,uuid)',
  ])('restricts effective EXECUTE for %s', async (signature) => {
    const [grants] = await sql`
      select has_function_privilege('anon', ${signature}, 'EXECUTE') as anon,
             has_function_privilege('authenticated', ${signature}, 'EXECUTE') as authenticated,
             has_function_privilege('service_role', ${signature}, 'EXECUTE') as service_role
    `
    expect(grants).toEqual({ anon: false, authenticated: false, service_role: true })
  })

  it.each([{ storybook: false }, { storybook: true }])(
    'rejects existing sessions and pending exchanges during a ban (Storybook: $storybook)',
    async ({ storybook }) => {
      const { userId, connection, handoff } = await fixture(storybook)
      const first = await handoff()
      const pending = await handoff()
      const session = await exchangeWidgetHandoff(first, origin, connection)
      const req = bearer(session.accessToken)
      await expect(requireWidgetSession(req, connection)).resolves.toMatchObject({ user_id: userId })

      await sql`update auth.users set banned_until = now() + interval '1 day' where id = ${userId}`
      await expect(requireWidgetSession(req, connection)).rejects.toMatchObject({ status: 401 })
      await expect(exchangeWidgetHandoff(pending, origin, connection)).rejects.toMatchObject({ status: 400 })
      await expectUnused(pending.code)

      await sql`update auth.users set banned_until = now() - interval '1 second' where id = ${userId}`
      await expect(requireWidgetSession(req, connection)).resolves.toMatchObject({ user_id: userId })
      await expect(exchangeWidgetHandoff(pending, origin, connection)).resolves.toHaveProperty('accessToken')
    },
  )

  it('signs out only the presented website session during a ban', async () => {
    const { userId, handoff } = await fixture()
    const session = await exchangeWidgetHandoff(await handoff(), origin)
    const other = await exchangeWidgetHandoff(await handoff(), origin)
    const req = bearer(session.accessToken)
    const remaining = () => sql`select token_hash from public.widget_auth_sessions where user_id = ${userId}`

    await sql`update auth.users set banned_until = now() + interval '1 day' where id = ${userId}`
    await expect(revokeWidgetSession(bearer(session.accessToken, origin + ':444'))).rejects.toMatchObject({ status: 401 })
    expect(await remaining()).toHaveLength(2)
    await revokeWidgetSession(req)
    expect(await remaining()).toEqual([{ token_hash: hashProof(other.accessToken) }])
    await expect(revokeWidgetSession(req)).rejects.toMatchObject({ status: 401 })

    await sql`update auth.users set banned_until = null where id = ${userId}`
    await expect(requireWidgetSession(req)).rejects.toMatchObject({ status: 401 })
    await expect(requireWidgetSession(bearer(other.accessToken))).resolves.toMatchObject({ user_id: userId })
    await sql`update public.widget_auth_sessions set expires_at = now() - interval '1 second' where user_id = ${userId}`
    await expect(revokeWidgetSession(bearer(other.accessToken))).rejects.toMatchObject({ status: 401 })
  })

  it('signs out only the presented Storybook session during a ban and allows a retry', async () => {
    const { userId, connection, handoff } = await fixture(true)
    const session = await exchangeWidgetHandoff(await handoff(), origin, connection)
    const other = await exchangeWidgetHandoff(await handoff(), origin, connection)
    const req = bearer(session.accessToken)
    const remaining = () => sql`select token_hash from public.widget_auth_sessions where user_id = ${userId}`

    await sql`update auth.users set banned_until = now() + interval '1 day' where id = ${userId}`
    await revokeWidgetSession(bearer(session.accessToken, origin + ':444'), connection)
    await revokeWidgetSession(req, randomUUID())
    expect(await remaining()).toHaveLength(2)
    await revokeWidgetSession(req, connection)
    await revokeWidgetSession(req, connection)
    expect(await remaining()).toEqual([{ token_hash: hashProof(other.accessToken) }])

    await sql`update auth.users set banned_until = null where id = ${userId}`
    await expect(requireWidgetSession(req, connection)).rejects.toMatchObject({ status: 401 })
    await expect(requireWidgetSession(bearer(other.accessToken), connection)).resolves.toMatchObject({ user_id: userId })
  })

  it('rejects a soft-deleted account without consuming its handoff', async () => {
    const { userId, handoff } = await fixture()
    const session = await exchangeWidgetHandoff(await handoff(), origin)
    const pending = await handoff()
    await sql`update auth.users set deleted_at = now() where id = ${userId}`
    await expect(requireWidgetSession(bearer(session.accessToken))).rejects.toMatchObject({ status: 401 })
    await expect(exchangeWidgetHandoff(pending, origin)).rejects.toMatchObject({ status: 400 })
    await expectUnused(pending.code)
  })

  it('preserves origin, proof, expiry and connection binding and consumes a handoff once', async () => {
    const { connection, handoff } = await fixture(true)
    const other = await fixture(true)
    const input = await handoff()
    await expect(exchangeWidgetHandoff(input, origin)).rejects.toMatchObject({ status: 400 })
    await expect(exchangeWidgetHandoff(input, origin + ':444', connection)).rejects.toMatchObject({ status: 400 })
    await expect(exchangeWidgetHandoff({ ...input, verifier: state }, origin, connection)).rejects.toMatchObject({ status: 400 })
    await expect(exchangeWidgetHandoff({ ...input, state: verifier }, origin, connection)).rejects.toMatchObject({ status: 400 })
    await expect(exchangeWidgetHandoff({ ...input, projectKey: other.projectKey }, origin, connection)).rejects.toMatchObject({ status: 400 })
    await expect(exchangeWidgetHandoff(input, origin, other.connection)).rejects.toMatchObject({ status: 400 })
    await expectUnused(input.code)
    const attempts = await Promise.allSettled([
      exchangeWidgetHandoff(input, origin, connection),
      exchangeWidgetHandoff(input, origin, connection),
    ])
    const accepted = attempts.filter((result) => result.status === 'fulfilled')
    expect(accepted).toHaveLength(1)
    expect(attempts.find((result) => result.status === 'rejected')).toMatchObject({ reason: { status: 400 } })
    const token = accepted[0].value.accessToken
    await expect(requireWidgetSession(bearer(token))).rejects.toMatchObject({ status: 401 })
    await expect(revokeWidgetSession(bearer(token))).rejects.toMatchObject({ status: 401 })
    await expect(requireWidgetSession(bearer(token, origin + ':444'), connection)).rejects.toMatchObject({ status: 401 })
    await expect(requireWidgetSession(bearer(token), connection)).resolves.toMatchObject({ origin })
    await sql`update public.widget_auth_sessions set expires_at = now() - interval '1 second' where code_hash = ${hashProof(input.code)}`
    await expect(requireWidgetSession(bearer(token), connection)).rejects.toMatchObject({ status: 401 })

    const expired = await handoff()
    await sql`update public.widget_auth_sessions set handoff_expires_at = now() - interval '1 second'
      where code_hash = ${hashProof(expired.code)}`
    await expect(exchangeWidgetHandoff(expired, origin, connection)).rejects.toMatchObject({ status: 400 })
    await expectUnused(expired.code)
  })

  it('waits for an in-flight ban and rejects the exchange after the ban commits', async () => {
    const { userId, projectKey, handoff } = await fixture()
    const input = await handoff()
    const connection = await sql.reserve()
    try {
      const [{ pid }] = await connection`select pg_backend_pid() as pid`
      const { result } = await sql.begin(async (tx) => {
        await tx`update auth.users set banned_until = now() + interval '1 day' where id = ${userId}`
        const result = Promise.resolve(connection`select * from public.exchange_widget_handoff(
          ${hashProof(input.code)}, ${hashProof(state)}, ${pkceChallenge(verifier)}, ${projectKey},
          ${origin}, null, ${hashProof(randomUUID())})`).then((rows) => ({ rows }), (error: unknown) => ({ error }))
        await vi.waitFor(async () => {
          const [{ waiting }] = await tx`select pg_backend_pid() = any(pg_blocking_pids(${pid})) as waiting`
          expect(waiting).toBe(true)
        })
        return { result }
      })
      expect(await result).toEqual({ rows: [] })
    } finally {
      connection.release()
    }
    await expectUnused(input.code)
  })
})
