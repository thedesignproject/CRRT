// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  acceptInvite, changeProjectMemberRole, listNotificationsForUser, markAllNotificationsRead, mutateProjectFeedback,
  notifyProjectMembersOfCommentActivity, updateProject,
} from '../api/_lib/store.js'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'
import { guestCommentNotificationsSql } from './schema'

it('ships the guest notification functions from the schema source', () => {
  expect(readFileSync('db/migrations/0064_guest_comment_notifications.sql', 'utf8').trim()).toBe(guestCommentNotificationsSql.trim())
})

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('guest comment notifications on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused')
  const projects: string[] = []
  const users: string[] = []
  type Role = 'admin' | 'member' | 'guest'

  async function user() {
    const id = randomUUID()
    users.push(id)
    await sql`insert into auth.users (id, email, email_confirmed_at) values (${id}, ${`${id}@guest.test`}, now())`
    return id
  }
  // Everyone joined a day ago, so older and newer comments can be told apart.
  const join = (project: string, id: string, role: Role, owner = false) => sql`
    insert into public.project_members (project_key, user_id, role, is_owner, created_at)
    values (${project}, ${id}, ${role}, ${owner}, now() - interval '1 day')`

  async function fixture() {
    const project = `guest-${randomUUID()}`
    projects.push(project)
    await sql`insert into public.projects (public_key, slug, name) values (${project}, ${project}, 'Guests')`
    const [owner, admin, member, guest] = [await user(), await user(), await user(), await user()]
    await join(project, owner, 'admin', true)
    await join(project, admin, 'admin')
    await join(project, member, 'member')
    await join(project, guest, 'guest')
    const changeRole = (id: string, role: Role) =>
      changeProjectMemberRole({ projectKey: project, actorUserId: owner, targetUserId: id, role })
    const setVisibility = (id: string, visibility: 'shared' | 'internal') => mutateProjectFeedback(project, owner, id, { visibility })
    return { project, owner, admin, member, guest, changeRole, setVisibility }
  }

  // The comment's name doubles as its author and page.
  async function comment(project: string, name: string, visibility = 'shared') {
    const id = randomUUID()
    await sql`insert into public.comments (id, project_id, visibility, url, comment, author_name, created_by)
      values (${id}, ${project}, ${visibility}, ${`https://guest.test/${name}`}, 'Test', ${name}, 'test')`
    return id
  }
  const activity = (project: string, commentId: string, name: string) =>
    ({ projectKey: project, projectName: 'Guests', commentId, authorName: name, pageUrl: `https://guest.test/${name}` })
  async function post(project: string, name: string, visibility?: string) {
    const id = await comment(project, name, visibility)
    await notifyProjectMembersOfCommentActivity(activity(project, id, name))
    return id
  }
  const rows = (id: string) => sql`select * from public.notifications where user_id = ${id} order by created_at desc, id`
  // What the bell shows, newest first.
  const bell = async (id: string) => (await listNotificationsForUser(id)).map(({ payload }) => [payload.count, payload.latestAuthorName, payload.pageUrl])
  const group = (count: number, name: string) => [count, name, `https://guest.test/${name}`]

  // Runs `first` in an open transaction, waits until `second` is blocked by it, then commits.
  async function overlap<T>(first: (tx: postgres.ReservedSql) => Promise<unknown>, second: () => Promise<T>) {
    const holder = await sql.reserve()
    try {
      const [{ pid }] = await holder`select pg_backend_pid() as pid`
      await holder`begin`
      await first(holder)
      const result = second()
      await vi.waitFor(async () => {
        expect(await sql`select 1 from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))`).not.toHaveLength(0)
      }, { timeout: 3000, interval: 10 })
      await holder`commit`
      return await result
    } finally {
      await holder`rollback`
      holder.release()
    }
  }
  const addNotification = (db: postgres.ISql, id: string, project: string, commentId: string, name: string) => db`
    select * from public.create_or_increment_comment_activity_notification(${id}, ${project}, 'Guests', ${commentId}, ${name}, ${`https://guest.test/${name}`})`

  afterAll(async () => {
    try {
      if (projects.length) {
        await sql`delete from public.notifications where user_id = any(${users})`
        await sql`delete from public.comments where project_id = any(${projects})`
        await sql`delete from public.projects where public_key = any(${projects})`
        await sql`delete from auth.users where id = any(${users})`
      }
    } finally {
      await sql.end()
    }
  })

  it('notifies guests about Shared comments only, and everyone else about both', async () => {
    const { project, owner, admin, member, guest } = await fixture()
    await post(project, 'Shared')
    await post(project, 'Internal', 'internal')
    expect(await bell(guest)).toEqual([group(1, 'Shared')])
    for (const id of [owner, admin, member]) expect(await bell(id)).toEqual([group(2, 'Internal')])
  })

  it('never saves a guest notification for an Internal, missing or moved comment', async () => {
    const { project, guest } = await fixture()
    const other = await fixture()
    const internal = await comment(project, 'Internal', 'internal')
    for (const id of [internal, randomUUID(), await comment(other.project, 'Elsewhere')]) {
      expect(await addNotification(sql, guest, project, id, 'Hidden')).toHaveLength(0)
    }
    expect(await rows(guest)).toHaveLength(0)
  })

  it.each<Role>(['member', 'admin'])('clears read and unread comment notifications when a %s becomes a guest', async (role) => {
    const { project, member, admin, changeRole } = await fixture()
    const other = await fixture()
    const target = role === 'member' ? member : admin
    const bystander = role === 'member' ? admin : member
    await join(other.project, target, 'member')
    await post(project, 'Read', 'internal')
    await markAllNotificationsRead(target)
    await post(project, 'Unread', 'internal')
    await post(other.project, 'Elsewhere', 'internal')
    await sql`insert into public.notifications (user_id, kind, payload) values (${target}, 'invite.received', ${sql.json({ projectKey: project })})`
    const before = await rows(bystander)

    await expect(changeRole(target, 'guest')).resolves.toMatchObject({ changed: true })
    expect((await rows(target)).map(({ kind, payload }) => [kind, payload.projectKey]).sort())
      .toEqual([['comment.activity', other.project], ['invite.received', project]])
    expect(await rows(bystander)).toEqual(before)

    await post(project, 'Internal', 'internal')
    await post(project, 'Shared')
    expect((await bell(target)).filter(([, name]) => name !== 'Elsewhere' && name)).toEqual([group(1, 'Shared')])
  })

  it('keeps a guest\'s notifications when they become a member, and counts Internal comments from then on', async () => {
    const { project, guest, changeRole } = await fixture()
    await post(project, 'Shared')
    await expect(changeRole(guest, 'member')).resolves.toMatchObject({ changed: true })
    await post(project, 'Internal', 'internal')
    expect(await bell(guest)).toEqual([group(2, 'Internal')])
  })

  it.each<[Role, unknown[]]>([['guest', []], ['member', [group(1, 'Internal')]]])('handles notifications left from before an invite is accepted as %s', async (role, expected) => {
    const { project, owner, member } = await fixture()
    await post(project, 'Internal', 'internal')
    await sql`delete from public.project_members where project_key = ${project} and user_id = ${member}`
    await sql`insert into public.project_invites (project_key, email, role, invited_by, expires_at)
      values (${project}, ${`${member}@guest.test`}, ${role}, ${owner}, now() + interval '1 day')`
    await expect(acceptInvite(member, `${member}@guest.test`, project)).resolves.toBe(owner)
    expect(await bell(member)).toEqual(expected)
  })

  it('drops only the Internal comment from a guest\'s group', async () => {
    const { project, owner, admin, member, guest, setVisibility } = await fixture()
    const first = await post(project, 'First')
    await post(project, 'Second')
    const third = await post(project, 'Third')
    const others = async () => [await rows(owner), await rows(admin), await rows(member)]
    const before = await others()

    await setVisibility(first, 'internal')
    expect(await bell(guest)).toEqual([group(2, 'Third')])
    await setVisibility(third, 'internal')
    expect(await bell(guest)).toEqual([group(1, 'Second')])
    expect(await others()).toEqual(before)
  })

  it('removes a guest\'s group once nothing Shared is left, and does not bring it back', async () => {
    const { project, guest, setVisibility } = await fixture()
    const only = await post(project, 'Only')
    await setVisibility(only, 'internal')
    expect(await rows(guest)).toHaveLength(0)
    await setVisibility(only, 'shared')
    expect(await rows(guest)).toHaveLength(0)

    // Hidden a second time, it takes nothing from a newer group.
    await post(project, 'Next')
    await setVisibility(only, 'internal')
    expect(await bell(guest)).toEqual([group(1, 'Next')])
  })

  it('removes the group when every other counted comment was deleted', async () => {
    const { project, guest, setVisibility } = await fixture()
    const deleted = await post(project, 'Deleted')
    const latest = await post(project, 'Latest')
    await sql`delete from public.comments where id = ${deleted}`
    await setVisibility(latest, 'internal')
    expect(await rows(guest)).toHaveLength(0)
  })

  it('leaves groups alone that cannot include the comment', async () => {
    const { project, guest, setVisibility } = await fixture()
    const age = (id: string, interval: string) => sql`update public.comments set created_at = now() - ${interval}::interval where id = ${id}`
    const joinedAfter = await comment(project, 'Before joining')
    await age(joinedAfter, '2 days')
    const old = await post(project, 'Old')
    await age(old, '3 hours')
    await post(project, 'Old too')
    await sql`update public.notifications set created_at = now() - interval '2 hours', read_at = now() - interval '1 hour' where user_id = ${guest}`
    await post(project, 'New')
    await post(project, 'Newest')
    const extension = randomUUID()
    await sql`insert into public.comments (id, project_id, source, created_by_user_id, page_hostname, created_at)
      values (${extension}, ${project}, 'extension', ${guest}, 'guest.test', now() - interval '30 minutes')`

    await setVisibility(joinedAfter, 'internal')
    await setVisibility(extension, 'internal')
    expect(await bell(guest)).toEqual([group(2, 'Newest'), group(2, 'Old too')])
    await setVisibility(old, 'internal')
    expect(await bell(guest)).toEqual([group(2, 'Newest'), group(1, 'Old too')])
  })

  it('drops an Internal comment from a group that was marked read as another comment arrived', async () => {
    const { project, guest, setVisibility } = await fixture()
    const older = await post(project, 'Older')
    await sql`update public.comments set created_at = now() - interval '20 minutes' where id = ${older}`
    await post(project, 'New')
    // The API picks read_at before its update runs, so it can be earlier than the comment it covers.
    await sql`update public.notifications set read_at = created_at - interval '1 millisecond' where user_id = ${guest}`
    await post(project, 'Next')
    await sql`update public.notifications set read_at = created_at - interval '1 minute' where user_id = ${guest} and read_at is null`

    await setVisibility(older, 'internal')
    expect(await bell(guest)).toEqual([group(1, 'Next'), group(1, 'New')])
  })

  it.each([[['Newer', 'Delayed']], [['Delayed', 'Newer']]])('drops Internal comments from a group whose notifications were saved out of order: %j', async (order) => {
    const { project, guest, setVisibility } = await fixture()
    const older = await post(project, 'Older')
    await sql`update public.comments set created_at = now() - interval '20 minutes' where id = ${older}`
    const ids: Record<string, string> = { Delayed: await comment(project, 'Delayed') }
    // This transaction starts first but saves last, so the group's time moves back before the newer comment.
    await sql.begin(async (tx) => {
      await tx`select now()`
      ids.Newer = await post(project, 'Newer')
      await addNotification(tx, guest, project, ids.Delayed, 'Delayed')
    })
    expect(await bell(guest)).toEqual([group(3, 'Delayed')])

    for (const name of order) await setVisibility(ids[name], 'internal')
    expect(await bell(guest)).toEqual([group(1, 'Older')])
  })

  it('keeps a private project\'s guests at nothing while only admins see feedback', async () => {
    const { project, owner, admin, guest, changeRole } = await fixture()
    await post(project, 'Shared')
    await updateProject(project, { widgetPrivate: true, feedbackAccess: 'admins' }, owner)
    expect(await rows(guest)).toHaveLength(0)
    await post(project, 'Private')
    expect(await rows(guest)).toHaveLength(0)
    expect(await bell(admin)).toEqual([group(2, 'Private')])

    await changeRole(admin, 'guest')
    await updateProject(project, { feedbackAccess: 'team' }, owner)
    expect(await bell(admin)).toEqual([])
  })

  it('handles a visibility change that overlaps the notification, in both orders', async () => {
    const { project, owner, guest, setVisibility } = await fixture()
    const hiddenFirst = await comment(project, 'Hidden first')
    expect(await overlap(
      (tx) => tx`select * from public.mutate_actor_feedback(${project}, ${owner}, ${hiddenFirst}, ${sql.json({ visibility: 'internal' })})`,
      async () => addNotification(sql, guest, project, hiddenFirst, 'Hidden first'),
    )).toHaveLength(0)
    expect(await rows(guest)).toHaveLength(0)

    const notifiedFirst = await comment(project, 'Notified first')
    await overlap((tx) => addNotification(tx, guest, project, notifiedFirst, 'Notified first'), () => setVisibility(notifiedFirst, 'internal'))
    expect(await rows(guest)).toHaveLength(0)
  })

  it('counts a new Shared comment that overlaps hiding an earlier one, in both orders', async () => {
    const { project, owner, guest, setVisibility } = await fixture()
    const first = await post(project, 'First')
    const second = await comment(project, 'Second')
    await overlap((tx) => addNotification(tx, guest, project, second, 'Second'), () => setVisibility(first, 'internal'))
    expect(await bell(guest)).toEqual([group(1, 'Second')])

    const third = await comment(project, 'Third')
    await overlap(
      (tx) => tx`select * from public.mutate_actor_feedback(${project}, ${owner}, ${second}, ${sql.json({ visibility: 'internal' })})`,
      async () => addNotification(sql, guest, project, third, 'Third'),
    )
    expect(await bell(guest)).toEqual([group(1, 'Third')])
  })

  it('handles a role change that overlaps the notification, in both orders', async () => {
    const { project, owner, admin, member, changeRole } = await fixture()
    const internal = await comment(project, 'Internal', 'internal')
    expect(await overlap(
      (tx) => tx`select public.change_project_member_role(${project}, ${owner}, ${member}, 'guest')`,
      async () => addNotification(sql, member, project, internal, 'Internal'),
    )).toHaveLength(0)
    expect(await rows(member)).toHaveLength(0)

    await overlap((tx) => addNotification(tx, admin, project, internal, 'Internal'), () => changeRole(admin, 'guest'))
    expect(await rows(admin)).toHaveLength(0)
  })

  it('stays correct without deadlocks when everything happens at once', async () => {
    const { project, member, guest, changeRole, setVisibility } = await fixture()
    const posted: string[] = []
    for (let round = 0; round < 15; round += 1) {
      const [latest, next] = [await post(project, `Posted ${round}`), await comment(project, `Next ${round}`)]
      posted.push(latest, next)
      await Promise.all([
        notifyProjectMembersOfCommentActivity(activity(project, next, `Next ${round}`)),
        setVisibility(latest, 'internal'),
        setVisibility(next, round % 2 ? 'internal' : 'shared'),
        setVisibility(posted[round], round % 3 ? 'internal' : 'shared'),
        changeRole(member, round % 2 ? 'member' : 'guest'),
        round % 4 ? undefined : markAllNotificationsRead(guest),
      ])
      const hidden = await sql`select n.id from public.notifications n
        join public.project_members m on m.user_id = n.user_id and m.project_key = ${project} and m.role = 'guest'
        join public.comments c on c.id::text = n.payload->>'latestCommentId'
        where c.visibility = 'internal' or (n.payload->>'count')::int > (
          select count(*) from public.comments s where s.project_id = ${project} and s.visibility = 'shared')`
      expect(hidden).toHaveLength(0)
    }
  })

  it('limits the functions to the service role', async () => {
    const functions = [
      'create_or_increment_comment_activity_notification(uuid,text,text,uuid,text,text)',
      'clear_new_guest_comment_notifications()',
      'drop_internal_comment_from_guest_notifications()',
    ]
    for (const name of functions) {
      expect([...await sql`select role, has_function_privilege(role, ${`public.${name}`}, 'EXECUTE') as allowed
        from unnest(array['anon', 'authenticated', 'service_role']) as role`])
        .toEqual([{ role: 'anon', allowed: false }, { role: 'authenticated', allowed: false }, { role: 'service_role', allowed: true }])
    }
  })
})
