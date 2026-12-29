// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'
import { storedScreenshotCleanupSql } from './schema'

const remove = vi.hoisted(() => vi.fn())
// Real database client, stubbed storage service.
vi.mock('../api/_lib/supabase.js', async (original) => {
  const actual = await original<typeof import('../api/_lib/supabase.js')>()
  return {
    ...actual,
    getServiceSupabase: () => Object.defineProperty(actual.getServiceSupabase(), 'storage', {
      value: { from: (bucket: string) => ({ remove: (paths: string[]) => remove(bucket, paths) }) },
    }),
  }
})
import { createProof, hashProof } from '../api/_lib/extension-auth-contracts.js'
import { bulkDeleteExtensionComments, deleteExtensionComment } from '../api/_lib/extension-comments.js'
import { processExtensionImageCleanup } from '../api/_lib/extension-image-cleanup.js'
import { deleteCommentById, deleteCommentsForProject, deleteOwnedProject } from '../api/_lib/store.js'
import widgetComments from '../api/v1/widget/comments.js'

it('ships the screenshot cleanup from the schema source', () => {
  expect(readFileSync('db/migrations/0063_stored_screenshot_cleanup.sql', 'utf8').trim()).toBe(storedScreenshotCleanupSql.trim())
})

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('stored screenshot cleanup on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused')
  const origin = 'https://widget.test'
  const bucket = 'extension-feedback-images'
  const projects: string[] = []
  const users: string[] = []
  const paths: string[] = []

  async function fixture() {
    const project = `screenshot-${randomUUID()}`
    const user = randomUUID()
    projects.push(project)
    users.push(user)
    await sql`insert into auth.users (id, email) values (${user}, ${`${user}@widget.test`})`
    await sql`insert into public.projects (public_key, slug, name, allowed_origins) values (${project}, ${project}, 'Screenshots', array['widget.test'])`
    await sql`insert into public.project_members (project_key, user_id, role, is_owner) values (${project}, ${user}, 'admin', true)`
    return { project, user }
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>

  async function comment(project: string | null, { user = null, source = 'widget', screenshot = true }: { user?: string | null; source?: string; screenshot?: boolean } = {}) {
    const id = randomUUID()
    const path = screenshot ? `${project ?? user}/${id}.png` : null
    if (path) paths.push(path)
    await sql`insert into public.comments (id, project_id, source, created_by_user_id, url, page_hostname, comment, screenshot_storage_path)
      values (${id}, ${project}, ${source}, ${user}, ${`${origin}/page`}, 'widget.test', 'Test', ${path})`
    return { id, path: path! }
  }

  const jobs = async () => paths.length ? (await sql`
    select storage_path from public.extension_image_cleanup_jobs where storage_path = any(${paths}) order by storage_path`).map((row) => row.storage_path) : []
  const receipts = (id: string) => sql`select cleanup_pending, cleanup_after > now() + interval '1 hour' as delayed
    from public.deleted_extension_feedback where id = ${id}`

  async function widgetDelete({ project, user }: Fixture, id: string) {
    const token = `crrt_widget_${createProof()}`
    await sql`insert into public.widget_auth_sessions (code_hash, state_hash, pkce_challenge, user_id, project_key, origin, display_name, handoff_expires_at, token_hash, expires_at)
      values (${hashProof(token + 'c')}, ${hashProof('s')}, ${'p'.repeat(43)}, ${user}, ${project}, ${origin}, 'Test', now() + interval '5 minutes', ${hashProof(token)}, now() + interval '1 hour')`
    const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), end: vi.fn() }
    await widgetComments({ method: 'DELETE', headers: { authorization: `Bearer ${token}`, origin }, query: { id } } as never, res as never)
    return res.status.mock.calls[0][0]
  }

  beforeEach(() => {
    remove.mockReset().mockResolvedValue({ error: null })
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterAll(async () => {
    try {
      if (projects.length) {
        await sql`delete from public.comments where project_id = any(${projects}) or created_by_user_id = any(${users})`
        await sql`delete from public.projects where public_key = any(${projects})`
        await sql`delete from auth.users where id = any(${users})`
        await sql`delete from public.deleted_extension_feedback where actor_id = any(${users})`
        await sql`delete from public.extension_image_cleanup_jobs where storage_path = any(${paths})`
      }
    } finally {
      await sql.end()
    }
  })

  it.each<[string, (input: Fixture, id: string) => Promise<unknown>, unknown, boolean]>([
    ['the public API', ({ project }, id) => deleteCommentById(id, project), true, false],
    ['the widget', widgetDelete, 204, true],
    ['the project comment cleanup', ({ project }) => deleteCommentsForProject(project), undefined, true],
    ['project deletion', ({ project, user }) => deleteOwnedProject(project, user), 'deleted', true],
    ['the account cascade', async ({ project, user }) => {
      await sql`update public.project_members set is_owner = false where project_key = ${project}`
      await sql`delete from auth.users where id = ${user}`
    }, undefined, true],
  ])('queues a widget screenshot deleted through %s', async (_name, run, result, signedIn) => {
    const input = await fixture()
    const { id, path } = await comment(input.project, { user: signedIn ? input.user : null })
    expect(await jobs()).not.toContain(path)
    expect(await run(input, id)).toEqual(result)
    expect(await sql`select id from public.comments where id = ${id}`).toHaveLength(0)
    expect((await jobs()).filter((job) => job === path)).toEqual([path])
    expect(await receipts(id)).toHaveLength(0)
  })

  it.each<[string, (input: Fixture, id: string) => Promise<unknown>, unknown]>([
    ['the widget', widgetDelete, 204],
    ['project deletion', ({ project, user }) => deleteOwnedProject(project, user), 'deleted'],
  ])('queues a Storybook screenshot deleted through %s', async (_name, run, result) => {
    const { project, user } = await fixture()
    const connection = randomUUID(), token = hashProof(randomUUID()), path = `${user}/storybook/${randomUUID()}.png`
    paths.push(path)
    await sql`insert into public.storybook_connections (id, project_key, created_by, code_hash, claimed_at, expires_at)
      values (${connection}, ${project}, ${user}, ${hashProof(connection)}, now(), now() + interval '3 minutes')`
    await sql`insert into public.widget_auth_sessions (code_hash, state_hash, pkce_challenge, user_id, project_key, origin, display_name, handoff_expires_at, token_hash, expires_at, storybook_connection_id)
      values (${hashProof(token)}, ${hashProof('s')}, ${'p'.repeat(43)}, ${user}, ${project}, ${origin}, 'Test', now() + interval '5 minutes', ${token}, now() + interval '1 hour', ${connection})`
    const [{ id }] = await sql`select public.create_storybook_comment(${connection}, ${user}, ${origin}, ${token},
      ${sql.json({ pageUrl: `${origin}/page`, selector: 'storybook://button', x: 1, y: 1, body: 'Test', authorName: 'Test', screenshotStoragePath: path })}) as id`
    expect(await run({ project, user }, id)).toBe(result)
    expect(await jobs()).toContain(path)
  })

  it('finishes a widget deletion and a project deletion that overlap', async () => {
    const input = await fixture()
    const { project, user } = input
    const contested = await comment(project, { user })
    const extension = await comment(project, { user, source: 'extension' })
    const holder = await sql.reserve()
    try {
      const [{ pid }] = await holder`select pg_backend_pid() as pid`
      // Sessions waiting for the holder, directly or behind each other.
      const waiting = (count: number) => vi.waitFor(async () => {
        const [row] = await sql`with recursive waiting as (
            select pid from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))
            union select a.pid from pg_stat_activity a join waiting w on w.pid = any(pg_blocking_pids(a.pid))
          ) select count(*)::int as count from waiting`
        expect(row.count).toBe(count)
      }, { timeout: 3000, interval: 10 })
      await holder`begin`
      await holder`select id from public.comments where id = ${contested.id} for update`
      const deletions = [widgetDelete(input, contested.id)]
      await waiting(1)
      deletions.push(deleteOwnedProject(project, user).catch((error: Error) => error.message))
      await waiting(2)
      await holder`commit`
      expect(await Promise.all(deletions)).toEqual([204, 'deleted'])
    } finally {
      await holder`rollback`
      holder.release()
    }
    expect(await jobs()).toEqual(expect.arrayContaining([contested.path, extension.path]))
    expect(await sql`select id from public.comments where project_id = ${project}`).toHaveLength(0)
    expect(await sql`select public_key from public.projects where public_key = ${project}`).toHaveLength(0)
  })

  it('queues nothing without a screenshot, or when the deletion is refused or rolled back', async () => {
    const input = await fixture()
    const { project, user } = input
    const before = await jobs()
    const plain = await comment(project, { screenshot: false })
    await expect(deleteCommentById(plain.id, project)).resolves.toBe(true)

    const signedIn = await comment(project, { user })
    await expect(deleteCommentById(signedIn.id, project)).resolves.toBe(false)
    await expect(deleteOwnedProject(project, randomUUID())).resolves.toBe('forbidden')
    expect(await widgetDelete(await fixture(), signedIn.id)).toBe(404)

    const busy = await comment(project)
    const [batch] = await sql`insert into public.comment_email_batches (delivery_id, batch_index, body, expires_at, lease_token)
      values (${busy.id}, 0, '{}', now() + interval '1 hour', ${randomUUID()}) returning id`
    try {
      await expect(deleteCommentById(busy.id, project)).rejects.toThrow('feedback_delivery_in_progress')
      await expect(deleteOwnedProject(project, user)).rejects.toThrow('feedback_delivery_in_progress')
    } finally {
      await sql`delete from public.comment_email_batches where id = ${batch.id}`
    }

    const rollback = new Error('rollback')
    await expect(sql.begin(async (tx) => {
      await tx`delete from public.comments where id = ${busy.id}`
      expect(await tx`select 1 from public.extension_image_cleanup_jobs where storage_path = ${busy.path}`).toHaveLength(1)
      throw rollback
    })).rejects.toBe(rollback)

    expect(await jobs()).toEqual(before)
    expect(await sql`select id from public.comments where project_id = ${project}`).toHaveLength(2)
  })

  it('keeps extension cleanup and its delayed receipt', async () => {
    const { user } = await fixture()
    const uploading = await comment(null, { user, source: 'extension' })
    const settled = await comment(null, { user, source: 'extension' })
    await sql`select public.register_extension_screenshot_upload(${user}, ${uploading.id}, ${uploading.path}, now() + interval '2 hours')`

    await deleteExtensionComment(user, uploading.id)
    expect(remove).toHaveBeenLastCalledWith(bucket, [uploading.path])
    expect(await jobs()).toContain(uploading.path)
    expect([...await receipts(uploading.id)]).toEqual([{ cleanup_pending: true, delayed: true }])

    await expect(bulkDeleteExtensionComments(user, { mode: 'ids', ids: [settled.id] })).resolves.toMatchObject({ processedIds: [settled.id] })
    expect(remove).toHaveBeenLastCalledWith(bucket, [settled.path])
    expect(await jobs()).not.toContain(settled.path)
    expect([...await receipts(settled.id)]).toEqual([{ cleanup_pending: true, delayed: false }])
  })

  it('removes only the files of deleted comments and retries a failed removal', async () => {
    const { project } = await fixture()
    const [first, second, kept] = [await comment(project), await comment(project), await comment(project)]
    const unrelated = `unrelated/${randomUUID()}.png`
    paths.push(unrelated)
    await sql`insert into public.extension_image_cleanup_jobs (storage_path, next_attempt_at) values (${unrelated}, now() - interval '2 hours')`
    const job = async (path: string) => [...await sql`select attempts, next_attempt_at > now() as later from public.extension_image_cleanup_jobs where storage_path = ${path}`]
    await sql`delete from public.comments where id in (${first.id}, ${second.id})`
    remove.mockImplementation(async (_bucket, [path]) => ({ error: path === first.path ? null : { message: 'unavailable' } }))

    // Name the paths, so jobs that belong to something else on this stack stay as they are.
    await processExtensionImageCleanup([first.path, second.path])
    expect(remove).toHaveBeenCalledWith(bucket, [first.path])
    expect(remove).toHaveBeenCalledWith(bucket, [second.path])
    expect(await jobs()).not.toContain(first.path)
    expect(await job(second.path)).toEqual([{ attempts: 1, later: true }])

    remove.mockResolvedValue({ error: null })
    await processExtensionImageCleanup([second.path])
    expect(await jobs()).not.toContain(second.path)
    expect(await job(unrelated)).toEqual([{ attempts: 0, later: false }])
    const removed = remove.mock.calls.flatMap(([, files]) => files)
    expect(removed).not.toContain(kept.path)
    expect(removed).not.toContain(unrelated)
    expect(await sql`select id from public.comments where id = ${kept.id}`).toHaveLength(1)
  })

  it('has one enabled trigger and keeps both functions away from clients', async () => {
    expect([...await sql`select tgenabled as enabled, tgfoid::regprocedure::text as function,
        has_function_privilege('anon', tgfoid, 'EXECUTE') as anon, has_function_privilege('authenticated', tgfoid, 'EXECUTE') as authenticated
      from pg_trigger where tgrelid = 'public.comments'::regclass and tgname = 'comments_extension_image_cleanup'`])
      .toEqual([{ enabled: 'O', function: 'enqueue_extension_image_cleanup()', anon: false, authenticated: false }])
    expect([...await sql`select role, has_function_privilege(role, 'public.delete_owned_project(text, uuid)', 'EXECUTE') as allowed
      from unnest(array['anon', 'authenticated', 'service_role']) as role`])
      .toEqual([{ role: 'anon', allowed: false }, { role: 'authenticated', allowed: false }, { role: 'service_role', allowed: true }])
  })
})
