// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { acceptInvite, createInvite, removeProjectMember } from '../api/_lib/store.js'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'
import { memberRemovalInvitesSql } from './schema'

it('ships the member removal function from the schema source', () => {
  expect(readFileSync('db/migrations/0062_member_removal_invites.sql', 'utf8').trim()).toBe(memberRemovalInvitesSql.trim())
})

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

  // A current member with an admin invite that is still pending.
  async function invitedMember(options?: Parameters<typeof fixture>[0]) {
    const input = await fixture(options)
    await sql`insert into public.project_members (project_key, user_id, role) values (${input.project}, ${input.recipient.id}, 'member')`
    await sql`update public.project_invites set role = 'admin' where project_key = ${input.project}`
    return input
  }

  const invites = async (project: string) => (await sql`
    select email from public.project_invites where project_key = ${project} order by email`).map((row) => row.email)
  const memberRole = async (project: string, user: string) => (await sql`
    select role from public.project_members where project_key = ${project} and user_id = ${user}`)[0]?.role
  const seats = async (owner: string) => (await sql`
    select count(*)::int as count from public.cloud_internal_identities(${owner})`)[0].count

  // Commits `first` only once `second`, on its own connection, is waiting for it.
  async function overlap(first: (tx: postgres.ISql) => Promise<unknown>, second: (db: postgres.ISql) => Promise<unknown>) {
    const connection = await sql.reserve()
    try {
      const [{ pid }] = await connection`select pg_backend_pid() as pid`
      const { result } = await sql.begin(async (tx) => {
        await first(tx)
        const result = Promise.allSettled([second(connection)])
        await vi.waitFor(async () => {
          const [{ waiting }] = await tx`select pg_backend_pid() = any(pg_blocking_pids(${pid})) as waiting`
          expect(waiting).toBe(true)
        })
        return { result }
      })
      return (await result)[0]
    } finally {
      connection.release()
    }
  }
  const remove = ({ project, owner, recipient }: Awaited<ReturnType<typeof fixture>>) => (db: postgres.ISql) =>
    db`select public.remove_project_member(${project}, ${owner.id}, ${recipient.id}) as status`
  const accept = ({ project, recipient }: Awaited<ReturnType<typeof fixture>>) => (db: postgres.ISql) =>
    db`select public.accept_project_invite_with_seat(${recipient.id}, ${recipient.email}, ${project})`

  it.each([true, false])('cancels only the removed member\'s invite (confirmed email: %s)', async (confirmed) => {
    const input = await invitedMember({ confirmed })
    const { project, owner, inviter, recipient } = input
    const other = await invitedMember()
    await sql`update auth.users set email = upper(email) where id = ${recipient.id}`
    await sql`insert into public.project_invites (project_key, email, invited_by)
      values (${project}, ${other.recipient.email}, ${inviter.id}), (${other.project}, ${recipient.email}, ${other.inviter.id})`
    expect(await seats(owner.id)).toBe(4)

    await expect(removeProjectMember(project, owner.id, recipient.id)).resolves.toBe(true)

    expect(await invites(project)).toEqual([other.recipient.email])
    expect(await invites(other.project)).toEqual([other.recipient.email, recipient.email].sort())
    expect(await seats(owner.id)).toBe(3)
    await sql`update auth.users set email_confirmed_at = now() where id = ${recipient.id}`
    await expect(acceptInvite(recipient.id, recipient.email, project)).rejects.toThrow('not_found')
    expect(await memberRole(project, recipient.id)).toBeUndefined()

    await createInvite({ projectKey: project, email: recipient.email, role: 'guest', invitedBy: inviter.id })
    await expect(acceptInvite(recipient.id, recipient.email, project)).resolves.toBe(inviter.id)
    expect(await memberRole(project, recipient.id)).toBe('guest')
  })

  it('keeps invites when the removal is refused', async () => {
    const input = await invitedMember()
    const { project, owner, inviter, recipient } = input
    const outsider = await user()
    await sql`insert into public.project_invites (project_key, email, invited_by)
      values (${project}, ${owner.email}, ${inviter.id}), (${project}, ${outsider.email}, ${inviter.id})`
    const before = await invites(project)
    expect(before).toHaveLength(3)

    await expect(removeProjectMember(project, recipient.id, recipient.id)).rejects.toThrow('forbidden')
    await expect(removeProjectMember(project, inviter.id, owner.id)).rejects.toThrow('owner_protected')
    await expect(removeProjectMember(project, inviter.id, outsider.id)).resolves.toBe(false)
    expect(await invites(project)).toEqual(before)

    const [comment] = await sql`insert into public.comments (project_id, comment, status, github_issue_lease_token, github_issue_lease_expires_at)
      values (${project}, 'busy', 'approved', ${randomUUID()}, now() + interval '1 hour') returning id`
    await expect(removeProjectMember(project, owner.id, recipient.id)).rejects.toThrow('github_issue_creation_in_progress')
    await sql`update public.comments set github_issue_lease_token = null, github_issue_lease_expires_at = null where id = ${comment.id}`
    const [work] = await sql`insert into public.comment_external_work (comment_id, project_id, provider, state, lease_token, lease_expires_at, uncertain_at)
      values (${comment.id}, ${project}, 'linear', 'creating', ${randomUUID()}, now(), now()) returning id`
    await expect(removeProjectMember(project, owner.id, recipient.id)).rejects.toThrow('tracker_dispatch_in_progress')
    await sql`update public.comment_external_work set uncertain_at = null where id = ${work.id}`
    const [batch] = await sql`insert into public.comment_email_batches (delivery_id, batch_index, body, expires_at, lease_token)
      values (${comment.id}, 0, '{}', now() + interval '1 hour', ${randomUUID()}) returning id`
    try {
      await expect(removeProjectMember(project, owner.id, recipient.id)).rejects.toThrow('feedback_delivery_in_progress')
    } finally {
      await sql`delete from public.comment_email_batches where id = ${batch.id}`
    }
    expect(await invites(project)).toEqual(before)
    expect(await memberRole(project, recipient.id)).toBe('member')
  })

  it('rejects an acceptance that waited for the removal', async () => {
    const input = await invitedMember()
    expect(await overlap(remove(input), accept(input))).toMatchObject({ status: 'rejected', reason: { message: 'not_found' } })
    expect(await memberRole(input.project, input.recipient.id)).toBeUndefined()
    expect(await invites(input.project)).toEqual([])
  })

  it('removes a member whose acceptance it waited for', async () => {
    const input = await fixture()
    expect(await overlap(accept(input), remove(input))).toMatchObject({ status: 'fulfilled', value: [{ status: 'removed' }] })
    expect(await memberRole(input.project, input.recipient.id)).toBeUndefined()
    expect(await invites(input.project)).toEqual([])
  })

  it('cancels an invite committed while the removal waited', async () => {
    const input = await invitedMember()
    const { project, inviter, recipient } = input
    await sql`delete from public.project_invites where project_key = ${project}`
    const invite = (db: postgres.ISql) => db`insert into public.project_invites (project_key, email, role, invited_by)
      values (${project}, ${recipient.email}, 'admin', ${inviter.id})`
    expect(await overlap(invite, remove(input))).toMatchObject({ status: 'fulfilled', value: [{ status: 'removed' }] })
    expect(await invites(project)).toEqual([])
  })

  it('does not raise the role of an existing member', async () => {
    const { project, recipient } = await invitedMember()
    await acceptInvite(recipient.id, recipient.email, project)
    expect(await memberRole(project, recipient.id)).toBe('member')
    expect(await invites(project)).toEqual([])
  })

  it('keeps the removal functions limited to the service role', async () => {
    expect(await sql`
      select p.proname as name, p.prosecdef as definer, r.role
      from pg_proc p cross join (values ('public'), ('anon'), ('authenticated'), ('service_role')) r(role)
      where p.pronamespace = 'public'::regnamespace and p.proname like 'remove_project_member%'
        and has_function_privilege(r.role, p.oid, 'EXECUTE')
      order by p.proname`).toEqual([
      { name: 'remove_project_member', definer: false, role: 'service_role' },
      { name: 'remove_project_member_unfenced', definer: true, role: 'service_role' },
    ])
  })
})
