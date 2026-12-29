import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../_lib/github-app.js', () => ({
  isGitHubAppState: vi.fn(() => false),
  verifyGitHubAppReuseAuthState: vi.fn(() => null),
  verifyGitHubAppSetupAuthState: vi.fn(() => null),
}))
vi.mock('../../../_lib/store.js', () => ({
  getProject: vi.fn(),
  getRepoConfig: vi.fn(),
}))
vi.mock('../../../_lib/widget-github-auth.js', () => ({
  assertGitHubRepoAccess: vi.fn(),
  createWidgetAuthToken: vi.fn(() => 'widget-token'),
  exchangeGitHubCode: vi.fn(() => 'gh-token'),
  getGitHubUser: vi.fn(() => ({ id: '42', login: 'octo' })),
  verifyWidgetGithubState: vi.fn(() => ({ projectKey: 'p', origin: 'https://app.example' })),
  widgetCallbackHtml: vi.fn((origin, message) => `html:${origin}:${JSON.stringify(message)}`),
}))

import handler from './callback.js'
import {
  isGitHubAppState,
  verifyGitHubAppReuseAuthState,
  verifyGitHubAppSetupAuthState,
} from '../../../_lib/github-app.js'
import { getProject, getRepoConfig } from '../../../_lib/store.js'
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
  vi.mocked(getProject).mockReset().mockResolvedValue({ allowedOrigins: ['app.example'] } as never)
  vi.mocked(getRepoConfig).mockReset()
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

  it.each(['setup', 'reuse'])('hands a %s connection to the dashboard without exchanging or saving anything', async (kind) => {
    vi.mocked(isGitHubAppState).mockReturnValueOnce(true)
    vi.mocked(kind === 'setup' ? verifyGitHubAppSetupAuthState : verifyGitHubAppReuseAuthState)
      .mockReturnValueOnce({ returnUrl: 'https://crrt.example/dashboard/connect' } as never)
    const res = mockRes()
    await call({ method: 'GET', query: { code: 'c', state: 'app-state' }, headers: {} }, res)
    expect(res.statusCode).toBe(302)
    expect(res.headers.Location).toBe('https://crrt.example/dashboard/connect?provider=github&connectCode=c&connectState=app-state')
    expect(res.body).toBeNull()
    expect(exchangeGitHubCode).not.toHaveBeenCalled()
    expect(verifyWidgetGithubState).not.toHaveBeenCalled()
  })

  it('sends expired or cancelled connections to the configured dashboard instead of widget sign-in', async () => {
    vi.stubEnv('APP_URL', 'https://crrt.example')
    vi.stubEnv('MCP_DASHBOARD_URL', undefined)
    vi.mocked(isGitHubAppState).mockReturnValueOnce(true)
    const res = mockRes()
    await call({ method: 'GET', query: { error: 'access_denied', state: 'old-state' }, headers: {} }, res)
    expect(res.headers.Location).toBe('https://crrt.example/dashboard/connect?provider=github&connectState=old-state')
    expect(createWidgetAuthToken).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })
})
