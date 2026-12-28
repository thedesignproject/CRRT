// @vitest-environment node
import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  installations: [] as Array<Record<string, unknown>>,
  integrations: [] as Array<Record<string, unknown>>,
  flow: null as unknown,
}))

vi.mock('../../_lib/auth.js', () => ({
  requireUser: vi.fn(async (req: { headers: Record<string, string> }, res: { status: (code: number) => { json: (body: unknown) => void } }) => {
    const userId = req.headers.authorization?.replace('Bearer ', '')
    if (userId) return { userId, email: `${userId}@example.test` }
    res.status(401).json({ error: 'Unauthorized' })
    return null
  }),
}))
vi.mock('../../_lib/store.js', () => ({
  getProject: vi.fn(async () => ({ name: 'Web app' })),
  getProjectMember: vi.fn(async () => ({ role: 'admin' })),
  getGithubConnectionVersion: vi.fn(async () => 4),
  listGitHubUserInstallations: vi.fn(async () => db.installations.map((row) => ({ id: 'saved', githubAccountLogin: row.githubAccountLogin }))),
  getGitHubUserInstallation: vi.fn(async (userId: string) => db.installations.find((row) => row.userId === userId) ?? null),
  deleteGitHubUserInstallation: vi.fn(async () => { db.installations = [] }),
  upsertGitHubUserInstallation: vi.fn(async (row: Record<string, unknown>) => { db.installations = [row] }),
  upsertProjectIntegration: vi.fn(async (row: Record<string, unknown>) => { db.integrations.push(row) }),
}))
vi.mock('../../_lib/mcp-github-flow.js', () => ({
  startMcpGithubFlow: vi.fn(async () => ({ flowId: 'flow', expiresAt: 'later' })),
  completeMcpGithubFlow: vi.fn(async (...args: unknown[]) => { db.flow = args }),
}))

import setup from '../github/setup.js'
import install from '../projects/[projectId]/github/install.js'
import jira from '../projects/[projectId]/integrations/jira.js'
import linear from '../projects/[projectId]/integrations/linear.js'
import githubCallback from '../widget/github/callback.js'
import jiraCallback from './jira/callback.js'
import linearCallback from './linear/callback.js'
import { verifyGitHubAppInstallationToken } from '../../_lib/github-app.js'
import { completeMcpGithubFlow } from '../../_lib/mcp-github-flow.js'
import { deleteGitHubUserInstallation, getProject, getProjectMember, upsertProjectIntegration } from '../../_lib/store.js'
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
async function finishTracker(name: 'linear' | 'jira', origin = 'https://app.crrt.test') {
  const started = await call(name === 'linear' ? linear : jira, { query: { projectId: 'web', action: 'authorize' }, headers: { ...starter, origin } })
  return call(name === 'linear' ? linearCallback : jiraCallback, { query: { code: 'one-time-code', state: stateOf(started.body.authorizeUrl) } })
}

const provider = vi.fn()
beforeEach(() => {
  db.installations = []; db.integrations = []; db.flow = null
  vi.clearAllMocks()
  vi.mocked(getProjectMember).mockResolvedValue({ role: 'admin' } as never)
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } })
  for (const [key, value] of Object.entries({
    APP_URL: 'https://app.crrt.test', MCP_DASHBOARD_URL: undefined, WIDGET_AUTH_SECRET: 'test-state-secret', SHARE_TOKEN_SECRET: 'test-token-secret',
    GITHUB_APP_SLUG: 'crrt', GITHUB_APP_ID: '1', GITHUB_APP_CLIENT_ID: 'client', GITHUB_APP_CLIENT_SECRET: 'secret', GITHUB_APP_PRIVATE_KEY: privateKey,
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
    expect(db).toEqual({ installations: [], integrations: [], flow: null })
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
  ['GitHub', () => finishInstallOnGitHub()],
  ['GitHub from an agent', () => finishInstallOnGitHub(undefined, 'connection')],
  ['Linear', () => finishTracker('linear')],
  ['Jira', () => finishTracker('jira')],
])('%s finished by another person', (_name, finish) => {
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
    expect(db).toEqual({ installations: [], integrations: [], flow: null })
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
    // Even a client that says it already confirmed gets the review.
    const review = await complete('starter', { ...grantOf(await finishInstallOnGitHub(undefined, 'connection')), confirmed: true, confirmation: true })
    expect(review.body).toEqual({ account: '@acme', repositoryCount: 1, projectName: 'Web app', confirmation: expect.any(String) })
    expect(JSON.stringify(review.body)).not.toContain('acme/site')
    expect(db).toEqual({ installations: [], integrations: [], flow: null })

    const res = await complete('starter', { confirmation: review.body.confirmation, confirmed: true })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({})
    expect(db.flow).toEqual([{ connectionId: 'connection', requestKey: 'flow' }, 'starter', 'web', {
      installationToken: expect.any(String), repositories: [expect.objectContaining({ fullName: 'acme/site' })],
    }])
    expect(db.installations).toHaveLength(1)
  })

  it.each([
    ['linear' as const, 'Acme Linear', { workspaceId: 'w', containerId: 't', containerName: 'WEB · Web', grantedScopes: 'read,write' }],
    ['jira' as const, 'Acme Jira', { workspaceId: 'cloud', containerId: '100', containerName: 'WEB · Web' }],
  ])('connects %s after reviewing the account and project', async (name, account, saved) => {
    vi.mocked(getProject).mockResolvedValueOnce(null)
    const review = await complete('starter', grantOf(await finishTracker(name)))
    expect(review.body).toEqual({ account, projectName: 'web', confirmation: expect.any(String) })
    expect((await complete('starter', { confirmation: review.body.confirmation })).statusCode).toBe(200)
    expect(db.integrations).toEqual([expect.objectContaining({ ...saved, projectKey: 'web', provider: name, createdBy: 'starter' })])
    expect(JSON.stringify(db.integrations)).not.toMatch(/(linear|jira)-(token|refresh)/)
  })

  it('accepts trackers without refresh tokens or Linear teams', async () => {
    const answer = provider.getMockImplementation()!
    provider.mockImplementation((url: string) => {
      if (url.endsWith('/oauth/token')) return { access_token: 'access' }
      if (url.endsWith('/graphql')) return { data: { viewer: { organization: { id: 'w', name: 'Acme' } }, teams: { nodes: [] } } }
      return answer(url)
    })
    for (const name of ['linear', 'jira'] as const) await complete('starter', { ...grantOf(await finishTracker(name)), confirmed: true })
    expect(db.integrations).toEqual([
      expect.objectContaining({ refreshTokenCiphertext: null, containerId: null, containerName: null }),
      expect.objectContaining({ refreshTokenCiphertext: null, containerId: '100' }),
    ])
  })
})

describe('refusals', () => {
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

  it('refuses people who are no longer project admins before contacting the provider', async () => {
    const grant = grantOf(await finishInstallOnGitHub())
    vi.mocked(getProjectMember).mockResolvedValueOnce(null)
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

  it('explains finished agent requests and hides provider failure details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(completeMcpGithubFlow).mockRejectedValueOnce(new Error('github_flow_unavailable'))
    const { confirmation } = (await complete('starter', grantOf(await finishInstallOnGitHub(undefined, 'connection')))).body
    let res = await complete('starter', { confirmation })
    expect(res.statusCode).toBe(409)
    expect(res.body.error).toContain('ask it for a new link')
    expect(db.installations).toEqual([])

    const answer = provider.getMockImplementation()!
    provider.mockImplementation((url: string) => url.includes('/project/search') ? { values: [], isLast: true } : answer(url))
    res = await complete('starter', { ...grantOf(await finishTracker('jira')), confirmed: true })
    expect(res).toMatchObject({ statusCode: 502, body: { error: expect.stringContaining('could not be finished') } })

    vi.mocked(upsertProjectIntegration).mockRejectedValueOnce('private detail')
    res = await complete('starter', { ...grantOf(await finishTracker('linear')), confirmed: true })
    expect(res.statusCode).toBe(502)
    expect(JSON.stringify(res.body) + JSON.stringify(log.mock.calls)).not.toContain('private detail')
  })

  it('only accepts POST', async () => {
    expect((await complete('starter', {}, 'OPTIONS')).statusCode).toBe(204)
    expect((await complete('starter', {}, 'GET')).statusCode).toBe(405)
  })
})
