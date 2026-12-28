import { useEffect, useRef, useState } from 'react'
import { Button } from '@crrt/ui/components/button'
import { finishConnection, reviewConnection, type ConnectionGrant, type ConnectionReview } from '../api'
import { route } from '../lib/routes'
import { LoginPage } from './LoginPage'
import { Spinner } from './primitives'

const PROVIDERS = new Map([['github', 'GitHub'], ['linear', 'Linear'], ['jira', 'Jira']])
// The dashboard closes this window as soon as it accepts the result.
const HANDOFF_MS = 1500

function readGrant(search: string): ConnectionGrant | null {
  const params = new URLSearchParams(search)
  const provider = params.get('provider') ?? '', code = params.get('connectCode'), state = params.get('connectState')
  return PROVIDERS.has(provider) && code && state ? { provider: provider as ConnectionGrant['provider'], code, state } : null
}

/**
 * Where GitHub, Linear and Jira send the browser back. A popup opened by the dashboard hands its
 * result over; any other window asks the signed-in user to confirm what is being connected.
 */
export function ConnectPage({ apiBase, accessToken, email }: { apiBase: string; accessToken: string | null; email?: string }) {
  const [grant] = useState(() => readGrant(window.location.search))
  const [handingOff, setHandingOff] = useState(() => Boolean(grant && window.opener))
  const [review, setReview] = useState<ConnectionReview | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState(grant ? '' : 'This connection was cancelled or its link is no longer valid. Start again from CRRT or your agent.')
  const requested = useRef(false)

  useEffect(() => {
    if (!handingOff) return
    window.opener.postMessage({ type: 'crrt:connect', ...grant }, window.location.origin)
    const timer = window.setTimeout(() => setHandingOff(false), HANDOFF_MS)
    return () => window.clearTimeout(timer)
  }, [handingOff, grant])

  useEffect(() => {
    // Provider codes work once, so a refreshed session must not ask again.
    if (!grant || handingOff || !accessToken || requested.current) return
    requested.current = true
    reviewConnection(apiBase, accessToken, grant).then(setReview, (cause: Error) => setError(cause.message))
  }, [apiBase, accessToken, grant, handingOff])

  if (grant && !handingOff && !accessToken) return <LoginPage continuationPath={`${route('/connect')}${window.location.search}`} />

  async function confirm(token: string, confirmation: string) {
    setBusy(true); setError('')
    try {
      await finishConnection(apiBase, token, { confirmation })
      setDone(true)
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const name = grant ? PROVIDERS.get(grant.provider) : null
  return <main className="mx-auto max-w-lg space-y-5 px-6 py-12 text-foreground">
    <h1 className="text-2xl font-semibold tracking-tight">{done ? `${name} connected` : review || !error ? `Connect ${name}` : 'Connection not finished'}</h1>
    {!review && !error && <div role="status" aria-label="Checking the connection"><Spinner size={20} /></div>}
    {error && <p role="alert" className="text-sm leading-6 text-status-rejected">{error}</p>}
    {done && <p role="status" className="text-sm leading-6 text-muted-foreground">
      {grant?.provider === 'github'
        ? 'Return to your agent, or to Project settings in CRRT, to choose a repository.'
        : 'Return to your agent or to CRRT. You can close this page.'}
    </p>}
    {review && accessToken && !done && <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 break-words border-y border-border py-4 text-sm">
        <dt className="text-muted-foreground">{name} account</dt>
        <dd className="min-w-0">{review.account}{review.repositoryCount !== undefined && ` (${review.repositoryCount} ${review.repositoryCount === 1 ? 'repository' : 'repositories'})`}</dd>
        <dt className="text-muted-foreground">CRRT project</dt>
        <dd className="min-w-0">{review.projectName}</dd>
        <dt className="text-muted-foreground">Signed in as</dt>
        <dd className="min-w-0">{email}</dd>
      </dl>
      <p className="text-sm leading-6 text-muted-foreground">Only continue if you started this from CRRT or your own agent. Otherwise close this page and nothing will be connected.</p>
      <Button size="lg" disabled={busy} onClick={() => void confirm(accessToken, review.confirmation)}>{busy ? 'Connecting…' : `Connect ${name}`}</Button>
    </>}
  </main>
}
