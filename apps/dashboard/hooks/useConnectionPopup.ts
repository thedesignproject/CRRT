import { useEffect, useRef } from 'react'
import type { ConnectionGrant, ExternalWorkProvider } from '../api'

/** Identifies one attempt. The server signs it into the state and keeps it for the whole round trip. */
export function attemptId(state: string) {
  try {
    return (JSON.parse(atob(state.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))) as { nonce?: string }).nonce
  } catch {
    return undefined
  }
}

/**
 * Opens a provider in its own window and asks it for the result of that attempt only. The window
 * decides: it hands the result over once, or keeps it and asks the person to review it there.
 */
export function useConnectionPopup(provider: ExternalWorkProvider, onGrant: (grant: ConnectionGrant) => void, onClosed: () => void) {
  const opened = useRef<{ window: Window; attempt: string } | null>(null)
  const latest = useRef({ onGrant, onClosed })
  latest.current = { onGrant, onClosed }

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || !opened.current || event.source !== opened.current.window) return
      const { window: popup, attempt } = opened.current
      const message = event.data as { type?: string; attempt?: string } & ConnectionGrant | null
      if (message?.provider !== provider) return
      if (message.type === 'crrt:connect-ready' && message.attempt === attempt) popup.postMessage({ type: 'crrt:connect-request', attempt }, window.location.origin)
      if (message.type !== 'crrt:connect' || attemptId(message.state) !== attempt) return
      popup.close()
      opened.current = null
      latest.current.onGrant({ provider, code: message.code, state: message.state })
    }
    const timer = window.setInterval(() => {
      if (!opened.current?.window.closed) return
      opened.current = null
      latest.current.onClosed()
    }, 500)
    window.addEventListener('message', onMessage)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('message', onMessage)
    }
  }, [provider])

  /** Opens a new window every time, so settings pages never share one. Returns false when it could not open. */
  return (url: string | undefined, providerOrigin: string) => {
    opened.current = null
    if (!url || !url.startsWith(`${providerOrigin}/`)) return false
    const attempt = attemptId(new URL(url).searchParams.get('state') ?? '')
    const popup = attempt ? window.open(url, '_blank') : null
    if (!attempt || !popup) return false
    opened.current = { window: popup, attempt }
    return true
  }
}
