// @vitest-environment node
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { acceptInvite } from '../api/_lib/store.js'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('invite acceptance on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused')
  const projects: string[] = []
  const users: string[] = []

  async function user(confirmed = true) {
    const id = randomUUID()
    const email = `${id}@invite.test`
    users.push(id)
    await sql`insert into auth.users (id, email, email_confirmed_at)
      values (${id}, ${email}, case when ${confirmed} then now() else null end)`
    return { id, email }
  }

  async function fixture({ confirmed = true, expired = false } = {}) {
    const project = `invite-${randomUUID()}`
    projects.push(project)
    const owner = await user()
    const inviter = await user()
    const recipient = await user(confirmed)
    await sql`insert into public.projects (public_key, slug, name) values (${project}, ${project}, 'Invite test')`
    await sql`insert into public.project_members (project_key, user_id, role, is_owner)
      values (${project}, ${owner.id}, 'admin', true), (${project}, ${inviter.id}, 'admin', false)`
    await sql`insert into public.project_invites (project_key, email, role, invited_by, expires_at)
      values (${project}, ${recipient.email}, 'member', ${inviter.id},
        case when ${expired} then now() - interval '1 minute' else now() + interval '1 day' end)`
    return { project, owner, inviter, recipient }
  }

  async function expectPending({ project, recipient }: Awaited<ReturnType<typeof fixture>>) {
    expect(await sql`select email from public.project_invites where project_key = ${project}`)
      .toEqual([{ email: recipient.email }])
    expect(await sql`select user_id from public.project_members where project_key = ${project} and user_id = ${recipient.id}`)
      .toEqual([])
  }

  afterAll(async () => {
    try {
      if (projects.length) await sql`delete from public.projects where public_key = any(${projects})`
      if (users.length) await sql`delete from auth.users where id = any(${users})`
    } finally {
      await sql.end()
    }
  })

  it('restricts effective RPC execution to the service role', async () => {
    const signature = 'public.accept_project_invite_with_seat(uuid,text,text)'
    const [privileges] = await sql`
      select has_function_privilege('anon', ${signature}, 'EXECUTE') as anon,
             has_function_privilege('authenticated', ${signature}, 'EXECUTE') as authenticated,
             has_function_privilege('service_role', ${signature}, 'EXECUTE') as service_role
    `
    expect(privileges).toEqual({ anon: false, authenticated: false, service_role: true })
  })

  it('requires confirmation and consumes the invitation exactly once after confirmation', async () => {
    const input = await fixture({ confirmed: false })
    const { project, recipient, inviter } = input
    await expect(acceptInvite(recipient.id, recipient.email, project)).rejects.toThrow('not_found')
    await expectPending(input)

    await sql`update auth.users set email_confirmed_at = now() where id = ${recipient.id}`
    await expect(acceptInvite(recipient.id, ` ${recipient.email.toUpperCase()} `, project)).resolves.toBe(inviter.id)
    await expect(acceptInvite(recipient.id, recipient.email, project)).resolves.toBeNull()
    expect(await sql`select email from public.project_invites where project_key = ${project}`).toEqual([])
    expect(await sql`select role from public.project_members where project_key = ${project} and user_id = ${recipient.id}`)
      .toEqual([{ role: 'member' }])
  })

  it('rejects a stale session email after the confirmed address changes', async () => {
    const input = await fixture()
    const { project, recipient } = input
    await sql`update auth.users set email = ${`changed-${recipient.email}`} where id = ${recipient.id}`
    await expect(acceptInvite(recipient.id, recipient.email, project)).rejects.toThrow('not_found')
    await expectPending(input)
  })

  it('leaves an expired invitation unconsumed', async () => {
    const input = await fixture({ expired: true })
    await expect(acceptInvite(input.recipient.id, input.recipient.email, input.project)).rejects.toThrow('not_found')
    await expectPending(input)
  })

  it('rejects an invitation from a removed inviter', async () => {
    const input = await fixture()
    const { project, owner, inviter, recipient } = input
    const [removal] = await sql`select public.remove_project_member(${project}, ${owner.id}, ${inviter.id}) as status`
    expect(removal.status).toBe('removed')
    await expect(acceptInvite(recipient.id, recipient.email, project)).rejects.toThrow('not_found')
    await expectPending(input)
  })

  it('waits for an in-flight demotion and checks the committed role before accepting', async () => {
    const input = await fixture()
    const { project, owner, inviter, recipient } = input
    const connection = await sql.reserve()
    try {
      const [{ pid }] = await connection`select pg_backend_pid() as pid`
      const { result } = await sql.begin(async (tx) => {
        const [demotion] = await tx`select public.change_project_member_role(${project}, ${owner.id}, ${inviter.id}, 'member') as result`
        expect(demotion.result).toMatchObject({ status: 'updated', role: 'member' })
        const result = Promise.allSettled([
          connection`select public.accept_project_invite_with_seat(${recipient.id}, ${recipient.email}, ${project})`,
        ])
        await vi.waitFor(async () => {
          const [{ waiting }] = await tx`select pg_backend_pid() = any(pg_blocking_pids(${pid})) as waiting`
          expect(waiting).toBe(true)
        })
        return { result }
      })
      expect((await result)[0]).toMatchObject({ status: 'rejected', reason: { message: 'not_found' } })
    } finally {
      connection.release()
    }
    await expectPending(input)
  })
})
