import { beforeEach, describe, expect, it, vi } from 'vitest'

const { local } = vi.hoisted(() => ({ local: { get: vi.fn(), set: vi.fn(), remove: vi.fn() } }))
vi.mock('wxt/browser', () => ({ browser: { storage: { local } } }))
vi.mock('@supabase/supabase-js', async (original) => ({ ...await original<typeof import('@supabase/supabase-js')>(), createClient: vi.fn() }))

import { AuthRetryableFetchError, createClient } from '@supabase/supabase-js'
import { createExtensionSupabase, handleAuthMessage, isAuthMessage, signedInOwner, withExclusiveAuth } from './auth'

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('WXT_SUPABASE_URL', 'https://project.supabase.co')
  vi.stubEnv('WXT_SUPABASE_ANON_KEY', 'anon')
})

describe('extension auth', () => {
  it('creates a persistent Supabase client backed by extension storage', async () => {
    const expected = { auth: {} }
    vi.mocked(createClient).mockReturnValue(expected as never)
    expect(createExtensionSupabase()).toBe(expected)
    const options = vi.mocked(createClient).mock.calls[0]?.[2]
    expect(options?.auth).toMatchObject({ persistSession: true, autoRefreshToken: true, detectSessionInUrl: false })
    const storage = options?.auth?.storage
    local.get.mockResolvedValueOnce({ key: 'value' }).mockResolvedValueOnce({ key: 42 })
    await expect(storage?.getItem('key')).resolves.toBe('value')
    await expect(storage?.getItem('key')).resolves.toBeNull()
    await storage?.setItem('key', 'value'); expect(local.set).toHaveBeenCalledWith({ key: 'value' })
    await storage?.removeItem('key'); expect(local.remove).toHaveBeenCalledWith('key')
  })

  it('rejects either missing Supabase setting', () => {
    vi.stubEnv('WXT_SUPABASE_URL', '')
    expect(() => createExtensionSupabase()).toThrow(/Missing extension/)
    vi.stubEnv('WXT_SUPABASE_URL', 'https://project.supabase.co'); vi.stubEnv('WXT_SUPABASE_ANON_KEY', '')
    expect(() => createExtensionSupabase()).toThrow(/Missing extension/)
  })

  it('recognizes only supported auth messages', () => {
    expect(isAuthMessage({ type: 'auth:get' })).toBe(true)
    expect(isAuthMessage({ type: 'auth:sign-out' })).toBe(true)
    expect(isAuthMessage({ type: 'auth:sign-in' })).toBe(false)
    expect(isAuthMessage({ type: 'other' })).toBe(false)
    expect(isAuthMessage(null)).toBe(false)
    expect(isAuthMessage('auth:get')).toBe(false)
  })

  it('gets and signs out while returning safe session summaries', async () => {
    const session = { access_token: 'token', user: { id: 'user-1', email: 'u@example.com' } }
    const client = { auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session }, error: null }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
    } }
    await expect(handleAuthMessage(client as never, { type: 'auth:get' })).resolves.toEqual({ accessToken: 'token', email: 'u@example.com', userId: 'user-1' })
    await expect(handleAuthMessage(client as never, { type: 'auth:sign-out' })).resolves.toBeNull()
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
    client.auth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null })
    await expect(handleAuthMessage(client as never, { type: 'auth:get' })).resolves.toBeNull()
    client.auth.getSession.mockResolvedValueOnce({ data: { session: { user: {} } }, error: null })
    await expect(handleAuthMessage(client as never, { type: 'auth:get' })).resolves.toBeNull()
  })

  it('surfaces Supabase auth errors', async () => {
    const failure = { data: { session: null }, error: new Error('auth down') }
    const client = { auth: {
      getSession: vi.fn().mockResolvedValue(failure),
      signOut: vi.fn().mockResolvedValue({ error: new Error('auth down') }),
    } }
    await expect(handleAuthMessage(client as never, { type: 'auth:get' })).rejects.toThrow('auth down')
    await expect(handleAuthMessage(client as never, { type: 'auth:sign-out' })).rejects.toThrow('auth down')
  })

  it('allows concurrent widget session reads without reporting a competing sign-in', async () => {
    let finishRead!: (value: unknown) => void
    const session = { access_token: 'token', user: { id: 'user-1', email: 'u@example.com' } }
    const result = { data: { session }, error: null }
    const client = { auth: { getSession: vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve }))
      .mockResolvedValue(result),
    } }
    const first = handleAuthMessage(client as never, { type: 'auth:get' })
    await expect(handleAuthMessage(client as never, { type: 'auth:get' })).resolves.toEqual({ accessToken: 'token', email: 'u@example.com', userId: 'user-1' })
    finishRead(result)
    await expect(first).resolves.toEqual({ accessToken: 'token', email: 'u@example.com', userId: 'user-1' })
  })
})

it('explains a sign-in that could not be refreshed', async () => {
  const client = { auth: { getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: new AuthRetryableFetchError('{}', 503) }) } }
  await expect(handleAuthMessage(client as never, { type: 'auth:get' })).rejects.toThrow('Check your connection and try again.')
})

it('knows the signed-in owner without refreshing, but not while a sign-in is unverified', async () => {
  const client = { auth: {} }
  const stored = (value: unknown) => local.get.mockResolvedValueOnce({ 'sb-project-auth-token': value })
  stored(JSON.stringify({ expires_at: 1, user: { id: 'user-1' } }))
  await expect(signedInOwner(client as never)).resolves.toBe('user-1')
  for (const value of [undefined, '{invalid', '{}', JSON.stringify({ user: { id: '' } }), JSON.stringify({ user: { id: { a: 1 } } })]) {
    stored(value)
    await expect(signedInOwner(client as never)).resolves.toBeNull()
  }
  await withExclusiveAuth(client as never, async () => {
    stored(JSON.stringify({ user: { id: 'unverified' } }))
    await expect(signedInOwner(client as never)).rejects.toThrow('in progress')
  })
})
