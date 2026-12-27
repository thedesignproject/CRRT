// @vitest-environment node
import { randomUUID } from 'node:crypto'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { requireUser } from '../api/_lib/auth.js'
import importFeedback from '../api/v1/extension/import.js'
import claimProject from '../api/v1/projects/claim.js'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'

vi.mock('../api/_lib/auth.js', () => ({ requireUser: vi.fn() }))

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('project ownership admission on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused')
  const actor = randomUUID()
  const otherUser = randomUUID()
  const widgetKey = `widget-${randomUUID()}`
  const newKey = `dashboard-${randomUUID()}`
  const importedKey = `import-${randomUUID()}`
  const legacyFeedback = randomUUID()

  function feedback() {
    return { id: randomUUID(), pageUrl: 'https://example.test/', selector: 'body', x: 1, y: 2, body: 'Local feedback' }
  }

  async function call(handler: typeof claimProject, userId: string, body: unknown) {
    vi.mocked(requireUser).mockResolvedValueOnce({ userId, email: `${userId}@example.test` })
    const response = {
      statusCode: 200,
      body: null as unknown,
      setHeader: vi.fn(),
      status(code: number) { this.statusCode = code; return this },
      json(value: unknown) { this.body = value; return this },
    }
    await handler({ method: 'POST', body, headers: {}, query: {} } as VercelRequest, response as unknown as VercelResponse)
    return response
  }

  beforeAll(async () => {
    for (const userId of [actor, otherUser]) {
      await sql`insert into auth.users (id, email) values (${userId}, ${`${userId}@example.test`})`
    }
    await sql`insert into public.projects (public_key, slug, name)
      values (${widgetKey}, ${widgetKey}, 'Widget feedback')`
    await sql`insert into public.comments (id, project_id, url, x, y, element, comment, created_by)
      values (${legacyFeedback}, ${widgetKey}, 'https://example.test/', 0, 0, 'body', 'Existing feedback', 'widget')`
  })

  afterAll(async () => {
    const keys = [widgetKey, newKey, importedKey]
    try {
      await sql`delete from public.comments where project_id = any(${keys})`
      await sql`delete from public.projects where public_key = any(${keys})`
      await sql`delete from auth.users where id = any(${[actor, otherUser]})`
    } finally {
      await sql.end()
    }
  })

  it.each([
    'public.claim_project(uuid,text,text)',
    'public.import_cloud_feedback(uuid,text,text,jsonb)',
  ])('restricts effective EXECUTE for %s to the service role', async (signature) => {
    const [privileges] = await sql`
      select has_function_privilege('anon', ${signature}, 'EXECUTE') as anon,
             has_function_privilege('authenticated', ${signature}, 'EXECUTE') as authenticated,
             has_function_privilege('service_role', ${signature}, 'EXECUTE') as service_role
    `
    expect(privileges).toEqual({ anon: false, authenticated: false, service_role: true })
  })

  it('declines a widget claim with or without a name and retains the project data', async () => {
    for (const body of [{ projectKey: widgetKey }, { projectKey: widgetKey, name: 'Proposed name' }]) {
      const response = await call(claimProject, actor, body)
      expect(response.statusCode).toBe(409)
      expect(response.body).toEqual({ error: 'Project key is already in use' })
    }
    expect(await sql`select user_id from public.project_members where project_key = ${widgetKey}`).toEqual([])
    expect(await sql`select name, claimable from public.projects where public_key = ${widgetKey}`)
      .toEqual([{ name: 'Widget feedback', claimable: true }])
    expect(await sql`select id from public.comments where project_id = ${widgetKey}`).toEqual([{ id: legacyFeedback }])
  })

  it('rejects extension import into an existing widget project before granting membership or writing feedback', async () => {
    const response = await call(importFeedback, actor, {
      projectId: widgetKey, name: 'Local import', comments: [feedback()],
    })
    expect(response.statusCode).toBe(409)
    expect(response.body).toMatchObject({ error: expect.stringContaining('Local feedback was retained') })
    expect(await sql`select user_id from public.project_members where project_key = ${widgetKey}`).toEqual([])
    expect(await sql`select id from public.comments where project_id = ${widgetKey}`).toEqual([{ id: legacyFeedback }])
  })

  it('creates an owned project once under concurrent requests for an available key', async () => {
    const [first, second] = await Promise.all([
      call(claimProject, actor, { projectKey: newKey, name: 'New project' }),
      call(claimProject, otherUser, { projectKey: newKey, name: 'New project' }),
    ])
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409])
    const owner = first.statusCode === 200 ? actor : otherUser
    expect(await sql`select user_id, role, is_owner from public.project_members where project_key = ${newKey}`)
      .toEqual([{ user_id: owner, role: 'admin', is_owner: true }])
    expect(await sql`select default_branch from public.project_repo_configs where project_key = ${newKey}`)
      .toEqual([{ default_branch: 'main' }])
  })

  it('lets extension import create a fresh project and lets only its owner import again', async () => {
    const item = feedback()
    const input = { projectId: importedKey, name: 'Imported project', comments: [item] }
    expect((await call(importFeedback, actor, input)).body).toEqual({ projectId: importedKey, imported: 1 })
    expect((await call(importFeedback, actor, input)).body).toEqual({ projectId: importedKey, imported: 0 })
    expect((await call(importFeedback, otherUser, { ...input, comments: [feedback()] })).statusCode).toBe(409)
    expect(await sql`select user_id, is_owner from public.project_members where project_key = ${importedKey}`)
      .toEqual([{ user_id: actor, is_owner: true }])
    expect(await sql`select id from public.comments where project_id = ${importedKey}`).toEqual([{ id: item.id }])
  })
})
