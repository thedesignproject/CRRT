import { useEffect, useState } from 'react'
import { browser } from 'wxt/browser'
import { extensionSession } from './comments-api'
import { extensionAuthStorageKey } from './auth'

function storedUserId(value: unknown): unknown {
  if (typeof value !== 'string') return undefined
  try { return JSON.parse(value)?.user?.id } catch { return undefined }
}

export function watchRecordingAccount(changed: () => void) {
  const key = extensionAuthStorageKey(import.meta.env.WXT_SUPABASE_URL)
  function listener(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) {
    const change = changes[key]
    if (area === 'local' && change && storedUserId(change.oldValue) !== storedUserId(change.newValue)) changed()
  }
  browser.storage.onChanged.addListener(listener)
  return () => browser.storage.onChanged.removeListener(listener)
}

export async function requireRecordingAccount() {
  const session = await extensionSession()
  if (!session?.userId) throw new Error('Sign in to CRRT to record.')
  return session
}

export type RecordingAccount = { ownerId: string; signal: AbortSignal; revision: number }

export function useRecordingAccount() {
  const [account, setAccount] = useState<RecordingAccount | null>()
  useEffect(() => {
    let revision = 0
    let signedIn = false
    let controller = new AbortController()
    function load() {
      controller.abort()
      controller = new AbortController()
      const { signal } = controller
      const currentRevision = ++revision
      signedIn = false
      setAccount(undefined)
      void extensionSession().then((session) => {
        if (signal.aborted) return
        signedIn = Boolean(session?.userId)
        setAccount(session?.userId ? { ownerId: session.userId, signal, revision: currentRevision } : null)
      }, () => {
        if (!signal.aborted) setAccount(null)
      })
    }
    function sessionReady(message: { type?: string }) {
      if (message.type === 'auth:session-ready' && !signedIn) load()
    }
    // Storage can update before hosted sign-in finishes verifying the new session.
    const unwatch = watchRecordingAccount(load)
    browser.runtime.onMessage.addListener(sessionReady)
    load()
    return () => {
      controller.abort()
      unwatch()
      browser.runtime.onMessage.removeListener(sessionReady)
    }
  }, [])
  return account
}

export function RecordingSignIn() {
  return <main>
    <h1>Recordings</h1>
    <p>Sign in to create and open recordings for your CRRT account.</p>
    <button onClick={() => { void browser.runtime.sendMessage({ type: 'auth:open-popup' }) }}>Sign in to CRRT</button>
  </main>
}
