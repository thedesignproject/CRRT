import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./supabase.js', () => ({ getServiceSupabase: vi.fn() }))
vi.mock('./jira.js', () => ({ refreshJiraToken: vi.fn() }))
vi.mock('./linear.js', () => ({ refreshLinearToken: vi.fn() }))

import { sameConnection } from './integration-connection.js'
import { getJiraAccessToken } from './jira-connection.js'
import { refreshJiraToken } from './jira.js'
import { getLinearAccessToken } from './linear-connection.js'
import { refreshLinearToken } from './linear.js'
import { deleteProjectIntegration, getProjectIntegration, saveProjectIntegration, updateProjectIntegrationWorkspaceDestination } from './store.js'
import { getServiceSupabase } from './supabase.js'
import { decryptToken, encryptToken } from './tokens.js'

type Row = Record<string, unknown>

/** One stored connection, changed only by updates whose every filter matches, as in the database. */
let row: Row
let failNextUpdate: string | null

function table() {
  const filters: Array<[string, unknown]> = []
  let values: Row | null = null
  const run = async () => {
    if (values && failNextUpdate) {
      const message = failNextUpdate
      failNextUpdate = null
      return { data: null, error: { message } }
    }
    if (!filters.every(([column, value]) => row[column] === value)) return { data: null, error: null }
    if (values) row = { ...row, ...values }
    return { data: { ...row }, error: null }
  }
  const query = {
    select: () => query,
    update: (input: Row) => { values = input; return query },
    eq: (column: string, value: unknown) => { filters.push([column, value]); return query },
    maybeSingle: run,
    then: (resolve: (result: unknown) => unknown, reject: (error: unknown) => unknown) =>
      run().then((result) => ({ ...result, data: result.data && [result.data] })).then(resolve, reject),
  }
  return query
}

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString()
const issued = (name: string) => ({ accessToken: `${name}-access`, refreshToken: `${name}-refresh`, expiresAt: inAnHour(), grantedScopes: 'read,write' })
const stored = () => ({ access: decryptToken(row.access_token_ciphertext as string), refresh: decryptToken(row.refresh_token_ciphertext as string) })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => { resolve = yes })
  return { promise, resolve }
}

beforeEach(() => {
  vi.stubEnv('SHARE_TOKEN_SECRET', 'test-secret')
  vi.mocked(getServiceSupabase).mockReturnValue({ from: table } as never)
  failNextUpdate = null
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe.each([
  { provider: 'jira' as const, getToken: getJiraAccessToken, refresh: vi.mocked(refreshJiraToken) },
  { provider: 'linear' as const, getToken: getLinearAccessToken, refresh: vi.mocked(refreshLinearToken) },
])('$provider access token', ({ provider, getToken, refresh }) => {
  const read = async () => (await getProjectIntegration('project', provider))!
  const reconnect = (workspaceId: string) => saveProjectIntegration({
    id: 'reconnected', replaces: 'connection', projectKey: 'project', provider,
    accessTokenCiphertext: encryptToken('other-access'), refreshTokenCiphertext: encryptToken('other-refresh'), tokenExpiresAt: inAnHour(),
    workspaceId, workspaceName: 'Acme', containerId: 'container', containerName: 'Web', createdBy: 'user',
  })

  beforeEach(() => {
    refresh.mockReset()
    row = {
      id: 'connection', project_key: 'project', provider,
      access_token_ciphertext: encryptToken('old-access'), refresh_token_ciphertext: encryptToken('old-refresh'),
      token_expires_at: new Date(0).toISOString(), granted_scopes: 'read', workspace_id: 'workspace', container_id: 'container',
    }
  })

  it('uses a valid or non-expiring token without refreshing', async () => {
    row.token_expires_at = inAnHour()
    await expect(getToken(await read())).resolves.toBe('old-access')
    row.token_expires_at = null
    await expect(getToken(await read())).resolves.toBe('old-access')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('asks for a reconnect when there is no refresh token', async () => {
    row.refresh_token_ciphertext = null
    await expect(getToken(await read())).rejects.toThrow(`${provider}_reauthorization_required`)
  })

  it('saves refreshed tokens and keeps the refresh token and scopes when no new ones are returned', async () => {
    refresh.mockResolvedValueOnce({ ...issued('new'), expiresAt: '2999-01-02T03:04:05.678Z' })
    await expect(getToken(await read())).resolves.toBe('new-access')
    expect(refresh).toHaveBeenCalledExactlyOnceWith('old-refresh')
    expect(stored()).toEqual({ access: 'new-access', refresh: 'new-refresh' })
    expect(row.token_expires_at).toBe('2999-01-02T03:04:05.678Z')
    expect(row.granted_scopes).toBe('read,write')

    row.token_expires_at = new Date(0).toISOString()
    // Even a token that is about to expire is returned once it is saved.
    refresh.mockResolvedValueOnce({ accessToken: 'newer-access', refreshToken: null, expiresAt: new Date().toISOString(), grantedScopes: null })
    await expect(getToken(await read())).resolves.toBe('newer-access')
    expect(stored()).toEqual({ access: 'newer-access', refresh: 'new-refresh' })
    expect(row.granted_scopes).toBe('read,write')
  })

  it.each([[0, 1], [1, 0]])('keeps the first saved tokens when two refreshes overlap (reply %i first)', async (first, second) => {
    const replies = [deferred<ReturnType<typeof issued>>(), deferred<ReturnType<typeof issued>>()]
    refresh.mockReturnValueOnce(replies[0].promise).mockReturnValueOnce(replies[1].promise)
    const copy = await read()
    const requests = [getToken(copy), getToken(copy)]

    replies[first].resolve(issued(`reply${first}`))
    await expect(requests[first]).resolves.toBe(`reply${first}-access`)
    replies[second].resolve(issued(`reply${second}`))
    await expect(requests[second]).resolves.toBe(`reply${first}-access`)
    expect(stored()).toEqual({ access: `reply${first}-access`, refresh: `reply${first}-refresh` })
  })

  it('keeps the first saved tokens when they have no expiry', async () => {
    refresh.mockResolvedValueOnce({ ...issued('first'), expiresAt: null }).mockResolvedValueOnce(issued('second'))
    const copy = await read()
    await expect(getToken(copy)).resolves.toBe('first-access')
    await expect(getToken(copy)).resolves.toBe('first-access')
    expect(stored()).toEqual({ access: 'first-access', refresh: 'first-refresh' })
    expect(row.token_expires_at).toBeNull()
  })

  it('uses the stored tokens when the refresh is refused because another request refreshed first', async () => {
    const copy = await read()
    refresh.mockResolvedValueOnce(issued('new')).mockRejectedValueOnce(new Error('refused'))
    await getToken(copy)
    await expect(getToken(copy)).resolves.toBe('new-access')
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('reports the refusal when nothing newer is stored', async () => {
    refresh.mockRejectedValue(new Error('refused'))
    await expect(getToken(await read())).rejects.toThrow('refused')
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('stops when the newer stored token has expired too', async () => {
    refresh.mockImplementationOnce(async () => {
      Object.assign(row, { access_token_ciphertext: encryptToken('also-expired'), token_expires_at: new Date(1).toISOString() })
      return issued('new')
    })
    await expect(getToken(await read())).rejects.toThrow('integration_changed')
    expect(stored().access).toBe('also-expired')
  })

  it.each([
    ['reconnected to the same workspace', () => reconnect('workspace'), { id: 'reconnected', workspace_id: 'workspace' }],
    ['reconnected to another workspace', () => reconnect('elsewhere'), { id: 'reconnected', workspace_id: 'elsewhere' }],
    ['disconnected', () => deleteProjectIntegration('project', provider), { access_token_ciphertext: '', refresh_token_ciphertext: null }],
  ])('returns no token and changes nothing when the connection is %s during a refresh', async (_name, change, expected) => {
    for (const reply of [async () => issued('late'), async () => { throw new Error('refused') }]) {
      const before = { ...row }
      refresh.mockImplementationOnce(async () => { await change(); return reply() })
      await expect(getToken(await read())).rejects.toThrow('integration_changed')
      expect(row).toMatchObject(expected)
      if (row.access_token_ciphertext) expect(stored()).toEqual({ access: 'other-access', refresh: 'other-refresh' })
      row = before
    }
  })

  it.each([['workspace', 'other'], ['elsewhere', 'container']])('saves the tokens but stops when the destination becomes %s/%s', async (workspaceId, containerId) => {
    refresh.mockImplementationOnce(async () => {
      await updateProjectIntegrationWorkspaceDestination({ id: 'connection', workspaceId, workspaceName: 'Acme', containerId, containerName: 'Other' })
      return issued('new')
    })
    await expect(getToken(await read())).rejects.toThrow('integration_changed')
    expect(stored()).toEqual({ access: 'new-access', refresh: 'new-refresh' })
    await expect(getToken(await read())).resolves.toBe('new-access')
  })

  it('reports tokens that could not be saved, without the tokens, and can refresh again', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    failNextUpdate = 'save failed'
    refresh.mockResolvedValueOnce(issued('lost')).mockResolvedValueOnce(issued('new'))
    await expect(getToken(await read())).rejects.toThrow('save failed')
    expect(log.mock.calls).toEqual([[`New ${provider} tokens could not be saved`]])
    await expect(getToken(await read())).resolves.toBe('new-access')
    expect(refresh).toHaveBeenLastCalledWith('old-refresh')
  })
})

it('never treats two destinations as the same because their parts join alike', () => {
  const connection = (workspaceId: string, containerId: string) => ({ id: 'connection', workspaceId, containerId }) as never
  expect(sameConnection(connection('w:x', 'y'), connection('w', 'x:y'))).toBe(false)
  expect(sameConnection(connection('w', 'x'), connection('w', 'x'))).toBe(true)
})

it('refreshes Jira tokens, which come without scopes', async () => {
  row = {
    id: 'connection', project_key: 'project', provider: 'jira',
    access_token_ciphertext: encryptToken('old-access'), refresh_token_ciphertext: encryptToken('old-refresh'),
    token_expires_at: new Date(0).toISOString(), granted_scopes: null, workspace_id: 'site', container_id: '100',
  }
  vi.mocked(refreshJiraToken).mockReset().mockResolvedValueOnce({ accessToken: 'new-access', refreshToken: 'new-refresh', expiresAt: '2999-01-02T03:04:05.678Z' })
  await expect(getJiraAccessToken((await getProjectIntegration('project', 'jira'))!)).resolves.toBe('new-access')
  expect(stored()).toEqual({ access: 'new-access', refresh: 'new-refresh' })
  expect(row).toMatchObject({ token_expires_at: '2999-01-02T03:04:05.678Z', granted_scopes: null })
})
