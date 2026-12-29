import type { ConnectionGrant } from '../api'
import { relPath, route } from './routes'

// Held in memory only: closing or reloading this tab forgets it.
let held: ConnectionGrant | null = null
let refusal: string | null = null
const REFUSAL_KEY = 'crrt:connect-refusal'

/** Moves a provider result out of the address. Runs on import, before sign-in and analytics start. */
export function readConnectionLink() {
  held = null
  if (relPath(window.location.pathname) !== '/connect') return
  const params = new URLSearchParams(window.location.search)
  if (window.location.search) window.history.replaceState(null, '', window.location.pathname)
  refusal = window.sessionStorage.getItem(REFUSAL_KEY)
  window.sessionStorage.removeItem(REFUSAL_KEY)
  const provider = params.get('provider'), code = params.get('connectCode'), state = params.get('connectState')
  if ((provider === 'github' || provider === 'linear' || provider === 'jira') && code && state) held = { provider, code, state }
}

export const heldConnection = () => held

/** The result works once, so it is forgotten as soon as it is used. */
export function takeConnection() {
  const grant = held
  held = null
  return grant
}

/** Loads the page again to show a refusal: browsers record the address a page was first opened with. */
export function leaveRefusedConnection(message: string) {
  window.sessionStorage.setItem(REFUSAL_KEY, message)
  window.location.replace(route('/connect'))
}

export const connectionRefusal = () => refusal

/** Returns to the connect page after a password reset. The link itself is never part of the address. */
export function connectRecoveryDestination(search: string) {
  return new URLSearchParams(search).get('continue') === route('/connect') ? route('/connect') : null
}

readConnectionLink()
