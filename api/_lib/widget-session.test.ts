import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hashProof, pkceChallenge } from './extension-auth-contracts.js'
vi.mock('./supabase.js', () => ({ getServiceSupabase: vi.fn() }))
vi.mock('./store.js', () => ({ getProject: vi.fn() }))
import { getServiceSupabase } from './supabase.js'
import { getProject } from './store.js'
import { assertWidgetPage, assertWidgetProject, createWidgetHandoff, exchangeWidgetHandoff, requireWidgetSession, revokeWidgetSession } from './widget-session.js'
const proof = 'a'.repeat(43)
const origin = 'https://app.example.com'
const session = { user_id: 'user', project_key: 'project', origin, display_name: 'ada', expires_at: '2099-01-01' }
const request = { projectKey: 'project', origin, state: proof, codeChallenge: pkceChallenge(proof) }
const exchange = { projectKey: 'project', code: proof, state: proof, verifier: proof }
const req = { headers: { authorization: `Bearer crrt_widget_${proof}`, origin } } as never
function database(results: unknown[] = [{ data: session, error: null }]) {
  const queue = [...results]
  const q: any = {}
  for (const key of ['select', 'delete', 'lt', 'gt', 'insert', 'eq', 'is', 'rpc']) q[key] = vi.fn(() => q)
  q.maybeSingle = vi.fn(async () => queue.shift())
  q.then = (resolve: any, reject: any) => Promise.resolve(queue.shift()).then(resolve, reject)
  vi.mocked(getServiceSupabase).mockReturnValue({ from: vi.fn(() => q), rpc: q.rpc } as never)
  return q
}
beforeEach(() => { vi.mocked(getProject).mockResolvedValue({ allowedOrigins: ['example.com'] } as never) })
describe('widget handoff and session boundary', () => {
  it('stores only hashes and binds a handoff to identity, project, exact origin and proof', async () => {
    const q = database([{ error: null }, { error: null }])
    const result = await createWidgetHandoff(request, { userId: 'user', email: 'ada@example.com' })
    expect(result.code).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(q.insert).toHaveBeenCalledWith(expect.objectContaining({ code_hash: hashProof(result.code), state_hash: hashProof(proof), pkce_challenge: request.codeChallenge, user_id: 'user', project_key: 'project', origin, display_name: 'ada' }))
    expect(JSON.stringify(q.insert.mock.calls)).not.toContain(result.code)
  })
  it('rejects invalid handoffs and disallowed projects', async () => {
    await expect(createWidgetHandoff({}, { userId: 'user', email: 'x' })).rejects.toMatchObject({ status: 400 })
    await expect(assertWidgetProject('project', 'https://evil.test')).rejects.toMatchObject({ status: 403 })
    vi.mocked(getProject).mockResolvedValue(null)
    await expect(assertWidgetProject('missing', origin)).rejects.toMatchObject({ status: 403 })
  })
  it.each([[{ error: {} }], [{ error: null }, { error: {} }]])('fails closed on handoff storage failure %#', async (...results) => {
    database(results)
    await expect(createWidgetHandoff(request, { userId: 'u', email: 'ada@example.com' })).rejects.toThrow()
  })
  it('atomically consumes a matching code without minting a Supabase session', async () => {
    const q = database()
    const result = await exchangeWidgetHandoff(exchange, origin)
    expect(result).toMatchObject({ displayName: 'ada', expiresAt: '2099-01-01' })
    expect(result.accessToken).toMatch(/^crrt_widget_[A-Za-z0-9_-]{43}$/)
    // The same person gets the same ID from another sign-in, and the website never sees the account ID.
    database()
    expect((await exchangeWidgetHandoff(exchange, origin)).personId).toBe(result.personId)
    expect(result.personId).toBe(hashProof('project:user'))
    expect(q.rpc).toHaveBeenCalledExactlyOnceWith('exchange_widget_handoff', {
      p_code_hash: hashProof(proof),
      p_state_hash: hashProof(proof),
      p_pkce_challenge: pkceChallenge(proof),
      p_project: 'project',
      p_origin: origin,
      p_connection: null,
      p_token_hash: hashProof(result.accessToken),
    })
  })
  it.each([
    [{}, origin], [exchange, 'null'], [{ ...exchange, projectKey: 4 }, origin], [{ ...exchange, projectKey: '' }, origin],
    [{ ...exchange, code: 4 }, origin], [{ ...exchange, code: 'bad' }, origin],
    [{ ...exchange, state: 4 }, origin], [{ ...exchange, state: 'bad' }, origin],
    [{ ...exchange, verifier: 4 }, origin], [{ ...exchange, verifier: 'bad' }, origin],
  ])('rejects invalid exchange %#', async (body, value) => {
    await expect(exchangeWidgetHandoff(body, value)).rejects.toMatchObject({ status: 400 })
  })
  it('fails closed when the exchange RPC finds no eligible handoff or returns an error', async () => {
    database([{ data: null, error: null }])
    await expect(exchangeWidgetHandoff(exchange, origin)).rejects.toMatchObject({ status: 400 })
    database([{ data: null, error: {} }])
    await expect(exchangeWidgetHandoff(exchange, origin)).rejects.toThrow('Widget exchange failed')
  })
  it('looks up the scoped token hash and checks the current project allowlist', async () => {
    const q = database()
    expect(await requireWidgetSession(req)).toEqual(session)
    expect(q.rpc).toHaveBeenCalledExactlyOnceWith('read_widget_session', {
      p_token_hash: hashProof(`crrt_widget_${proof}`), p_origin: origin, p_connection: null,
    })
    database()
    vi.mocked(getProject).mockResolvedValue({ allowedOrigins: ['different.test'] } as never)
    await expect(requireWidgetSession(req)).rejects.toMatchObject({ status: 403 })
  })
  it.each([{}, { authorization: 'Bearer dashboard-token', origin }, { authorization: `Bearer crrt_widget_${proof}`, origin: 'null' }])('rejects non-widget credentials %#', async (headers) => {
    await expect(requireWidgetSession({ headers } as never)).rejects.toMatchObject({ status: 401 })
  })
  it('fails closed when the session RPC finds no eligible session or returns an error', async () => {
    database([{ data: null, error: null }]); await expect(requireWidgetSession(req)).rejects.toMatchObject({ status: 401 })
    database([{ data: null, error: {} }]); await expect(requireWidgetSession(req)).rejects.toThrow('lookup failed')
  })
  it('revokes only the presented live website session without checking account status', async () => {
    const q = database([{ data: { project_key: 'project' }, error: null }, { error: null }])
    const before = Date.now()
    await revokeWidgetSession(req)
    const tokenHash = hashProof(`crrt_widget_${proof}`)
    expect(q.rpc).not.toHaveBeenCalled()
    expect(q.eq.mock.calls).toEqual([['token_hash', tokenHash], ['origin', origin], ['token_hash', tokenHash], ['origin', origin]])
    expect(q.is.mock.calls).toEqual([['storybook_connection_id', null], ['storybook_connection_id', null]])
    expect(q.gt).toHaveBeenCalledExactlyOnceWith('expires_at', expect.any(String))
    expect(Date.parse(q.gt.mock.calls[0][1])).toBeGreaterThanOrEqual(before)
    expect(q.delete).toHaveBeenCalledOnce()
  })
  it('does not delete when sign-out is malformed, unmatched, disallowed or cannot be looked up', async () => {
    const q = database([{ data: null, error: null }, { data: null, error: {} }, { data: { project_key: 'project' }, error: null }])
    for (const headers of [{}, { authorization: 'Bearer dashboard-token', origin }, { authorization: `Bearer crrt_widget_${proof}`, origin: 'null' }]) {
      await expect(revokeWidgetSession({ headers } as never)).rejects.toMatchObject({ status: 401 })
    }
    expect(q.select).not.toHaveBeenCalled()
    const otherOrigin = `${origin}:444`
    await expect(revokeWidgetSession({ headers: { authorization: `Bearer crrt_widget_${proof}`, origin: otherOrigin } } as never)).rejects.toMatchObject({ status: 401 })
    expect(q.eq).toHaveBeenLastCalledWith('origin', otherOrigin)
    await expect(revokeWidgetSession(req)).rejects.toThrow('lookup failed')
    vi.mocked(getProject).mockResolvedValue({ allowedOrigins: ['different.test'] } as never)
    await expect(revokeWidgetSession(req)).rejects.toMatchObject({ status: 403 })
    expect(q.delete).not.toHaveBeenCalled()
  })
  it('reports a failed sign-out deletion', async () => {
    database([{ data: { project_key: 'project' }, error: null }, { error: {} }])
    await expect(revokeWidgetSession(req)).rejects.toThrow('sign-out failed')
  })
  it('enforces stored page origin and project, including scheme and port', () => {
    expect(() => assertWidgetPage(session, 'project', `${origin}/page`)).not.toThrow()
    for (const [project, page] of [['other', origin], ['project', 'https://app.example.com:444'], ['project', 'http://app.example.com'], ['project', 'https://other.example.com']]) {
      expect(() => assertWidgetPage(session, project, page)).toThrow('does not allow')
    }
    expect(() => assertWidgetPage(session, 'project', 'invalid')).toThrow('Invalid page URL')
  })
})

it('supports same-origin GETs without weakening exact-origin matching', async () => {
  const q = database()
  await requireWidgetSession({ headers: { authorization: `Bearer crrt_widget_${proof}`, referer: origin + '/page' } } as never)
  expect(q.rpc).toHaveBeenCalledWith('read_widget_session', expect.objectContaining({ p_origin: origin }))
  for (const referer of [undefined, 'invalid', 'http://unsafe.example']) {
    await expect(requireWidgetSession({ headers: { authorization: `Bearer crrt_widget_${proof}`, referer } } as never)).rejects.toMatchObject({ status: 401 })
  }
  await expect(requireWidgetSession({ headers: { authorization: `Bearer crrt_widget_${proof}`, origin: 'null', referer: origin } } as never)).rejects.toMatchObject({ status: 401 })
})

it('binds Storybook handoffs, exchanges and credentials to one connection', async () => {
  const connectionId = '11111111-1111-4111-8111-111111111111'
  let q = database([{ error: null }, { error: null }])
  await createWidgetHandoff(request, { userId: 'user', email: 'ada@example.com' }, connectionId)
  expect(q.insert).toHaveBeenCalledWith(expect.objectContaining({ storybook_connection_id: connectionId }))
  q = database()
  await exchangeWidgetHandoff(exchange, origin, connectionId)
  expect(q.rpc).toHaveBeenCalledWith('exchange_widget_handoff', expect.objectContaining({ p_connection: connectionId }))
  q = database()
  await requireWidgetSession(req, connectionId)
  expect(q.rpc).toHaveBeenCalledWith('read_widget_session', expect.objectContaining({ p_connection: connectionId }))
  q = database()
  await requireWidgetSession(req)
  expect(q.rpc).toHaveBeenCalledWith('read_widget_session', expect.objectContaining({ p_connection: null }))
})

it('gives website sessions a fixed two-day lifetime without extending Storybook sessions', async () => {
  for (const connection of [null, 'storybook']) {
    const q = database([{ error: null }, { error: null }])
    const before = Date.now()
    await createWidgetHandoff(request, { userId: 'user', email: 'ada@example.com' }, connection)
    const expiration = Date.parse(q.insert.mock.calls[0][0].expires_at)
    const lifetime = (connection ? 1 : 2 * 24) * 60 * 60_000
    expect(expiration).toBeGreaterThanOrEqual(before + lifetime)
    expect(expiration).toBeLessThanOrEqual(Date.now() + lifetime)
  }
})
