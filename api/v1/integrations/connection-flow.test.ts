// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>
const db = vi.hoisted(() => ({
  installations: [] as Array<Record<string, unknown>>,
  integrations: [] as Array<Record<string, unknown>>,
  flows: [] as Array<Record<string, unknown>>,
  /** Database steps that fail with a timeout, once each. */
  failing: [] as string[],
}))

vi.mock('../../_lib/auth.js', () => ({
  requireUser: vi.fn(async (req: { headers: Record<string, string> }, res: { status: (code: number) => { json: (body: unknown) => void } }) => {
    const userId = req.headers.authorization?.replace('Bearer ', '')
    if (userId) return { userId, email: `${userId}@example.test` }
    res.status(401).json({ error: 'Unauthorized' })
    return null
  }),
  requireProjectCapability: vi.fn(async () => true),
}))
// The two tables whose exact write rules these tests are about, one row per project and provider.
vi.mock('../../_lib/supabase.js', () => {
  const timesOut = (step: string) => db.failing.includes(step) && db.failing.splice(db.failing.indexOf(step), 1).length > 0
  function query(table: string) {
    const rows = () => table === 'project_integrations' ? db.integrations : db.flows
    const filters: Array<(row: Row) => boolean> = []
    let write: 'insert' | 'update' | 'delete' | null = null
    let values: Row = {}
    const run = () => {
      if (timesOut(`${write ?? 'read'} ${table}`)) return { data: null, error: { code: '57014', message: 'statement timeout' } }
      if (write === 'insert') {
        if (table === 'project_integrations' && rows().some((row) => row.project_key === values.project_key && row.provider === values.provider)) return { data: null, error: { code: '23505', message: 'duplicate' } }
        const row = { created_at: new Date().toISOString(), response: null, ...values }
        rows().push(row)
        return { data: [row], error: null }
      }
      const found = rows().filter((row) => filters.every((filter) => filter(row)))
      if (write === 'update') found.forEach((row) => Object.assign(row, values))
      if (write === 'delete') found.forEach((row) => rows().splice(rows().indexOf(row), 1))
      return { data: found, error: null }
    }
    const one = async () => { const { data, error } = run(); return { data: data?.[0] ?? null, error } }
    const builder: Record<string, unknown> = {
      insert: (row: Row) => { write = 'insert'; values = row; return builder },
      update: (row: Row) => { write = 'update'; values = row; return builder },
      delete: () => { write = 'delete'; return builder },
      select: () => builder,
      eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return builder },
      is: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return builder },
      single: one, maybeSingle: one,
      then: (done: (result: unknown) => unknown) => Promise.resolve(run()).then(done),
    }
    return builder
  }
  return { getServiceSupabase: () => ({ from: query, rpc: async () => ({ error: timesOut('connection check') ? { message: 'statement timeout' } : null }) }), getPrivilegedHeaders: () => ({}) }
})
vi.mock('../../_lib/store.js', async (original) => ({
  ...await original<typeof import('../../_lib/store.js')>(),
  getProject: vi.fn(async () => ({ name: 'Web app' })),
  getProjectMember: vi.fn(async () => ({ role: 'admin' })),
  getGithubConnectionVersion: vi.fn(async () => 4),
  listGitHubUserInstallations: vi.fn(async () => db.installations.map((row) => ({ id: 'saved', githubAccountLogin: row.githubAccountLogin }))),
  getGitHubUserInstallation: vi.fn(async (userId: string) => db.installations.find((row) => row.userId === userId) ?? null),
  deleteGitHubUserInstallation: vi.fn(async () => { db.installations = [] }),
  upsertGitHubUserInstallation: vi.fn(async (row: Record<string, unknown>) => { db.installations = [row] }),
}))

import setup from '../github/setup.js'
import completion from '../projects/[projectId]/github/completion.js'
import install from '../projects/[projectId]/github/install.js'
import jira from '../projects/[projectId]/integrations/jira.js'
import linear from '../projects/[projectId]/integrations/linear.js'
import githubCallback from '../widget/github/callback.js'
import jiraCallback from './jira/callback.js'
import linearCallback from './linear/callback.js'
import { verifyGitHubAppInstallationToken } from '../../_lib/github-app.js'
import { deleteGitHubUserInstallation, getProject, getProjectMember, upsertGitHubUserInstallation } from '../../_lib/store.js'
import { encryptToken } from '../../_lib/tokens.js'
import { withTrustedUser } from '../../_lib/trusted-user.js'

type Response = { statusCode: number; body: Record<string, unknown> & string; headers: Record<string, string> }
type Request = { method?: string; query?: Record<string, string>; headers?: Record<string, string>; body?: unknown }

async function call(handler: unknown, input: Request, connectionId?: string) {
  const res = {
    statusCode: 200, body: null as unknown, headers: {} as Record<string, string>,
    status(code: number) { this.statusCode = code; return this },
    json(body: unknown) { this.body = body; return this },
    send(body: unknown) { this.body = body; return this },
    end() { return this },
    setHeader(key: string, value: string) { this.headers[key] = value },
  }
  const req = { method: 'GET', query: {}, headers: {}, ...input }
  const run = () => (handler as (req: unknown, res: unknown) => Promise<unknown>)(req, res)
  if (connectionId) await withTrustedUser(req as never, { userId: 'starter', email: 'starter@example.test', mcpConnectionId: connectionId }, run as never)
  else await run()
  return res as unknown as Response
}
// Loaded on demand so the checks on the callbacks stand on their own.
const complete = async (userId: string, body: unknown, method = 'POST') =>
  call((await import('./complete.js')).default, { method, headers: userId ? { authorization: `Bearer ${userId}` } : {}, body })

const starter = { authorization: 'Bearer starter' }
const stateOf = (url: unknown) => new URL(String(url)).searchParams.get('state')!
const pageOf = (res: Response) => new URL(res.headers.Location)
const attemptOf = (state: unknown) => JSON.parse(Buffer.from(String(state).split('.')[0], 'base64url').toString()).nonce
const grantOf = (res: Response) => ({
  provider: pageOf(res).searchParams.get('provider'),
  code: pageOf(res).searchParams.get('connectCode'),
  state: pageOf(res).searchParams.get('connectState'),
})

/** Runs a first-time install up to the provider callback, as the finisher's browser would. */
async function finishInstallOnGitHub(origin = 'https://app.crrt.test', connectionId?: string) {
  const started = await call(install, { query: { projectId: 'web' }, headers: { ...starter, origin } }, connectionId)
  const redirected = await call(setup, { query: { installation_id: '777', state: stateOf(started.body.installUrl) } })
  return call(githubCallback, { query: { code: 'one-time-code', state: stateOf(redirected.headers.Location) } })
}
async function finishTracker(name: 'linear' | 'jira', origin = 'https://app.crrt.test', connectionId?: string) {
  const started = await call(name === 'linear' ? linear : jira, { query: { projectId: 'web', action: 'authorize' }, headers: { ...starter, origin } }, connectionId)
  return call(name === 'linear' ? linearCallback : jiraCallback, { query: { code: 'one-time-code', state: stateOf(started.body.authorizeUrl) } })
}

const disconnect = (name: 'linear' | 'jira') => call(name === 'linear' ? linear : jira, { method: 'DELETE', query: { projectId: 'web' }, headers: starter })
const connected = () => db.integrations.filter((row) => row.access_token_ciphertext)
/** What the agent sees for the only flow it started. */
const askAsAgent = () => call(completion, { query: { projectId: 'web', flowId: String(db.flows[0].request_key) }, headers: starter }, 'connection')
const agentResult = async () => (await askAsAgent()).body
const nothing = () => {
  expect(db.installations).toEqual([])
  expect(db.integrations).toEqual([])
  expect(db.flows.every((flow) => flow.response === null)).toBe(true)
}
const attempts: Array<[string, () => Promise<Response>]> = [
  ['GitHub', () => finishInstallOnGitHub()],
  ['GitHub from an agent', () => finishInstallOnGitHub(undefined, 'connection')],
  ['Linear', () => finishTracker('linear')],
  ['Linear from an agent', () => finishTracker('linear', undefined, 'connection')],
  ['Jira', () => finishTracker('jira')],
  ['Jira from an agent', () => finishTracker('jira', undefined, 'connection')],
]

const provider = vi.fn()
beforeEach(() => {
  db.installations = []; db.integrations = []; db.flows = []; db.failing = []
  vi.clearAllMocks()
  vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' } as never)
  for (const [key, value] of Object.entries({
    APP_URL: 'https://app.crrt.test', MCP_DASHBOARD_URL: undefined, WIDGET_AUTH_SECRET: 'test-state-secret', SHARE_TOKEN_SECRET: 'test-token-secret',
    GITHUB_APP_SLUG: 'crrt', GITHUB_APP_ID: '1', GITHUB_APP_CLIENT_ID: 'client', GITHUB_APP_CLIENT_SECRET: 'secret',
    LINEAR_CLIENT_ID: 'client', LINEAR_CLIENT_SECRET: 'secret', JIRA_CLIENT_ID: 'client', JIRA_CLIENT_SECRET: 'secret',
  })) vi.stubEnv(key, value)
  provider.mockReset().mockImplementation((url: string, init?: { body?: unknown }) => {
    if (url.includes('login/oauth/access_token')) return { access_token: 'github-token' }
    if (url.includes('/user/installations/777/repositories')) return { repositories: [{ owner: { login: 'acme' }, name: 'site', full_name: 'acme/site', private: true }] }
    if (url.includes('/user/installations')) return { installations: [{ id: 777, account: { id: 9, login: 'acme', type: 'Organization' } }] }
    if (url === 'https://api.linear.app/oauth/token') return { access_token: 'linear-token', refresh_token: 'linear-refresh', expires_in: 3600, scope: 'read,write' }
    if (url === 'https://api.linear.app/graphql') return { data: { viewer: { organization: { id: 'w', name: 'Acme Linear' } }, teams: { nodes: [{ id: 't', key: 'WEB', name: 'Web' }] } } }
    if (url === 'https://auth.atlassian.com/oauth/token') return { access_token: 'jira-token', refresh_token: 'jira-refresh', expires_in: 3600 }
    if (url.includes('accessible-resources')) return [{ id: 'cloud', name: 'Acme Jira', url: 'https://acme.atlassian.net', scopes: ['read:jira-work', 'write:jira-work'] }]
    if (url.includes('/project/search')) return { values: [{ id: '100', key: 'WEB', name: 'Web' }], isLast: true }
    throw new Error(`unexpected request ${url} ${String(init?.body)}`)
  })
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: { body?: unknown }) => new Response(JSON.stringify(provider(String(url), init)), { status: 200 })))
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('provider callbacks', () => {
  it.each([
    ['GitHub', () => finishInstallOnGitHub('https://untrusted.test')],
    ['GitHub from an agent', () => finishInstallOnGitHub('https://untrusted.test', 'connection')],
    ['Linear', () => finishTracker('linear', 'https://untrusted.test')],
    ['Jira', () => finishTracker('jira', 'https://untrusted.test')],
  ])('%s saves nothing, issues nothing and returns only to the configured dashboard', async (_name, finish) => {
    const res = await finish()
    nothing()
    expect(String(res.body)).not.toMatch(/installationToken|acme|untrusted/)
    expect(res.statusCode).toBe(302)
    expect(pageOf(res).origin + pageOf(res).pathname).toBe('https://app.crrt.test/dashboard/connect')
    expect(res.headers).toMatchObject({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    expect(provider).not.toHaveBeenCalled()
  })

  it.each([
    ['a separate local dashboard', { MCP_DASHBOARD_URL: 'http://127.0.0.1:5173/dashboard/mcp-auth' }, 'http://127.0.0.1:5173/dashboard/connect'],
    ['a preview deploy', { APP_URL: undefined, MCP_ORIGIN: undefined, VERCEL_ENV: 'preview', VERCEL_URL: 'crrt-preview.vercel.test' }, 'https://crrt-preview.vercel.test/dashboard/connect'],
  ])('returns to %s', async (_name, env, expected) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
    const page = pageOf(await finishInstallOnGitHub())
    expect(page.origin + page.pathname).toBe(expected)
  })

  it('keeps the dashboard that started the connection when another deployment receives the callback', async () => {
    vi.stubEnv('APP_URL', 'https://crrt-preview.vercel.test')
    const started = await call(linear, { query: { projectId: 'web', action: 'authorize' }, headers: starter })
    vi.stubEnv('APP_URL', 'https://app.crrt.test')
    const res = await call(linearCallback, { query: { code: 'c', state: stateOf(started.body.authorizeUrl) } })
    expect(pageOf(res).origin).toBe('https://crrt-preview.vercel.test')
  })
})

describe.each([
  ['linear', linearCallback, () => finishTracker('linear')],
  ['jira', jiraCallback, () => finishTracker('jira')],
] as const)('%s callback', (name, callback, finish) => {
  it('hands over the result, or asks to start again when the link cannot be read', async () => {
    expect(grantOf(await finish())).toMatchObject({ provider: name, code: 'one-time-code', state: expect.any(String) })
    for (const query of [{ code: 'c', state: 'old' }, {}]) {
      const page = pageOf(await call(callback, { query: query as never }))
      expect(page.origin + page.pathname).toBe('https://app.crrt.test/dashboard/connect')
      expect(page.searchParams.get('provider')).toBe(name)
    }
    expect((await call(callback, { method: 'POST' })).statusCode).toBe(405)
  })
})

describe.each(attempts)('%s finished by another person', (_name, finish) => {
  it('saves and reveals nothing', async () => {
    const grant = grantOf(await finish())
    for (const extra of [{}, { confirmed: true }]) {
      const res = await complete('someone-else', { ...grant, ...extra })
      expect(res.statusCode).toBe(403)
      expect(res.body).toEqual({ error: expect.stringContaining('A different CRRT account started this connection') })
    }
    expect((await complete('', { ...grant, confirmed: true })).statusCode).toBe(401)
    expect(provider).not.toHaveBeenCalled()

    // A confirmation prepared for the starter is no use to anyone else either.
    const { confirmation } = (await complete('starter', grant)).body
    expect((await complete('someone-else', { confirmation, confirmed: true })).statusCode).toBe(403)
    nothing()
  })
})

describe('the person who started it', () => {
  it('connects GitHub for the first time from the dashboard popup, then reuses the saved account', async () => {
    let res = await complete('starter', { ...grantOf(await finishInstallOnGitHub()), confirmed: true })
    expect(res.statusCode).toBe(200)
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(res.body).toMatchObject({ githubAccountLogin: 'acme', repositories: [{ fullName: 'acme/site' }] })
    expect(verifyGitHubAppInstallationToken(String(res.body.installationToken))).toMatchObject({ projectKey: 'web', userId: 'starter', installationId: '777', expectedConnectionVersion: 4 })
    expect(db.installations).toEqual([{ userId: 'starter', installationId: '777', githubAccountId: '9', githubAccountLogin: 'acme', githubAccountType: 'Organization' }])

    const options = await call(install, { query: { projectId: 'web' }, headers: starter })
    const [{ authorizeUrl }] = options.body.installations as unknown as Array<{ authorizeUrl: string }>
    const reused = await call(githubCallback, { query: { code: 'next-code', state: stateOf(authorizeUrl) } })
    res = await complete('starter', { ...grantOf(reused), confirmed: true })
    expect(res.body).toMatchObject({ installationToken: expect.any(String), githubAccountLogin: 'acme' })
  })

  it('sees what an agent is connecting before the agent gets any result', async () => {
    const review = await complete('starter', { ...grantOf(await finishInstallOnGitHub(undefined, 'connection')), confirmed: true, confirmation: true })
    expect(review.body).toEqual({ account: '@acme', repositoryCount: 1, projectKey: 'web', projectName: 'Web app', confirmation: expect.any(String) })
    expect(JSON.stringify(review.body)).not.toContain('acme/site')
    nothing()

    const res = await complete('starter', { confirmation: review.body.confirmation, confirmed: true })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({})
    expect(await agentResult()).toMatchObject({ state: 'verified', installationToken: expect.any(String), repositories: [{ fullName: 'acme/site' }] })
    expect(db.installations).toHaveLength(1)
  })

  it.each(attempts.filter(([name]) => name.includes('agent')))('always reviews %s, even when the client says it was confirmed', async (_name, finish) => {
    const review = await complete('starter', { ...grantOf(await finish()), confirmed: true })
    expect(review.body).toMatchObject({ projectName: 'Web app', confirmation: expect.any(String) })
    nothing()
    expect((await complete('starter', { confirmation: review.body.confirmation })).statusCode).toBe(200)
    expect(db.installations.length + connected().length).toBe(1)
  })

  it('keeps one attempt id from the settings page to the result', async () => {
    const started = await call(install, { query: { projectId: 'web' }, headers: starter })
    const redirected = await call(setup, { query: { installation_id: '777', state: stateOf(started.body.installUrl) } })
    const attempt = attemptOf(stateOf(started.body.installUrl))
    expect(attempt).toEqual(expect.any(String))
    expect(attemptOf(stateOf(redirected.headers.Location))).toBe(attempt)
  })

  it('can retry when the GitHub account could not be saved, and the agent agrees at every step', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { confirmation } = (await complete('starter', grantOf(await finishInstallOnGitHub(undefined, 'connection')))).body
    vi.mocked(upsertGitHubUserInstallation).mockRejectedValueOnce(new Error('db down'))
    expect((await complete('starter', { confirmation })).statusCode).toBe(502)
    expect(await agentResult()).toMatchObject({ state: 'pending' })
    expect((await complete('starter', { confirmation })).statusCode).toBe(200)
    expect(await agentResult()).toMatchObject({ state: 'verified' })

    // Finished once: a repeat changes nothing and says so.
    vi.mocked(upsertGitHubUserInstallation).mockClear()
    const again = await complete('starter', { confirmation })
    expect(again.statusCode).toBe(409)
    expect(again.body.error).toContain('already finished')
    expect(upsertGitHubUserInstallation).not.toHaveBeenCalled()
  })

  it.each(['connection check', 'read mcp_dashboard_operations', 'update mcp_dashboard_operations'])('can retry an agent connection after a database error in the %s', async (step) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { confirmation } = (await complete('starter', grantOf(await finishInstallOnGitHub(undefined, 'connection')))).body
    db.failing = [step]
    const failed = await complete('starter', { confirmation })
    expect(failed).toMatchObject({ statusCode: 502, body: { error: 'The connection could not be finished. Try again.' } })
    expect(await agentResult()).toMatchObject({ state: 'pending' })
    expect((await complete('starter', { confirmation })).statusCode).toBe(200)
    expect(await agentResult()).toMatchObject({ state: 'verified' })
  })

  it('tells the agent to ask again after a database error, and to start again once the request is over', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await finishInstallOnGitHub(undefined, 'connection')
    for (const step of ['connection check', 'read mcp_dashboard_operations']) {
      db.failing = [step]
      expect(await askAsAgent()).toMatchObject({ statusCode: 502, body: { error: expect.stringContaining('Try again with the same flowId') } })
      expect((await askAsAgent()).statusCode).toBe(200)
    }
    db.flows[0].created_at = new Date(0).toISOString()
    expect(await askAsAgent()).toMatchObject({ statusCode: 409, body: { error: expect.stringContaining('Request a new installation flow') } })
  })

  it.each([
    ['linear' as const, 'Acme Linear', { workspace_id: 'w', container_id: 't', container_name: 'WEB · Web', granted_scopes: 'read,write' }],
    ['jira' as const, 'Acme Jira', { workspace_id: 'cloud', container_id: '100', container_name: 'WEB · Web' }],
  ])('connects %s after reviewing the account and project', async (name, account, saved) => {
    vi.mocked(getProject).mockResolvedValueOnce(null)
    const review = await complete('starter', grantOf(await finishTracker(name)))
    expect(review.body).toEqual({ account, projectKey: 'web', projectName: 'web', confirmation: expect.any(String) })
    expect((await complete('starter', { confirmation: review.body.confirmation })).statusCode).toBe(200)
    expect(db.integrations).toEqual([expect.objectContaining({ ...saved, project_key: 'web', provider: name, created_by: 'starter' })])
    expect(JSON.stringify(db.integrations)).not.toMatch(/(linear|jira)-(token|refresh)/)
  })

  it('accepts trackers without refresh tokens', async () => {
    const answer = provider.getMockImplementation()!
    provider.mockImplementation((url: string) => {
      if (url.endsWith('/oauth/token')) return { access_token: 'access' }
      return answer(url)
    })
    for (const name of ['linear', 'jira'] as const) await complete('starter', { ...grantOf(await finishTracker(name)), confirmed: true })
    expect(connected()).toEqual([
      expect.objectContaining({ refresh_token_ciphertext: null, container_id: 't' }),
      expect.objectContaining({ refresh_token_ciphertext: null, container_id: '100' }),
    ])
  })
})

describe.each(['linear', 'jira'] as const)('a %s confirmation', (name) => {
  const review = async () => (await complete('starter', grantOf(await finishTracker(name)))).body.confirmation
  const confirm = (confirmation: unknown) => complete('starter', { confirmation })

  it('saves once, answers a repeat calmly, and never undoes a later disconnect', async () => {
    const confirmation = await review()
    expect((await confirm(confirmation)).statusCode).toBe(200)
    const saved = structuredClone(db.integrations)
    // The first answer may have been lost, so a repeat reports success without writing again.
    expect((await confirm(confirmation)).statusCode).toBe(200)
    expect(db.integrations).toEqual(saved)

    expect((await disconnect(name)).statusCode).toBe(204)
    expect(connected()).toEqual([])
    expect(JSON.stringify(db.integrations)).not.toMatch(/Acme|WEB/)
    const late = await confirm(confirmation)
    expect(late.statusCode).toBe(409)
    expect(late.body.error).toContain('nothing was saved')
    expect(connected()).toEqual([])

    // Connecting again on purpose still works.
    expect((await confirm(await review())).statusCode).toBe(200)
    expect(connected()).toHaveLength(1)
  })

  it('stays unusable after a disconnect that failed and was tried again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const confirmation = await review()
    await confirm(confirmation)
    db.failing = ['update project_integrations']
    expect((await disconnect(name)).statusCode).toBe(502)
    expect(connected()).toHaveLength(1)
    expect((await disconnect(name)).statusCode).toBe(204)
    expect((await confirm(confirmation)).statusCode).toBe(409)
    expect(connected()).toEqual([])
  })

  it('never replaces a newer connection, first time or reconnecting', async () => {
    for (let round = 0; round < 2; round++) {
      const older = await review(), newer = await review()
      expect((await confirm(newer)).statusCode).toBe(200)
      const saved = structuredClone(db.integrations)
      expect((await confirm(older)).statusCode).toBe(409)
      expect(db.integrations).toEqual(saved)
    }
  })

  it('still works after the saved login was refreshed in between', async () => {
    await confirm(await review())
    const reconnect = await review()
    db.integrations[0].access_token_ciphertext = 'refreshed'
    db.integrations[0].updated_at = 'later'
    expect((await confirm(reconnect)).statusCode).toBe(200)
    expect(db.integrations[0].access_token_ciphertext).not.toBe('refreshed')
  })
})

describe.each(['linear', 'jira'] as const)('a %s destination change', (name) => {
  /** Chooses a destination, but lets something else finish while the provider answers. */
  const chooseDuring = async (meanwhile: () => Promise<unknown>) => {
    let asked = () => {}, answer = () => {}
    const waiting = new Promise<void>((resolve) => { asked = resolve }), answered = new Promise<void>((resolve) => { answer = resolve })
    const request = globalThis.fetch
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => { asked(); await answered; return request(...args) })
    const change = call(name === 'linear' ? linear : jira, { method: 'PATCH', query: { projectId: 'web' }, headers: starter, body: { containerId: name === 'linear' ? 't' : 'cloud:100' } })
    await waiting
    vi.stubGlobal('fetch', request)
    await meanwhile()
    const saved = structuredClone(db.integrations)
    answer()
    const res = await change
    expect(db.integrations).toEqual(saved)
    return res
  }
  const connect = async () => complete('starter', { ...grantOf(await finishTracker(name)), confirmed: true })

  it('writes nothing to a connection that was disconnected meanwhile', async () => {
    await connect()
    const res = await chooseDuring(() => disconnect(name))
    expect(res).toMatchObject({ statusCode: 200, body: { connected: false, provider: name, destinations: [] } })
  })

  it('writes nothing to a connection that was replaced meanwhile', async () => {
    await connect()
    const res = await chooseDuring(async () => { await disconnect(name); await connect() })
    expect(res).toMatchObject({ statusCode: 409, body: { error: expect.stringContaining('The connection changed.') } })
    expect(connected()).toHaveLength(1)
  })
})

describe('refusals', () => {
  it('saves no account when the starter loses the admin role while the agent request is read', async () => {
    const { confirmation } = (await complete('starter', grantOf(await finishInstallOnGitHub(undefined, 'connection')))).body
    vi.mocked(getProjectMember).mockClear().mockResolvedValueOnce({ role: 'admin' } as never).mockResolvedValueOnce({ role: 'admin' } as never).mockResolvedValue({ role: 'member' } as never)
    const res = await complete('starter', { confirmation })
    expect(res.statusCode).toBe(403)
    expect(res.body.error).toContain('project admin')
    nothing()
  })

  it.each(attempts)('saves nothing for %s when the starter loses the admin role while the provider answers', async (_name, finish) => {
    const grant = grantOf(await finish())
    const answer = provider.getMockImplementation()!
    provider.mockImplementation((...args: unknown[]) => {
      vi.mocked(getProjectMember).mockResolvedValue({ role: 'member' } as never)
      return answer(...args)
    })
    const res = await complete('starter', { ...grant, confirmed: true })
    expect(provider).toHaveBeenCalled()
    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({ error: expect.stringContaining('project admin') })
    nothing()
  })

  it('explains accounts that have nothing to connect', async () => {
    const answer = provider.getMockImplementation()!
    provider.mockImplementation((url: string, init: unknown) => {
      if (url.includes('/repositories')) return { repositories: [] }
      if (url.endsWith('/graphql')) return { data: { viewer: { organization: { id: 'w', name: 'Acme' } }, teams: { nodes: [] } } }
      if (url.includes('/project/search')) return { values: [], isLast: true }
      return answer(url, init)
    })
    for (const [name, message] of [['linear', 'has no teams'], ['jira', 'has no projects']] as const) {
      const res = await complete('starter', grantOf(await finishTracker(name)))
      expect(res.statusCode).toBe(409)
      expect(res.body.error).toMatch(new RegExp(`${message}.*start again`))
    }
    nothing()

    const { confirmation, repositoryCount } = (await complete('starter', grantOf(await finishInstallOnGitHub(undefined, 'connection')))).body
    expect(repositoryCount).toBe(0)
    for (const body of [{ confirmation }, { ...grantOf(await finishInstallOnGitHub()), confirmed: true }]) {
      const res = await complete('starter', body)
      expect(res.statusCode).toBe(409)
      expect(res.body.error).toContain('give the CRRT app access to a repository, then start again')
      expect(res.body).not.toHaveProperty('installationToken')
    }
    // Final for the agent too, instead of waiting until the request expires.
    expect(await agentResult()).toMatchObject({ state: 'verified', repositories: [] })
    // Remembered, so starting again offers this account.
    expect(db.installations).toHaveLength(1)
  })

  it('asks people to start again from links that expired, were cancelled or are unknown', async () => {
    const github = grantOf(await finishInstallOnGitHub())
    const review = await complete('starter', github)
    const cancelled = await call(linearCallback, { query: { error: 'access_denied' } })
    expect(grantOf(cancelled)).toEqual({ provider: 'linear', code: null, state: null })
    const invalid: unknown[] = [
      undefined, {}, { ...github, code: undefined }, { ...github, state: undefined }, { ...github, provider: 'other' },
      ...['github', 'linear', 'jira'].map((provider) => ({ provider, code: 'c', state: 'unsigned' })),
      { confirmation: 'unreadable' }, { confirmation: encryptToken('not json') },
    ]
    vi.useFakeTimers({ now: Date.now() + 601_000 })
    invalid.push(github, { confirmation: review.body.confirmation })
    for (const body of invalid) {
      const res = await complete('starter', body)
      expect(res.statusCode).toBe(400)
      expect(res.body.error).toContain('Start again')
    }
    vi.useRealTimers()
    expect(db.installations).toEqual([])
  })

  it.each([null, { role: 'member' }])('refuses people who are no longer project admins before contacting the provider (%j)', async (membership) => {
    const grant = grantOf(await finishInstallOnGitHub())
    vi.mocked(getProjectMember).mockResolvedValueOnce(membership as never)
    const res = await complete('starter', { ...grant, confirmed: true })
    expect(res.statusCode).toBe(403)
    expect(res.body.error).toContain('project admin')
    expect(provider).not.toHaveBeenCalled()
  })

  it('forgets a saved GitHub account that can no longer use its installation', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const saved = { userId: 'starter', installationId: '778', githubAccountLogin: 'acme' }
    const reuse = async () => {
      const options = await call(install, { query: { projectId: 'web' }, headers: starter })
      const [{ authorizeUrl }] = options.body.installations as unknown as Array<{ authorizeUrl: string }>
      return grantOf(await call(githubCallback, { query: { code: 'c', state: stateOf(authorizeUrl) } }))
    }
    db.installations = [saved]
    const grant = await reuse()
    let res = await complete('starter', { ...grant, confirmed: true })
    expect(res.statusCode).toBe(403)
    expect(res.body.error).toContain('choose another account')
    expect(deleteGitHubUserInstallation).toHaveBeenCalledWith('starter', 'saved')
    expect(db.installations).toEqual([])

    // The saved account is gone, and a failed cleanup does not hide the reason.
    vi.mocked(deleteGitHubUserInstallation).mockRejectedValueOnce(new Error('db down'))
    res = await complete('starter', { ...grant, confirmed: true })
    expect(res.statusCode).toBe(403)
    expect(log).toHaveBeenCalledWith('GitHub installation cleanup failed')
  })

  it('refuses a first-time install that the GitHub account cannot use', async () => {
    const grant = grantOf(await finishInstallOnGitHub())
    provider.mockImplementation((url: string) => url.includes('/user/installations') ? { installations: [] } : { access_token: 'github-token' })
    const res = await complete('starter', { ...grant, confirmed: true })
    expect(res.statusCode).toBe(403)
    expect(res.body.error).toContain('choose another account')
    expect(deleteGitHubUserInstallation).not.toHaveBeenCalled()
    expect(db.installations).toEqual([])
  })

  it('hides provider and storage failure details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    provider.mockImplementation(() => { throw new Error('private detail') })
    let res = await complete('starter', { ...grantOf(await finishTracker('jira')), confirmed: true })
    expect(res).toMatchObject({ statusCode: 502, body: { error: expect.stringContaining('could not be finished') } })
    const linearGrant = grantOf(await finishTracker('linear'))
    vi.mocked(getProjectMember).mockRejectedValueOnce('private detail')
    res = await complete('starter', { ...linearGrant, confirmed: true })
    expect(res.statusCode).toBe(502)
    expect(JSON.stringify(res.body) + JSON.stringify(log.mock.calls)).not.toContain('private detail')
  })

  it('only accepts POST', async () => {
    expect((await complete('starter', {}, 'OPTIONS')).statusCode).toBe(204)
    expect((await complete('starter', {}, 'GET')).statusCode).toBe(405)
  })
})
