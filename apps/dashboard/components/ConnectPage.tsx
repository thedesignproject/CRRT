import { useEffect, useRef, useState } from 'react'
import { Button } from '@crrt/ui/components/button'
import { finishConnection, reviewConnection, type ConnectionReview, type FinishedConnection } from '../api'
import { attemptId } from '../hooks/useConnectionPopup'
import { connectionRefusal, heldConnection, leaveRefusedConnection, takeConnection } from '../lib/connection-link'
import { route } from '../lib/routes'
import { GitHubRepositorySettings } from './GitHubRepositorySettings'
import { LoginPage } from './LoginPage'
import { Spinner } from './primitives'

const PROVIDERS = { github: 'GitHub', linear: 'Linear', jira: 'Jira' }
// How long the dashboard that opened this window has to ask for the result, and then to receive it.
const HANDOFF_MS = 1500

/**
 * Where GitHub, Linear and Jira send the browser back. A popup opened by the dashboard hands its
 * result over; any other window asks the signed-in user to confirm what is being connected.
 */
export function ConnectPage({ apiBase, accessToken, email }: { apiBase: string; accessToken: string | null; email?: string }) {
  const [provider] = useState(() => heldConnection()?.provider)
  const [handingOff, setHandingOff] = useState(() => Boolean(provider && window.opener))
  const [review, setReview] = useState<ConnectionReview | null>(null)
  const [busy, setBusy] = useState(false)
  const [finished, setFinished] = useState<FinishedConnection | null>(null)
  const [error, setError] = useState(provider ? '' : connectionRefusal() ?? 'This connection was cancelled, or its link was already used. If you just signed in from an email, check the tab where you started. Otherwise start again from CRRT or your agent.')

  useEffect(() => {
    if (!handingOff) return
    const opener = window.opener as Window
    const attempt = attemptId(heldConnection()!.state)
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== opener) return
      const message = event.data as { type?: string; attempt?: string } | null
      if (message?.type !== 'crrt:connect-request' || message.attempt !== attempt) return
      // Whoever takes the result finishes it: after this, no review can start here.
      const grant = takeConnection()
      if (!grant) return
      opener.postMessage({ type: 'crrt:connect', ...grant }, window.location.origin)
      // The dashboard closes this window when it receives the result. Give it the full time again.
      window.clearTimeout(timer)
      // Loading the page again here would stop the dashboard from recognizing this window.
      timer = window.setTimeout(() => setError('This connection may not have finished. Check Project settings in CRRT, and start again if it is not connected there.'), HANDOFF_MS)
    }
    let timer = window.setTimeout(() => {
      // Stop here rather than in the cleanup, which can run later: from now on the review owns the result.
      window.removeEventListener('message', onMessage)
      setHandingOff(false)
    }, HANDOFF_MS)
    window.addEventListener('message', onMessage)
    opener.postMessage({ type: 'crrt:connect-ready', provider, attempt }, window.location.origin)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('message', onMessage)
    }
  }, [handingOff, provider])

  useEffect(() => {
    if (handingOff || !accessToken) return
    // Taking it means a refreshed session does not ask again, and a refusal leaves nothing behind.
    const grant = takeConnection()
    if (grant) reviewConnection(apiBase, accessToken, grant).then(setReview, (cause: Error & { status?: number }) => {
      const message = cause.status ? cause.message : 'CRRT could not be reached, so nothing was connected. Start again from CRRT or your agent.'
      setError(message)
      leaveRefusedConnection(message)
    })
  }, [apiBase, accessToken, handingOff])

  if (provider && !handingOff && !accessToken) return <LoginPage continuationPath={route('/connect')} />

  async function confirm(token: string, { confirmation }: ConnectionReview) {
    setBusy(true); setError('')
    try {
      setFinished(await finishConnection(apiBase, token, { confirmation }))
    } catch (cause) {
      const { message, status } = cause as Error & { status?: number }
      setError(status ? message : 'CRRT could not be reached. Try again.')
      // Refused for good. Anything else, such as a lost connection, can be tried again.
      if (status && status >= 400 && status < 500 && status !== 401) { setReview(null); leaveRefusedConnection(message) }
    } finally {
      setBusy(false)
    }
  }

  const name = provider && PROVIDERS[provider]
  if (finished?.installationToken && review && accessToken) return <main className="mx-auto max-w-lg px-6 py-12 text-foreground">
    <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.025em]">Choose a repository for {review.projectName}</h1>
    <GitHubRepositorySettings apiBase={apiBase} accessToken={accessToken} projectKey={review.projectKey} finished={finished} />
    <p className="mt-4 text-sm leading-6 text-muted-foreground">If Project settings is open in another tab, reload it afterwards to see the repository.</p>
  </main>
  return <main className="mx-auto max-w-lg space-y-5 px-6 py-12 text-foreground">
    <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.025em]">{finished ? `${name} connected` : review || !error ? `Connect ${name}` : 'Connection not finished'}</h1>
    {!review && !error && <div role="status" aria-label="Checking the connection"><Spinner size={20} /></div>}
    {error && <p role="alert" className="text-sm leading-6 text-status-rejected">{error}</p>}
    {finished && <p role="status" className="text-sm leading-6 text-muted-foreground">
      {provider === 'github'
        ? 'Return to your agent to choose a repository.'
        : 'Return to your agent or to CRRT. If Project settings is already open, reload it to see the change.'}
    </p>}
    {review && accessToken && !finished && <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 break-words border-y border-border py-4 text-sm">
        <dt className="text-muted-foreground">{name} account</dt>
        <dd className="min-w-0">{review.account}{review.repositoryCount !== undefined && ` (${review.repositoryCount} ${review.repositoryCount === 1 ? 'repository' : 'repositories'})`}</dd>
        <dt className="text-muted-foreground">CRRT project</dt>
        <dd className="min-w-0">{review.projectName}</dd>
        <dt className="text-muted-foreground">Signed in as</dt>
        <dd className="min-w-0">{email}</dd>
      </dl>
      <p className="text-sm leading-6 text-muted-foreground">Only continue if you started this from CRRT or your own agent. Otherwise close this page and nothing will be connected.</p>
      <Button size="lg" disabled={busy} onClick={() => void confirm(accessToken, review)}>{busy ? 'Connecting…' : `Connect ${name}`}</Button>
    </>}
  </main>
}
