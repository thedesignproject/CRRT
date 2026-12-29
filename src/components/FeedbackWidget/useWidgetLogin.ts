import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { WidgetRequestError, startWidgetLogin, widgetComments, widgetRequest, type WidgetLoginSession } from '../../lib/widgetLogin'

import { EXPIRED_SESSION, expireWidgetSession, readWidgetSession, storedWidgetToken, writeWidgetSession, widgetSessionKey, WIDGET_SESSION_REJECTED } from '../../lib/widgetSessionStorage'

const account = (session: WidgetLoginSession) => session.personId ?? session.accessToken

export function useWidgetLogin(apiBase: string, projectKey: string) {
  const key = widgetSessionKey(apiBase, projectKey)
  const [stored, setStored] = useState<{ key: string; value: WidgetLoginSession | null; person: number; last?: string }>({ key, value: null, person: 0 })
  const latest = useRef(stored)
  const session = stored.key === key ? stored.value : null
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef<AbortController | null>(null)
  /** `person` moves on a sign-out or another account, not when a guest signs in here or a session is refused. */
  function change(value: WidgetLoginSession | null, person = latest.current.person) {
    // `last` still says whose draft this is after their session was refused.
    const last = value ? account(value) : latest.current.key === key && latest.current.person === person ? latest.current.last : undefined
    latest.current = { key, value, person, last }
    setStored(latest.current)
  }
  // Runs before paint when <Activity> shows the widget again, because another tab may have changed the account meanwhile.
  // A session that only expired is still stored, so it stays the same person.
  useLayoutEffect(() => {
    const samePerson = storedWidgetToken(key) === latest.current.value?.accessToken
    change(readWidgetSession(key), latest.current.person + Number(!samePerson))
    setBusy(false)
    setError('')
    function restore(event: StorageEvent) {
      if (event.key !== key && event.key !== null) return
      const { value: previous, person } = latest.current
      const value = readWidgetSession(key)
      const expired = event.newValue === EXPIRED_SESSION || event.oldValue === EXPIRED_SESSION
      const samePerson = value ? value.accessToken === previous?.accessToken : expired || (!previous && event.key === null)
      if (samePerson) { change(value); return }
      cancel()
      setError('')
      change(value, person + 1)
    }
    function rejected(event: Event) {
      const detail = (event as CustomEvent<{ apiBase: string; token: string }>).detail
      if (detail.apiBase !== apiBase || latest.current.value?.accessToken !== detail.token) return
      if (readWidgetSession(key)?.accessToken === detail.token) expireWidgetSession(key)
      change(null)
    }
    window.addEventListener('storage', restore)
    window.addEventListener(WIDGET_SESSION_REJECTED, rejected)
    return () => {
      window.removeEventListener('storage', restore)
      window.removeEventListener(WIDGET_SESSION_REJECTED, rejected)
    }
  }, [apiBase, projectKey])
  useEffect(() => () => { attempt.current?.abort(); attempt.current = null }, [apiBase, projectKey])
  async function login(onSuccess?: (session: WidgetLoginSession) => void) {
    if (attempt.current) return
    const controller = new AbortController()
    attempt.current = controller
    setBusy(true); setError('')
    try {
      const next = await startWidgetLogin(apiBase, projectKey, controller.signal)
      if (!controller.signal.aborted) {
        onSuccess?.(next)
        writeWidgetSession(key, next)
        const { last, person } = latest.current
        change(next, !last || last === account(next) ? person : person + 1)
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError((cause as Error).message)
    } finally {
      if (attempt.current === controller) { attempt.current = null; setBusy(false) }
    }
  }
  function cancel() { attempt.current?.abort(); attempt.current = null; setBusy(false) }
  async function logout() {
    if (!session) return
    const { person } = latest.current
    const replaced = () => latest.current.key !== key || latest.current.person !== person
      || (latest.current.value ?? session).accessToken !== session.accessToken
    try {
      // An expired credential is already unusable and needs no revocation.
      if (Date.parse(session.expiresAt) > Date.now()) await widgetRequest(apiBase, '/v1/widget/auth/exchange', session, { method: 'DELETE' })
    } catch (cause) {
      // A revoked or expired token is already signed out, including a retry after a lost response.
      if (!(cause instanceof WidgetRequestError && cause.status === 401)) {
        if (!replaced()) setError((cause as Error).message)
        return
      }
    }
    if ((readWidgetSession(key) ?? session).accessToken === session.accessToken) {
      // Write before removing: a tab that already dropped this session as refused still has to hear the sign-out.
      writeWidgetSession(key, session)
      writeWidgetSession(key, null)
    }
    if (!replaced()) { change(null, person + 1); setError('') }
  }
  const comments = useMemo(() => session ? widgetComments(apiBase, projectKey, session) : undefined, [apiBase, projectKey, session])
  return { session, person: stored.person, comments, busy, error, login, logout, cancel }
}
