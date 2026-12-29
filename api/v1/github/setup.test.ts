import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../_lib/github-app.js', () => ({
  createGitHubAppSetupAuthState: vi.fn(() => 'setup-auth-state'),
  verifyGitHubAppInstallState: vi.fn(() => ({
    type: 'github_app_install_state',
    projectKey: 'p',
    userId: 'u',
    returnUrl: 'https://app.example/dashboard/connect',
    nonce: 'n',
    iat: 1,
    exp: 2,
  })),
}))
vi.mock('../../_lib/widget-github-auth.js', () => ({
  buildGitHubAuthorizeUrl: vi.fn(() => 'https://github.com/login/oauth/authorize?state=setup-auth-state'),
}))

import handler from './setup.js'
import {
  createGitHubAppSetupAuthState,
  verifyGitHubAppInstallState,
} from '../../_lib/github-app.js'
import { buildGitHubAuthorizeUrl } from '../../_lib/widget-github-auth.js'

function mockRes() {
  return {
    statusCode: 200,
    body: null as unknown,
    headers: {} as Record<string, string>,
    status(code: number) { this.statusCode = code; return this },
    json(data: unknown) { this.body = data; return this },
    end() { return this },
    setHeader(key: string, value: string) { this.headers[key] = value },
  }
}
const call = (req: unknown, res: unknown) =>
  (handler as unknown as (req: unknown, res: unknown) => Promise<unknown>)(req, res)

afterEach(() => vi.unstubAllEnvs())
beforeEach(() => {
  vi.stubEnv('APP_URL', 'https://app.example')
  vi.stubEnv('MCP_DASHBOARD_URL', undefined)
  vi.mocked(createGitHubAppSetupAuthState).mockClear()
  vi.mocked(verifyGitHubAppInstallState).mockReset().mockReturnValue({
    type: 'github_app_install_state',
    projectKey: 'p',
    userId: 'u',
    returnUrl: 'https://app.example/dashboard/connect',
    nonce: 'n',
    iat: 1,
    exp: 2,
  })
  vi.mocked(buildGitHubAuthorizeUrl).mockClear()
})

describe('api/v1/github/setup', () => {
  it('validates method, query, and install state', async () => {
    let res = mockRes()
    await call({ method: 'OPTIONS', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(204)

    res = mockRes()
    await call({ method: 'POST', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(405)

    res = mockRes()
    await call({ method: 'GET', query: { state: 'state' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    res = mockRes()
    await call({ method: 'GET', query: { installation_id: '99' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    vi.mocked(verifyGitHubAppInstallState).mockReturnValueOnce(null)
    res = mockRes()
    await call({ method: 'GET', query: { installation_id: '99', state: 'state' }, headers: {} }, res)
    expect(res.statusCode).toBe(302)
    expect(res.headers.Location).toBe('https://app.example/dashboard/connect?provider=github')
    expect(createGitHubAppSetupAuthState).not.toHaveBeenCalled()
  })

  it('redirects to GitHub OAuth verification using only the signed install state project', async () => {
    let res = mockRes()
    await call({
      method: 'GET',
      query: { projectId: 'attacker-project', installation_id: '99', state: 'state' },
      headers: {},
    }, res)
    expect(res.statusCode).toBe(302)
    expect(verifyGitHubAppInstallState).toHaveBeenCalledWith('state')
    expect(createGitHubAppSetupAuthState).toHaveBeenCalledWith({
      projectKey: 'p',
      userId: 'u',
      returnUrl: 'https://app.example/dashboard/connect',
      installationId: '99',
      nonce: 'n',
    })
    expect(buildGitHubAuthorizeUrl).toHaveBeenCalledWith('setup-auth-state')
    expect(res.headers.Location).toBe('https://github.com/login/oauth/authorize?state=setup-auth-state')
    expect(res.headers['Cache-Control']).toBe('no-store')

    res = mockRes()
    await call({ method: 'GET', query: { installationId: '99', installState: 'state' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    vi.mocked(createGitHubAppSetupAuthState).mockImplementationOnce(() => {
      throw new Error('secret missing')
    })
    res = mockRes()
    await call({ method: 'GET', query: { installation_id: '99', state: 'state' }, headers: {} }, res)
    expect(res.statusCode).toBe(500)
  })
})

it('preserves signed MCP flow identity through the GitHub installation redirect', async () => {
  vi.mocked(verifyGitHubAppInstallState).mockReturnValueOnce({projectKey:'p',userId:'u',returnUrl:'https://app.example/dashboard/connect',mcpFlow:{connectionId:'connection',requestKey:'flow'}} as never)
  const res=mockRes();await call({method:'GET',query:{installation_id:'123',state:'signed-state'},headers:{}},res)
  expect(res.statusCode).toBe(302)
  expect(createGitHubAppSetupAuthState).toHaveBeenCalledWith(expect.objectContaining({mcpFlow:{connectionId:'connection',requestKey:'flow'}}))
})
