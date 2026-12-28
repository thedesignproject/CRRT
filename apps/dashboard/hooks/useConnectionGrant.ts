import { useEffect, useRef, type MutableRefObject } from 'react'
import type { ConnectionGrant, ExternalWorkProvider } from '../api'

/**
 * Receives the provider result from the popup this window opened. The connect page posts it from
 * the dashboard's own origin; the caller then finishes the connection with its signed-in session.
 */
export function useConnectionGrant(
  provider: ExternalWorkProvider,
  popup: MutableRefObject<Window | null>,
  onGrant: (grant: ConnectionGrant) => void,
) {
  const latest = useRef(onGrant)
  latest.current = onGrant
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || !popup.current || event.source !== popup.current) return
      const message = event.data as { type?: string } & ConnectionGrant | null
      if (message?.type !== 'crrt:connect' || message.provider !== provider) return
      popup.current.close()
      popup.current = null
      latest.current({ provider, code: message.code, state: message.state })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [provider, popup])
}
