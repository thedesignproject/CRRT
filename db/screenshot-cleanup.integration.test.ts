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

it('ships the screenshot cleanup trigger from the schema source', () => {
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
    // Jobs from other tests stay queued.
    remove.mockReset().mockImplementation(async (_bucket, [path]) => ({ error: paths.includes(path) ? null : { message: 'not this test' } }))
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

  it('queues a Storybook screenshot', async () => {
    const { project, user } = await fixture()
    const connection = randomUUID(), token = hashProof(randomUUID()), path = `${user}/storybook/${randomUUID()}.png`
    paths.push(path)
    await sql`insert into public.storybook_connections (id, project_key, created_by, code_hash, claimed_at, expires_at)
      values (${connection}, ${project}, ${user}, ${hashProof(connection)}, now(), now() + interval '3 minutes')`
    await sql`insert into public.widget_auth_sessions (code_hash, state_hash, pkce_challenge, user_id, project_key, origin, display_name, handoff_expires_at, token_hash, expires_at, storybook_connection_id)
      values (${hashProof(token)}, ${hashProof('s')}, ${'p'.repeat(43)}, ${user}, ${project}, ${origin}, 'Test', now() + interval '5 minutes', ${token}, now() + interval '1 hour', ${connection})`
    const [{ id }] = await sql`select public.create_storybook_comment(${connection}, ${user}, ${origin}, ${token},
      ${sql.json({ pageUrl: `${origin}/page`, selector: 'storybook://button', x: 1, y: 1, body: 'Test', authorName: 'Test', screenshotStoragePath: path })}) as id`
    expect(await widgetDelete({ project, user }, id)).toBe(204)
    expect(await jobs()).toContain(path)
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
    await sql`delete from public.comments where id in (${first.id}, ${second.id})`
    remove.mockImplementation(async (_bucket, [path]) => ({ error: path === first.path ? null : { message: 'unavailable' } }))

    await processExtensionImageCleanup()
    expect(remove).toHaveBeenCalledWith(bucket, [first.path])
    expect(remove).toHaveBeenCalledWith(bucket, [second.path])
    expect(await jobs()).not.toContain(first.path)
    expect([...await sql`select attempts, next_attempt_at > now() as later from public.extension_image_cleanup_jobs where storage_path = ${second.path}`])
      .toEqual([{ attempts: 1, later: true }])

    remove.mockImplementation(async (_bucket, [path]) => ({ error: path === second.path ? null : { message: 'not this test' } }))
    await sql`update public.extension_image_cleanup_jobs set next_attempt_at = now() - interval '1 minute' where storage_path = ${second.path}`
    await processExtensionImageCleanup()
    expect(await jobs()).not.toContain(second.path)
    expect(remove.mock.calls.flatMap(([, removed]) => removed)).not.toContain(kept.path)
    expect(await sql`select id from public.comments where id = ${kept.id}`).toHaveLength(1)
  })

  it('has one enabled trigger whose function clients cannot execute', async () => {
    expect([...await sql`select tgenabled as enabled, tgfoid::regprocedure::text as function,
        has_function_privilege('anon', tgfoid, 'EXECUTE') as anon, has_function_privilege('authenticated', tgfoid, 'EXECUTE') as authenticated
      from pg_trigger where tgrelid = 'public.comments'::regclass and tgname = 'comments_extension_image_cleanup'`])
      .toEqual([{ enabled: 'O', function: 'enqueue_extension_image_cleanup()', anon: false, authenticated: false }])
  })
})
