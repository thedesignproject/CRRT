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

export function createExtensionSupabase() {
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
    const { error } = await client.auth.signOut({ scope: 'local' })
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
