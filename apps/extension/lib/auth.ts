import { createClient, isAuthRetryableFetchError, type Session, type SupabaseClient, type SupportedStorage } from '@supabase/supabase-js'
import { browser } from 'wxt/browser'
import { extensionAuthStorageKey, storedUserId } from './auth-storage'

export type AuthMessage =
  | { type: 'auth:get' }
  | { type: 'auth:sign-out' }

export type SessionSummary = { accessToken: string; email: string; userId: string }

const activeAuthOperations = new WeakSet<SupabaseClient>()

function requireIdleAuth(client: SupabaseClient) {
  if (activeAuthOperations.has(client)) throw new Error('CRRT sign-in is in progress. Complete or close the sign-in window first.')
}

// The background owns one client across popup instances. Keep sign-out and the
// complete hosted flow exclusive, including failure cleanup.
export async function withExclusiveAuth<T>(client: SupabaseClient, operation: () => Promise<T>): Promise<T> {
  requireIdleAuth(client)
  activeAuthOperations.add(client)
  try {
    return await operation()
  } finally {
    activeAuthOperations.delete(client)
  }
}

const extensionStorage: SupportedStorage = {
  async getItem(key) {
    const values = await browser.storage.local.get(key)
    return typeof values[key] === 'string' ? values[key] : null
  },
  async setItem(key, value) { await browser.storage.local.set({ [key]: value }) },
  async removeItem(key) { await browser.storage.local.remove(key) },
}

function summarize(session: Session | null): SessionSummary | null {
  if (!session?.user.email) return null
  return { accessToken: session.access_token, email: session.user.email, userId: session.user.id }
}

let signingOut = false

// The auth library ends the session for any refresh answer it does not know as
// temporary, including 408, 429 and 500. Report those as the 503 it retries with its
// own backoff. A refused token still ends the session, and sign-out is unchanged.
async function refreshFetch(input: RequestInfo | URL, init?: RequestInit) {
  const response = await fetch(input, init)
  const temporary = [408, 429].includes(response.status) || response.status >= 500
  return temporary && !signingOut && String(input).includes('grant_type=refresh_token') ? new Response(null, { status: 503 }) : response
}

const createRefreshingClient: typeof createClient = (url, key, options) => createClient(url, key, { ...options, global: { fetch: refreshFetch } })

export function createExtensionSupabase(createClient = createRefreshingClient) {
  const url = import.meta.env.WXT_SUPABASE_URL
  const key = import.meta.env.WXT_SUPABASE_ANON_KEY
  if (!url || !key) throw new Error('Missing extension Supabase configuration')
  return createClient(url, key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: extensionAuthStorageKey(url), storage: extensionStorage },
  })
}

export function isAuthMessage(value: unknown): value is AuthMessage {
  if (!value || typeof value !== 'object') return false
  return ['auth:get', 'auth:sign-out'].includes(String((value as { type?: unknown }).type))
}

export async function handleAuthMessage(client: SupabaseClient, message: AuthMessage) {
  if (message.type === 'auth:get') {
    // Widget initialization and navigation request the session concurrently.
    // Reads may overlap one another, but must not expose a pending sign-in.
    requireIdleAuth(client)
    const { data, error } = await client.auth.getSession()
    if (isAuthRetryableFetchError(error)) throw new Error('CRRT could not refresh your sign-in. Check your connection and try again.')
    if (error) throw error
    return summarize(data.session)
  }
  return withExclusiveAuth(client, async () => {
    signingOut = true
    const { error } = await client.auth.signOut({ scope: 'local' }).finally(() => { signingOut = false })
    if (error) throw error
    return null
  })
}

// Who is signed in, from the stored session alone: an expired token or an outage
// is not a sign-out. Checking last keeps an unverified new account out.
export async function signedInOwner(client: SupabaseClient) {
  const ownerId = storedUserId(await extensionStorage.getItem(extensionAuthStorageKey(import.meta.env.WXT_SUPABASE_URL)))
  requireIdleAuth(client)
  return ownerId ?? null
}
