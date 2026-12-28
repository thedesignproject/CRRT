import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../_lib/github-app.js', () => ({
  assertGitHubUserInstallationAccess: vi.fn(),
  createGitHubAppInstallationToken: vi.fn(() => 'installation-token'),
  listUserInstallationRepositories: vi.fn(() => [{ fullName: 'acme/widgets' }]),
  verifyGitHubAppReuseAuthState: vi.fn(() => null),
  verifyGitHubAppSetupAuthState: vi.fn(() => null),
}))
vi.mock('../../../_lib/store.js', () => ({
  deleteGitHubUserInstallation: vi.fn(),
  getGithubConnectionVersion: vi.fn(() => 0),
  getGitHubUserInstallation: vi.fn(),
  getProject: vi.fn(),
  getProjectMember: vi.fn(() => ({ role: 'admin' })),
  getRepoConfig: vi.fn(),
  upsertGitHubUserInstallation: vi.fn(),
}))
vi.mock('../../../_lib/widget-github-auth.js', () => ({
  assertGitHubRepoAccess: vi.fn(),
  createWidgetAuthToken: vi.fn(() => 'widget-token'),
  exchangeGitHubCode: vi.fn(() => 'gh-token'),
  getGitHubUser: vi.fn(() => ({ id: '42', login: 'octo' })),
  verifyWidgetGithubState: vi.fn(() => ({ projectKey: 'p', origin: 'https://app.example' })),
  widgetCallbackHtml: vi.fn((origin, message) => `html:${origin}:${JSON.stringify(message)}`),
}))

vi.mock('../../../_lib/mcp-github-flow.js', () => ({ completeMcpGithubFlow: vi.fn() }))
import { completeMcpGithubFlow } from '../../../_lib/mcp-github-flow.js'
import handler from './callback.js'
import {
  assertGitHubUserInstallationAccess,
  createGitHubAppInstallationToken,
  listUserInstallationRepositories,
  verifyGitHubAppReuseAuthState,
  verifyGitHubAppSetupAuthState,
} from '../../../_lib/github-app.js'
import {
  deleteGitHubUserInstallation,
  getGithubConnectionVersion,
  getGitHubUserInstallation,
  getProject,
  getProjectMember,
  getRepoConfig,
  upsertGitHubUserInstallation,
} from '../../../_lib/store.js'
import {
  assertGitHubRepoAccess,
  createWidgetAuthToken,
  exchangeGitHubCode,
  getGitHubUser,
  verifyWidgetGithubState,
  widgetCallbackHtml,
} from '../../../_lib/widget-github-auth.js'

function mockRes() {
  return {
    statusCode: 200,
    body: null as unknown,
    headers: {} as Record<string, string>,
    status(code: number) { this.statusCode = code; return this },
    json(data: unknown) { this.body = data; return this },
    send(data: unknown) { this.body = data; return this },
    end() { return this },
    setHeader(key: string, value: string) { this.headers[key] = value },
  }
}
const call = (req: unknown, res: unknown) =>
  (handler as unknown as (req: unknown, res: unknown) => Promise<unknown>)(req, res)

beforeEach(() => {
  vi.mocked(completeMcpGithubFlow).mockReset().mockResolvedValue(undefined)
  vi.mocked(assertGitHubUserInstallationAccess).mockReset().mockResolvedValue({
    id: '7', login: 'acme', type: 'Organization',
  })
  vi.mocked(createGitHubAppInstallationToken).mockClear()
  vi.mocked(listUserInstallationRepositories).mockReset().mockResolvedValue([{ fullName: 'acme/widgets' }] as never)
  vi.mocked(verifyGitHubAppReuseAuthState).mockReset().mockReturnValue(null)
  vi.mocked(verifyGitHubAppSetupAuthState).mockReset().mockReturnValue(null)
  vi.mocked(deleteGitHubUserInstallation).mockReset()
  vi.mocked(getGithubConnectionVersion).mockReset().mockResolvedValue(0)
  vi.mocked(getGitHubUserInstallation).mockReset()
  vi.mocked(getProject).mockReset().mockResolvedValue({ allowedOrigins: ['app.example'] } as never)
  vi.mocked(getProjectMember).mockReset().mockResolvedValue({ role: 'admin' } as never)
  vi.mocked(getRepoConfig).mockReset()
  vi.mocked(upsertGitHubUserInstallation).mockReset().mockResolvedValue({ id: 'opaque-ref' } as never)
  vi.mocked(assertGitHubRepoAccess).mockReset()
  vi.mocked(createWidgetAuthToken).mockClear()
  vi.mocked(widgetCallbackHtml).mockClear()
  vi.mocked(exchangeGitHubCode).mockReset().mockResolvedValue('gh-token')
  vi.mocked(getGitHubUser).mockReset().mockResolvedValue({ id: '42', login: 'octo' })
  vi.mocked(verifyWidgetGithubState).mockReset().mockReturnValue({
    projectKey: 'p',
    origin: 'https://app.example',
    nonce: 'n',
    iat: 1,
    exp: 2,
  })
})

describe('api/v1/widget/github/callback', () => {
  it('handles options, method, query validation, and bad state', async () => {
    let res = mockRes()
    await call({ method: 'OPTIONS', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(204)

    res = mockRes()
    await call({ method: 'POST', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(405)

    res = mockRes()
    await call({ method: 'GET', query: { code: 'c' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    vi.mocked(verifyWidgetGithubState).mockReturnValueOnce(null)
    res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 's' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)
  })

  it('rejects an invalid origin in otherwise verified state before exchange', async () => {
    vi.mocked(verifyWidgetGithubState).mockReturnValueOnce({
      projectKey: 'p', origin: 'http://app.example', nonce: 'n', iat: 1, exp: 2,
    })
    const res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 's' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)
    expect(getProject).not.toHaveBeenCalled()
    expect(exchangeGitHubCode).not.toHaveBeenCalled()
    expect(widgetCallbackHtml).not.toHaveBeenCalled()
  })

  it('rejects an origin removed since login before exchanging the code', async () => {
    vi.mocked(getProject).mockResolvedValueOnce({ allowedOrigins: ['different.test'] } as never)
    const res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 's' }, headers: {} }, res)
    expect(res.statusCode).toBe(403)
    expect(getProject).toHaveBeenCalledExactlyOnceWith('p')
    expect(exchangeGitHubCode).not.toHaveBeenCalled()
    expect(createWidgetAuthToken).not.toHaveBeenCalled()
    expect(widgetCallbackHtml).not.toHaveBeenCalled()
  })

  it('rechecks the project immediately before minting and posting the token', async () => {
    vi.mocked(getRepoConfig).mockResolvedValueOnce({ githubOwner: 'acme', githubRepo: 'widgets' } as never)
    vi.mocked(getGitHubUser).mockImplementationOnce(async () => {
      vi.mocked(getProject).mockResolvedValueOnce({ allowedOrigins: [] } as never)
      return { id: '42', login: 'octo' }
    })
    const res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 's' }, headers: {} }, res)
    expect(res.statusCode).toBe(403)
    expect(exchangeGitHubCode).toHaveBeenCalledOnce()
    expect(getProject).toHaveBeenCalledTimes(2)
    expect(createWidgetAuthToken).not.toHaveBeenCalled()
    expect(widgetCallbackHtml).not.toHaveBeenCalled()
  })

  it.each(['before exchange', 'before delivery'])('fails closed on an allowlist lookup error %s', async (stage) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.mocked(getRepoConfig).mockResolvedValueOnce({ githubOwner: 'acme', githubRepo: 'widgets' } as never)
      if (stage === 'before delivery') {
        vi.mocked(getProject).mockResolvedValueOnce({ allowedOrigins: ['app.example'] } as never)
      }
      vi.mocked(getProject).mockRejectedValueOnce(new Error('Database unavailable'))
      const res = mockRes()
      await call({ method: 'GET', query: { code: 'c', state: 's' }, headers: {} }, res)
      expect(res.statusCode).toBe(500)
      expect(exchangeGitHubCode).toHaveBeenCalledTimes(stage === 'before delivery' ? 1 : 0)
      expect(createWidgetAuthToken).not.toHaveBeenCalled()
      expect(widgetCallbackHtml).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })

  it('returns popup errors for missing repo config and GitHub failures', async () => {
    vi.mocked(getRepoConfig).mockResolvedValueOnce({ githubOwner: null, githubRepo: null } as never)
    let res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 's' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(String(res.body)).toContain('repo_not_configured')

    vi.mocked(getRepoConfig).mockResolvedValueOnce({ githubOwner: 'acme', githubRepo: 'widgets' } as never)
    vi.mocked(assertGitHubRepoAccess).mockRejectedValueOnce(new Error('github_repo_inaccessible'))
    res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 's' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(String(res.body)).toContain('github_repo_inaccessible')

    vi.mocked(getRepoConfig).mockResolvedValueOnce({ githubOwner: 'acme', githubRepo: 'widgets' } as never)
    vi.mocked(exchangeGitHubCode).mockRejectedValueOnce(new Error('surprise'))
    res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 's' }, headers: {} }, res)
    expect(String(res.body)).toContain('github_auth_failed')
  })

  it('maps unexpected GitHub failures to a generic popup error', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(getRepoConfig).mockResolvedValue({ githubOwner: 'acme', githubRepo: 'widgets' } as never)

    vi.mocked(exchangeGitHubCode).mockRejectedValueOnce(new Error('surprising'))
    let res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 's' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(String(res.body)).toContain('github_auth_failed')
    expect(consoleError).toHaveBeenCalled()

    consoleError.mockClear()
    vi.mocked(exchangeGitHubCode).mockRejectedValueOnce('surprising')
    res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 's' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(String(res.body)).toContain('github_auth_failed')
    expect(consoleError).toHaveBeenCalled()

    consoleError.mockRestore()
  })

  it('exchanges the code, checks repo access, and returns a widget token', async () => {
    vi.mocked(getRepoConfig).mockResolvedValueOnce({ githubOwner: 'acme', githubRepo: 'widgets' } as never)
    vi.mocked(verifyWidgetGithubState).mockReturnValueOnce({
      projectKey: 'p', origin: 'https://app.example:8443', nonce: 'n', iat: 1, exp: 2,
    })
    const res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 's' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(res.headers['Content-Type']).toBe('text/html; charset=utf-8')
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(res.headers['Content-Security-Policy']).toContain("frame-ancestors 'none'")
    expect(res.headers['Referrer-Policy']).toBe('no-referrer')
    expect(res.headers['X-Content-Type-Options']).toBe('nosniff')
    expect(res.headers['X-Frame-Options']).toBe('DENY')
    expect(exchangeGitHubCode).toHaveBeenCalledWith('c')
    expect(assertGitHubRepoAccess).toHaveBeenCalledWith('gh-token', 'acme', 'widgets')
    expect(getGitHubUser).toHaveBeenCalledWith('gh-token')
    expect(widgetCallbackHtml).toHaveBeenCalledExactlyOnceWith(
      'https://app.example:8443', expect.objectContaining({ token: 'widget-token' }),
    )
    expect(createWidgetAuthToken).toHaveBeenCalledWith({
      projectKey: 'p',
      githubUserId: '42',
      githubLogin: 'octo',
      githubOwner: 'acme',
      githubRepo: 'widgets',
    })
    expect(String(res.body)).toContain('widget-token')
  })

  it('verifies GitHub App installation access before returning an installation token', async () => {
    vi.mocked(verifyGitHubAppSetupAuthState).mockReturnValue({
      type: 'github_app_setup_auth_state',
      projectKey: 'p',
      userId: 'u',
      origin: 'https://app.example',
      installationId: '99',
      nonce: 'n',
      iat: 1,
      exp: 2,
    })
    vi.mocked(getGithubConnectionVersion).mockResolvedValue(7)

    let res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 'app-state' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(exchangeGitHubCode).toHaveBeenCalledWith('c')
    expect(assertGitHubUserInstallationAccess).toHaveBeenCalledWith('gh-token', '99')
    expect(listUserInstallationRepositories).toHaveBeenCalledWith('gh-token', '99')
    expect(upsertGitHubUserInstallation).toHaveBeenCalledWith({
      userId: 'u',
      installationId: '99',
      githubAccountId: '7',
      githubAccountLogin: 'acme',
      githubAccountType: 'Organization',
    })
    expect(createGitHubAppInstallationToken).toHaveBeenCalledWith({
      projectKey: 'p',
      userId: 'u',
      installationId: '99',
      expectedConnectionVersion: 7,
    })
    expect(getProjectMember).toHaveBeenCalledWith('u', 'p')
    expect(getGithubConnectionVersion).toHaveBeenCalledWith('p')
    expect(getRepoConfig).not.toHaveBeenCalled()
    expect(String(res.body)).toContain('crrt:github-app-install')
    expect(String(res.body)).toContain('installation-token')
    expect(String(res.body)).toContain('acme/widgets')

    vi.mocked(assertGitHubUserInstallationAccess).mockRejectedValueOnce(new Error('github_installation_inaccessible'))
    res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 'app-state' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(createGitHubAppInstallationToken).toHaveBeenCalledTimes(1)
    expect(String(res.body)).toContain('github_app_install_failed')

    vi.mocked(listUserInstallationRepositories).mockRejectedValueOnce(new Error('github_installation_repos_failed'))
    res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 'app-state' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(createGitHubAppInstallationToken).toHaveBeenCalledTimes(1)
    expect(String(res.body)).toContain('github_app_install_failed')

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(exchangeGitHubCode).mockRejectedValueOnce(new Error('surprise'))
    res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 'app-state' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(createGitHubAppInstallationToken).toHaveBeenCalledTimes(1)
    expect(String(res.body)).toContain('github_app_install_failed')
    expect(consoleError).toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it('re-verifies and reuses only the initiating user\'s opaque installation mapping', async () => {
    vi.mocked(verifyGitHubAppReuseAuthState).mockReturnValue({
      type: 'github_app_reuse_auth_state',
      projectKey: 'second-project',
      userId: 'user-a',
      origin: 'https://app.example',
      installationRef: 'opaque-ref',
      nonce: 'n',
      iat: 1,
      exp: 2,
    })
    vi.mocked(getGitHubUserInstallation).mockResolvedValue({
      id: 'opaque-ref', installationId: '99',
    } as never)
    vi.mocked(getGithubConnectionVersion).mockResolvedValue(3)

    const res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 'reuse-state' }, headers: {} }, res)

    expect(getProjectMember).toHaveBeenCalledWith('user-a', 'second-project')
    expect(getGitHubUserInstallation).toHaveBeenCalledWith('user-a', 'opaque-ref')
    expect(assertGitHubUserInstallationAccess).toHaveBeenCalledWith('gh-token', '99')
    expect(createGitHubAppInstallationToken).toHaveBeenCalledWith({
      projectKey: 'second-project',
      userId: 'user-a',
      installationId: '99',
      expectedConnectionVersion: 3,
    })
    expect(String(res.body)).toContain('installation-token')
    expect(String(res.body)).not.toContain('installationId')
  })

  it('invalidates only the user-scoped mapping when GitHub revokes reuse access', async () => {
    vi.mocked(verifyGitHubAppReuseAuthState).mockReturnValue({
      type: 'github_app_reuse_auth_state',
      projectKey: 'p',
      userId: 'user-a',
      origin: 'https://app.example',
      installationRef: 'opaque-ref',
      nonce: 'n',
      iat: 1,
      exp: 2,
    })
    vi.mocked(getGitHubUserInstallation).mockResolvedValueOnce(null)

    let res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 'reuse-state' }, headers: {} }, res)
    expect(exchangeGitHubCode).not.toHaveBeenCalled()
    expect(deleteGitHubUserInstallation).toHaveBeenCalledWith('user-a', 'opaque-ref')

    vi.mocked(getGitHubUserInstallation).mockResolvedValue({ installationId: '99' } as never)
    vi.mocked(assertGitHubUserInstallationAccess).mockRejectedValue(new Error('github_installation_inaccessible'))

    res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 'reuse-state' }, headers: {} }, res)
    expect(deleteGitHubUserInstallation).toHaveBeenCalledWith('user-a', 'opaque-ref')
    expect(String(res.body)).toContain('github_app_install_failed')

    vi.mocked(deleteGitHubUserInstallation).mockRejectedValueOnce(new Error('db down'))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 'reuse-state' }, headers: {} }, res)
    expect(consoleError).toHaveBeenCalledWith('GitHub installation cleanup failed')
    consoleError.mockRestore()
  })

  it('rejects an installation callback after the initiating admin loses access', async () => {
    vi.mocked(verifyGitHubAppSetupAuthState).mockReturnValue({
      type: 'github_app_setup_auth_state',
      projectKey: 'p',
      userId: 'removed-user',
      origin: 'https://app.example',
      installationId: '99',
      nonce: 'n',
      iat: 1,
      exp: 2,
    })
    vi.mocked(getProjectMember).mockResolvedValue(null)

    const res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 'app-state' }, headers: {} }, res)

    expect(res.statusCode).toBe(200)
    expect(String(res.body)).toContain('github_app_install_failed')
    expect(exchangeGitHubCode).not.toHaveBeenCalled()
    expect(createGitHubAppInstallationToken).not.toHaveBeenCalled()
  })
})

it('persists verified repository choices for a terminal-launched browser without posting credentials to an opener', async () => {
  vi.mocked(verifyGitHubAppSetupAuthState).mockReturnValueOnce({projectKey:'p',userId:'u',origin:'https://app.example',installationId:'123',mcpFlow:{connectionId:'connection',requestKey:'flow'}} as never)
  const res=mockRes();await call({method:'GET',query:{code:'code',state:'state'},headers:{}},res)
  expect(completeMcpGithubFlow).toHaveBeenCalledWith({connectionId:'connection',requestKey:'flow'},'u','p',{installationToken:'installation-token',repositories:[{fullName:'acme/widgets'}]})
  expect(String(res.body)).toContain('Return to your agent')
  expect(String(res.body)).not.toContain('installation-token')
})

it('shows a useful terminal-flow failure without relying on a browser opener', async () => {
  vi.mocked(verifyGitHubAppSetupAuthState).mockReturnValueOnce({projectKey:'p',userId:'u',origin:'https://app.example',installationId:'123',mcpFlow:{connectionId:'connection',requestKey:'flow'}} as never)
  vi.mocked(completeMcpGithubFlow).mockRejectedValueOnce(new Error('unavailable'))
  const res=mockRes();await call({method:'GET',query:{code:'code',state:'state'},headers:{}},res)
  expect(String(res.body)).toContain('could not finish')
  expect(String(res.body)).not.toContain('installation-token')
})
