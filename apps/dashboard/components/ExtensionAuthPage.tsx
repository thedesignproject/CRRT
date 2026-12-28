import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createExtensionAuthHandoff } from '../api'
import { extensionAuthContinuation, parseExtensionAuthRequest, validateExtensionAuthRedirect } from '../lib/extension-auth'
import { asset } from '../lib/routes'
import { LoginPage } from './LoginPage'
import { Spinner } from './primitives'

export function ExtensionAuthPage({ apiBase, accessToken, userId }: { apiBase: string; accessToken: string | null; userId: string | null }) {
  const search = window.location.search
  // A handoff belongs to the person: a new token keeps one that is open or answered, and only repeats a failed one.
  const scope = useMemo(
    () => ({ apiBase, userId, search, request: parseExtensionAuthRequest(search) }),
    [apiBase, userId, search],
  )
  const inFlight = useRef<{ scope: typeof scope; token: string; status: 'open' | 'answered' | 'failed'; pending: Promise<string> } | null>(null)
  const [failure, setFailure] = useState<{ scope: typeof scope; message: string } | null>(null)
  const parsed = scope.request

  useLayoutEffect(() => {
    const { apiBase, request, search } = scope
    if (!accessToken || !request) {
      inFlight.current = null
      return
    }

    let active = true
    const isCurrent = () => active && window.location.search === search
    const connect = () => {
      let handoff = inFlight.current
      if (handoff?.scope !== scope || handoff.status === 'failed') {
        setFailure(null)
        const pending = createExtensionAuthHandoff(apiBase, accessToken, {
          state: request.state,
          codeChallenge: request.codeChallenge,
          redirectUri: request.redirectUri,
        }).then(({ redirectUrl }) => {
          const safeRedirect = validateExtensionAuthRedirect(redirectUrl, request)
          if (!safeRedirect) throw new Error('CRRT returned an invalid extension callback')
          return safeRedirect
        })
        handoff = { scope, token: accessToken, status: 'open', pending }
        inFlight.current = handoff
      }

      const current = handoff
      current.pending.then((redirectUrl) => {
        if (!isCurrent() || current.status === 'answered') return
        current.status = 'answered'
        window.location.replace(redirectUrl)
      }, (cause) => {
        current.status = 'failed'
        if (!isCurrent()) return
        // The token was renewed while this one was failing, so the new token gets its own try.
        if (current.token !== accessToken) connect()
        else setFailure({ scope, message: cause instanceof Error ? cause.message : 'Could not connect the extension' })
      })
    }
    connect()
    return () => { active = false }
  }, [scope, accessToken])

  if (!parsed) return <ExtensionAuthStatus title="This sign-in link is invalid" detail="Return to the CRRT extension and start again." />
  if (!accessToken) return <LoginPage initialMode={parsed.intent} continuationPath={extensionAuthContinuation()} />
  if (failure?.scope === scope) return <ExtensionAuthStatus title="Could not connect CRRT" detail={failure.message} />
  return <ExtensionAuthStatus title="Connecting the extension" detail="Keep this window open. You’ll return to Chrome automatically." loading />
}

function ExtensionAuthStatus({ title, detail, loading = false }: { title: string; detail: string; loading?: boolean }) {
  return (
    <main className="scanlines" style={{ minHeight: '100svh', background: 'var(--background)', display: 'grid', placeItems: 'center', padding: 24 }}>
      <section style={{ width: 'min(100%, 420px)', textAlign: 'center' }}>
        <img src={asset('crrt-isologo.png')} alt="" width={48} height={48} style={{ imageRendering: 'pixelated', margin: '0 auto 28px' }} />
        <h1 style={{ margin: '0 0 12px', fontFamily: 'var(--crrt-font-mono)', fontSize: 'clamp(25px, 7vw, 34px)', color: 'var(--foreground)' }}>{title}</h1>
        <p style={{ margin: 0, fontFamily: 'var(--crrt-font-body)', fontSize: 15, lineHeight: 1.6, color: 'var(--muted-foreground)' }}>{detail}</p>
        {loading && <div aria-label="Connecting" style={{ display: 'flex', justifyContent: 'center', marginTop: 28 }}><Spinner size={20} /></div>}
      </section>
    </main>
  )
}
