import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({} as Record<string, unknown>))
vi.mock('wxt/browser', () => ({ browser: { storage: { local: {
  get: async (key: string) => ({ [key]: store[key] }),
  set: async (values: Record<string, unknown>) => { Object.assign(store, values) },
  remove: async (key: string) => { delete store[key] },
} } } }))

import { createExtensionSupabase, handleAuthMessage, signedInOwner } from './auth'

// The real sign-in library, with only the network and extension storage made up.
const KEY = 'sb-project-auth-token'
const user = { id: 'user-1', email: 'u@example.test' }
const session = (expires_at: number) => ({ access_token: 'token', refresh_token: 'refresh', token_type: 'bearer', expires_in: 3600, expires_at, user })
const request = vi.fn(), sent: number[] = []
const answer = (status: number, body: unknown = { error_code: 'unexpected_failure', msg: 'made up' }) => request.mockImplementation(async () => { sent.push(Date.now()); return new Response(JSON.stringify(body), { status }) })
// Moves the clock on until the call answers; a refresh can back off for almost 30 seconds.
const settle = async <T>(work: Promise<T>) => {
  let result: { value: T } | { error: Error } | undefined
  void work.then(value => { result = { value } }, (error: Error) => { result = { error } })
  for (let i = 0; !result && i < 40; i++) await vi.advanceTimersByTimeAsync(5_000)
  return result
}
let client: ReturnType<typeof createExtensionSupabase>

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  vi.stubEnv('WXT_SUPABASE_URL', 'https://project.supabase.co')
  vi.stubEnv('WXT_SUPABASE_ANON_KEY', 'anon')
  vi.stubGlobal('fetch', request.mockReset())
  store[KEY] = JSON.stringify(session(1))
  sent.length = 0
})
afterEach(async () => {
  await client.auth.stopAutoRefresh()
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs()
})

it.each([408, 429, 500, 503])('keeps the person signed in when a refresh is answered with %i', async (status) => {
  answer(status)
  client = createExtensionSupabase()
  expect(await settle(handleAuthMessage(client, { type: 'auth:get' }))).toEqual({ error: new Error('CRRT could not refresh your sign-in. Check your connection and try again.') })
  await expect(signedInOwner(client)).resolves.toBe('user-1')
  // Same pace as the 503 the library already knew: its first eight tries take over 25 seconds.
  expect(sent[7]! - sent[0]!).toBeGreaterThan(25_000)

  answer(200, session(2_000_000_000))
  expect(await settle(handleAuthMessage(client, { type: 'auth:get' }))).toEqual({ value: { accessToken: 'token', email: user.email, userId: user.id } })
})

it.each([400, 401, 403])('ends the session when the refresh token is refused with %i', async (status) => {
  answer(status, { error_code: 'refresh_token_not_found', msg: 'made up' })
  client = createExtensionSupabase()
  await settle(handleAuthMessage(client, { type: 'auth:get' }))
  await expect(signedInOwner(client)).resolves.toBeNull()
})

it('leaves sign-out as it was while the sign-in server is failing', async () => {
  answer(500)
  client = createExtensionSupabase()
  await settle(handleAuthMessage(client, { type: 'auth:sign-out' }))
  await expect(signedInOwner(client)).resolves.toBeNull()

  store[KEY] = JSON.stringify(session(2_000_000_000))
  expect(await settle(handleAuthMessage(client, { type: 'auth:sign-out' }))).toMatchObject({ error: { status: 500 } })
  await expect(signedInOwner(client)).resolves.toBe('user-1')
})
