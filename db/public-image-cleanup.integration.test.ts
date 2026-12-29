// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'
import { publicImageCleanupSql, publicImageCleanupTriggerSql } from './schema'

// Real database client, storage kept in memory.
const store = vi.hoisted(() => ({ files: new Set<string>(), removed: [] as string[], before: async (_action: string, _path: string): Promise<unknown> => null }))
vi.mock('../api/_lib/supabase.js', async (original) => {
  const actual = await original<typeof import('../api/_lib/supabase.js')>()
  const run = (action: string, bucket: string, path: string, change: () => unknown) =>
    store.before(action, `${bucket}/${path}`).then((error) => error ? { data: null, error } : { data: change(), error: null })
  const storage = { from: (bucket: string) => ({
    download: (path: string) => run('download', bucket, path, () => store.files.has(`${bucket}/${path}`) ? new Blob(['image'], { type: 'image/png' }) : null),
    upload: (path: string) => run('upload', bucket, path, () => store.files.add(`${bucket}/${path}`)),
    remove: ([path]: string[]) => run('remove', bucket, path, () => { store.removed.push(`${bucket}/${path}`); store.files.delete(`${bucket}/${path}`) }),
  }) }
  return { ...actual, getServiceSupabase: () => Object.defineProperty(actual.getServiceSupabase(), 'storage', { value: storage }) }
})
import { createProof, hashProof } from '../api/_lib/extension-auth-contracts.js'
import { deleteExtensionComment } from '../api/_lib/extension-comments.js'
import { processExtensionImageCleanup, processPublicImageCleanup } from '../api/_lib/extension-image-cleanup.js'
import { protectProjectScreenshots } from '../api/_lib/private-project.js'
import { deleteCommentById, deleteCommentsForProject, deleteOwnedProject } from '../api/_lib/store.js'
import { withTrustedUser } from '../api/_lib/trusted-user.js'
import widgetComments from '../api/v1/widget/comments.js'
import { dashboardOperations } from '../server/mcp/dashboard-operations.js'

it('ships the public image cleanup from the schema source', () => {
  for (const [file, source] of [
    ['0068_public_image_cleanup', publicImageCleanupSql],
    ['0069_public_image_cleanup_trigger', publicImageCleanupTriggerSql],
  ]) expect(readFileSync(`db/migrations/${file}.sql`, 'utf8').trim().endsWith(source.trim())).toBe(true)
})

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('public image cleanup on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused')
  const origin = 'https://widget.test'
  const root = `${process.env.SUPABASE_URL}/storage/v1/object/public/feedback-images/`
  const projects: string[] = []
  const users: string[] = []
  const comments: string[] = []
  const cleanPublic = () => processPublicImageCleanup(new AbortController().signal)

  async function fixture(project = `public-image-${randomUUID()}`) {
    const user = randomUUID()
    projects.push(project)
    users.push(user)
    await sql`insert into auth.users (id, email) values (${user}, ${`${user}@widget.test`})`
    await sql`insert into public.projects (public_key, slug, name, allowed_origins) values (${project}, ${project}, 'Images', array['widget.test'])`
    await sql`insert into public.project_members (project_key, user_id, role, is_owner) values (${project}, ${user}, 'admin', true)`
    return { project, user }
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>

  /** A comment showing the public file `path`, or any other image URL. */
  async function comment(project: string | null, { path = `${project}/${randomUUID()}.png`, url = encodeURI(root + path), user = null, source = 'widget', privatePath = null, id = randomUUID() as string }:
    { id?: string; path?: string; url?: string; user?: string | null; source?: string; privatePath?: string | null } = {}) {
    comments.push(id)
    store.files.add(`feedback-images/${path}`)
    if (privatePath) store.files.add(`extension-feedback-images/${privatePath}`)
    await sql`insert into public.comments (id, project_id, source, created_by_user_id, url, page_hostname, comment, image_url, screenshot_storage_path)
      values (${id}, ${project}, ${source}, ${user}, ${`${origin}/page`}, 'widget.test', 'Test', ${url}, ${privatePath})`
    return { id, file: `feedback-images/${path}` }
  }
  const remove = (...ids: string[]) => sql`delete from public.comments where id = any(${ids})`
  const jobs = () => sql`select project_id, image_url, attempts, next_attempt_at > now() as later
    from public.public_image_cleanup_jobs where project_id = any(${projects}) order by created_at`

  const response = () => ({ setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), end: vi.fn() })
  async function widgetDelete({ project, user }: Fixture, id: string) {
    const token = `crrt_widget_${createProof()}`
    await sql`insert into public.widget_auth_sessions (code_hash, state_hash, pkce_challenge, user_id, project_key, origin, display_name, handoff_expires_at, token_hash, expires_at)
      values (${hashProof(token + 'c')}, ${hashProof('s')}, ${'p'.repeat(43)}, ${user}, ${project}, ${origin}, 'Test', now() + interval '5 minutes', ${hashProof(token)}, now() + interval '1 hour')`
    const res = response()
    await widgetComments({ method: 'DELETE', headers: { authorization: `Bearer ${token}`, origin }, query: { id } } as never, res as never)
    return res.status.mock.calls[0][0]
  }
  // The handler and trusted user that an MCP call runs with.
  async function mcpDelete({ user }: Fixture, commentId: string) {
    const req = { method: 'DELETE', headers: { authorization: 'Bearer internal-mcp' }, query: { commentId } } as never, res = response()
    const { default: handler } = await dashboardOperations.find((operation) => operation.name === 'inbox.delete')!.load()
    await withTrustedUser(req, { userId: user, email: `${user}@widget.test`, mcpConnectionId: randomUUID() }, async () => { await handler(req, res as never) })
    return res.status.mock.calls[0][0]
  }

  // The worker takes every due job, so hold back any that were already on this stack.
  beforeAll(() => sql`update public.public_image_cleanup_jobs set next_attempt_at = next_attempt_at + interval '1000 years'`)
  beforeEach(async () => {
    store.files.clear()
    store.removed.length = 0
    store.before = async () => null
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await sql`delete from public.public_image_cleanup_jobs where project_id = any(${projects})`
  })
  afterAll(async () => {
    try {
      await sql`delete from public.comments where project_id = any(${projects}) or created_by_user_id = any(${users})`
      await sql`delete from public.projects where public_key = any(${projects})`
      await sql`delete from auth.users where id = any(${users})`
      await sql`delete from public.deleted_extension_feedback where actor_id = any(${users})`
      await sql`delete from public.public_image_cleanup_jobs where project_id = any(${projects})`
      await sql`delete from public.extension_image_cleanup_jobs where storage_path like any(${projects.map((project) => `${project}/%`)}) or storage_path = any(${comments.map((id) => `widget/${id}`)})`
      await sql`update public.public_image_cleanup_jobs set next_attempt_at = next_attempt_at - interval '1000 years' where next_attempt_at > now() + interval '900 years'`
    } finally {
      await sql.end()
    }
  })

  it.each<[string, string, boolean, (input: Fixture, id: string) => Promise<unknown>, unknown]>([
    ['the public API', 'widget', false, ({ project }, id) => deleteCommentById(id, project), true],
    ['the widget', 'widget', true, widgetDelete, 204],
    ['the extension', 'extension', true, ({ user }, id) => deleteExtensionComment(user, id), undefined],
    ['an MCP call', 'extension', true, mcpDelete, 204],
    ['the project comment cleanup', 'widget', true, ({ project }) => deleteCommentsForProject(project), undefined],
    ['project deletion', 'widget', true, ({ project, user }) => deleteOwnedProject(project, user), 'deleted'],
    ['the account cascade', 'widget', true, async ({ project, user }) => {
      await sql`update public.project_members set is_owner = false where project_key = ${project}`
      await sql`delete from auth.users where id = ${user}`
    }, undefined],
    ['a direct delete', 'widget', false, async (_input, id) => { await remove(id) }, undefined],
  ])('removes the public file of a comment deleted through %s', async (_name, source, signedIn, run, result) => {
    const input = await fixture()
    const { id, file } = await comment(input.project, { source, user: signedIn ? input.user : null })
    const other = await comment((await fixture()).project)
    expect(await run(input, id)).toEqual(result)
    expect(await sql`select id from public.comments where id = ${id}`).toHaveLength(0)
    expect(await jobs()).toHaveLength(1)
    expect(store.files).toContain(file)

    await cleanPublic()
    expect([...store.files]).toEqual([other.file])
    expect(await jobs()).toHaveLength(0)
  })

  it('removes nothing when the image URL is not a file of the comment\'s own project', async () => {
    const { project } = await fixture()
    const nested = await fixture(`${project}/x`)
    const kept = await comment(nested.project)
    store.files.add(`feedback-images/other/a.png`)
    const base = new URL(root)
    const urls = [
      '', 'not a url', 'data:image/png;base64,cG5n', `https://other.test${base.pathname}${project}/a.png`, `${base.protocol}//user@other.test${base.pathname}${project}/a.png`,
      `https:${root}${project}/a.png`, `https://other.test/?u=${root}${project}/a.png`, `${base.origin}.other.test${base.pathname}${project}/a.png`,
      root.replace('feedback-images', 'extension-feedback-images') + `${project}/a.png`, root.replace('/public/', '/sign/') + `${project}/a.png`,
      root, `${root}${project}`, `${root}${project}/`, `${root}${project}x/a.png`, `${root}other/a.png`, `${root}${nested.project}/a.png`, `${root}${project}%2Fx%2Fa.png`,
      `${root}${project}/../other/a.png`, `${root}${project}/%2e%2e/other/a.png`, `${root}${project}/%2e%2e%2fother%2fa.png`, `${root}${project}/%252e%252e%252fa.png`,
      `${root}${project}/..`, `${root}${project}/%2e%2e`, `${root}${project}/%zz.png`, `${root}${project}/a%5cb.png`, `${root}${project}/a%3Fb.png`, `${root}${project}/a%23b.png`,
      `${root}?${project}/a.png`, `${root}#${project}/a.png`, `${root}${'x'.repeat(100_000)}/a.png`,
    ]
    const ids = await Promise.all(urls.map(async (url) => (await comment(project, { url, path: 'other/a.png' })).id))
    // A good one among them is still handled.
    const good = await comment(project)
    await expect(remove(...ids, good.id)).resolves.toBeDefined()
    // The worker, not the trigger, decides what is ours.
    expect(await jobs()).toHaveLength(urls.length + 1)
    await cleanPublic()
    expect(store.removed).toEqual([good.file])
    expect(store.files).toContain(kept.file)
    expect(await jobs()).toHaveLength(0)

    // A comment outside any project has no file of its own here.
    const { user } = await fixture()
    const loose = await comment(null, { user, source: 'extension', path: `${user}/a.png` })
    await remove(loose.id)
    expect(await sql`select 1 from public.public_image_cleanup_jobs where image_url like ${`%${user}%`}`).toHaveLength(0)
  })

  it.each(['', '/x', '/', ' my app', '.Com', 'é'])('removes files of projects whose key ends in "%s"', async (suffix) => {
    const { project } = await fixture(`public-image-${randomUUID()}${suffix}`)
    const plain = await comment(project)
    const query = await comment(project, { path: `${project}/q.png`, url: `${encodeURI(`${root}${project}/q.png`)}?download=1#x` })
    const odd = await comment(project, { path: `${project}/a (1)+[é]*$.png` })
    await remove(plain.id, query.id, odd.id)
    await cleanPublic()
    expect(store.removed.sort()).toEqual([plain.file, query.file, odd.file].sort())
    expect(await jobs()).toHaveLength(0)
  })

  it.each([
    ['a line break in the bucket name', (url: string) => url.replace('feedback-images', 'feedback-\nimages')],
    ['backslashes', (url: string) => url.replace('/public/', '\\public\\')],
    ['a dot segment', (url: string) => url.replace('/public/', '/./public/')],
  ])('removes a file whose URL has %s before the file name', async (_case, write) => {
    const { project } = await fixture()
    const path = `${project}/a.png`
    const { id, file } = await comment(project, { path, url: write(root + path) })
    await remove(id)
    await cleanPublic()
    expect(store.removed).toEqual([file])
    expect(await jobs()).toHaveLength(0)
  })

  it('does not get stuck on unusual file names', async () => {
    const { project } = await fixture()
    const names = ['a%00.png', `${'x'.repeat(100_000)}.png`, '.*', '%5B%5D%5E%7C', '%F0%9F%A5%95.png']
    await remove(...(await Promise.all(names.map((name) => comment(project, { url: `${root}${project}/${name}` })))).map(({ id }) => id))
    await cleanPublic()
    expect(await jobs()).toHaveLength(0)
  })

  const name = 'a (1)é.png'
  it.each([
    ['plainly', encodeURI(name)],
    ['unencoded', name],
    ['fully encoded', [...Buffer.from(name)].map((byte) => `%${byte.toString(16).toUpperCase()}`).join('')],
    ['with a query', `${encodeURI(name)}?v=2#x`],
    ['with a line break', encodeURI(name).replace('1', '1\n')],
  ])('keeps a file until the last comment using it is deleted, when its URL is written %s', async (_spelling, spelled) => {
    const { project } = await fixture()
    const path = `${project}/${name}`
    const [first, last] = [await comment(project, { path }), await comment(project, { path, url: `${root}${project}/${spelled}` })]
    // Only looks similar.
    await comment(project, { path: path.toUpperCase().replace(project.toUpperCase(), project) })
    await remove(first.id)
    await cleanPublic()
    expect(store.removed).toEqual([])
    expect(await jobs()).toHaveLength(0)

    await remove(last.id)
    await cleanPublic()
    expect(store.removed).toEqual([last.file])
    expect(await jobs()).toHaveLength(0)
  })

  it('counts only comments of the same project as using a file', async () => {
    const { project } = await fixture()
    const { id, file } = await comment(project)
    const elsewhere = await comment((await fixture()).project, { path: file.replace('feedback-images/', '') })
    await remove(id)
    await cleanPublic()
    expect(store.removed).toEqual([file])
    // The other project does not own the file, so deleting that comment removes nothing.
    await remove(elsewhere.id)
    await cleanPublic()
    expect(store.removed).toEqual([file])
  })

  it('reads every remaining comment of a project, past the 1,000 rows the API returns at once', async () => {
    const { project } = await fixture()
    const shared = { path: `${project}/shared.png` }
    const deleted = await comment(project, shared)
    const unused = await comment(project)
    await sql`insert into public.comments (project_id, url, comment, image_url)
      select ${project}, 'https://widget.test', 'Test', 'https://other.test/shared.png?' || n from generate_series(1, 2100) n`
    const last = await comment(project, { ...shared, id: randomUUID().replace(/^.{8}/, 'ffffffff') })
    await remove(deleted.id, unused.id)
    await cleanPublic()
    expect(store.removed).toEqual([unused.file])
    await remove(last.id)
    await cleanPublic()
    expect(store.removed).toEqual([unused.file, last.file])
  })

  it('leaves the remaining jobs untouched once its time is up', async () => {
    const { project } = await fixture()
    await remove((await comment(project)).id)
    await processPublicImageCleanup(AbortSignal.abort()).catch(() => {})
    expect(store.removed).toEqual([])
    expect([...await jobs()]).toMatchObject([{ attempts: 0, later: false }])
  })

  it('removes both files of a comment, each from its own bucket, and retries a failed removal', async () => {
    const { project } = await fixture()
    const privatePath = `${project}/private.png`
    const both = await comment(project, { privatePath })
    const fine = await comment(project)
    await remove(both.id, fine.id)
    store.before = async (_action, path) => path === both.file ? { message: 'unavailable' } : null

    // The private worker, which is all that earlier code has, leaves public jobs and files alone.
    await processExtensionImageCleanup([privatePath, both.file, both.file.replace('feedback-images/', '')])
    expect(store.removed).toEqual([`extension-feedback-images/${privatePath}`])
    expect(await jobs()).toHaveLength(2)

    await cleanPublic()
    expect(store.removed).toEqual([`extension-feedback-images/${privatePath}`, fine.file])
    expect([...await jobs()]).toMatchObject([{ attempts: 1, later: true }])
    await cleanPublic()
    expect([...await jobs()]).toMatchObject([{ attempts: 1 }])

    store.before = async () => null
    await sql`update public.public_image_cleanup_jobs set next_attempt_at = now() where project_id = ${project}`
    await cleanPublic()
    expect(store.files.size).toBe(0)
    expect(await jobs()).toHaveLength(0)
  })

  // Every point at which a deletion can land while the project is being made private.
  it.each(['before', 'download', 'upload', 'remove', 'after'])('leaves no file when a comment is deleted while its project becomes private (%s)', async (point) => {
    const { project } = await fixture()
    const { id } = await comment(project)
    const kept = await comment(project)
    const deleteNow = async () => {
      store.before = async () => null
      await remove(id)
      await cleanPublic()
    }
    if (point === 'before') await deleteNow()
    store.before = async (action, path) => {
      const target = path.endsWith(`widget/${id}`) || (await sql`select 1 from public.comments where id = ${id} and image_url like ${`%${path}`}`).length
      if (action === point && target) await deleteNow()
      return null
    }
    await protectProjectScreenshots(project)
    if (point === 'after') await deleteNow()
    expect(await sql`select id from public.comments where id = ${id}`).toHaveLength(0)

    await processExtensionImageCleanup([`widget/${id}`])
    await cleanPublic()
    expect([...store.files]).toEqual([`extension-feedback-images/widget/${kept.id}`])
    expect(await jobs()).toHaveLength(0)
    expect([...await sql`select image_url, screenshot_storage_path as path from public.comments where project_id = ${project}`]).toEqual([{ image_url: null, path: `widget/${kept.id}` }])
  })

  it('leaves no file when the switch waits for a deletion that has not finished', async () => {
    const { project } = await fixture()
    const { id } = await comment(project)
    const holder = await sql.reserve()
    try {
      const [{ pid }] = await holder`select pg_backend_pid() as pid`
      await holder`begin`
      await holder`delete from public.comments where id = ${id}`
      const protection = protectProjectScreenshots(project)
      await vi.waitFor(async () => {
        const [row] = await sql`select count(*)::int as count from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))`
        expect(row.count).toBe(1)
      }, { timeout: 3000, interval: 10 })
      await holder`commit`
      await protection
    } finally {
      await holder`rollback`
      holder.release()
    }
    await processExtensionImageCleanup([`widget/${id}`])
    await cleanPublic()
    expect([...store.files]).toEqual([])
  })

  it('has one enabled trigger, and keeps its function and table away from clients', async () => {
    expect([...await sql`select tgenabled as enabled, tgfoid::regprocedure::text as function, has_function_privilege('anon', tgfoid, 'EXECUTE') as anon,
        has_function_privilege('authenticated', tgfoid, 'EXECUTE') as authenticated, has_function_privilege('service_role', tgfoid, 'EXECUTE') as service
      from pg_trigger where tgrelid = 'public.comments'::regclass and tgname = 'comments_public_image_cleanup'`])
      .toEqual([{ enabled: 'O', function: 'enqueue_public_image_cleanup()', anon: false, authenticated: false, service: true }])
    expect([...await sql`select relrowsecurity as secure, (select count(*)::int from pg_policy where polrelid = c.oid) as policies
      from pg_class c where oid = 'public.public_image_cleanup_jobs'::regclass`]).toEqual([{ secure: true, policies: 0 }])
    const { project } = await fixture()
    await remove((await comment(project)).id)
    const rollback = new Error('rollback')
    for (const role of ['anon', 'authenticated']) await expect(sql.begin(async (tx) => {
      await tx`grant select on public.public_image_cleanup_jobs to anon, authenticated`
      await tx.unsafe(`set local role ${role}`)
      expect(await tx`select 1 from public.public_image_cleanup_jobs`).toHaveLength(0)
      throw rollback
    })).rejects.toBe(rollback)
    expect(await jobs()).toHaveLength(1)
  })
})
