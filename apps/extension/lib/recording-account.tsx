import { useEffect, useState } from 'react'
import { browser } from 'wxt/browser'
import { extensionOwner } from './comments-api'
import { watchExtensionAccount } from './auth-storage'

export type RecordingAccount = { ownerId: string; signal: AbortSignal; revision: number }

export function useRecordingAccount() {
  const [account, setAccount] = useState<RecordingAccount | null>()
  useEffect(() => {
    let revision = 0
    let signedIn = false
    let retry: number | undefined
    let controller = new AbortController()
    function load() {
      window.clearTimeout(retry)
      controller.abort()
      controller = new AbortController()
      const { signal } = controller
      const currentRevision = ++revision
      signedIn = false
      setAccount(current => current === null ? null : undefined)
      void extensionOwner().then((ownerId) => {
        if (signal.aborted) return
        signedIn = Boolean(ownerId)
        setAccount(ownerId ? { ownerId, signal, revision: currentRevision } : null)
      }, () => {
        if (signal.aborted) return
        setAccount(null)
        retry = window.setTimeout(load, 2_000)
      })
    }
    function sessionReady(message: { type?: string }) {
      if (message.type === 'auth:session-ready' && !signedIn) load()
    }
    // Storage can update before hosted sign-in finishes verifying the new session.
    const unwatch = watchExtensionAccount(load)
    browser.runtime.onMessage.addListener(sessionReady)
    load()
    return () => {
      window.clearTimeout(retry)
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
