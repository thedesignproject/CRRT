import type { WidgetLoginSession } from './widgetLogin'

// Only the origin-bound widget credential is persisted. Never store a dashboard
// or MCP credential on a host website. Storage failure keeps login memory-only.
export function widgetSessionKey(apiBase: string, projectKey: string) {
  return `crrt:widget-session:v1:${JSON.stringify([new URL(apiBase, typeof window === 'undefined' ? 'https://crrt.ai/' : window.location.href).href, projectKey])}`
}
export function readWidgetSession(key: string): WidgetLoginSession | null {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null || raw === EXPIRED_SESSION) return null
    const value = JSON.parse(raw)
    if (value && /^crrt_widget_[A-Za-z0-9_-]{43}$/.test(value.accessToken)
      && typeof value.displayName === 'string' && value.displayName
      && typeof value.expiresAt === 'string' && Date.parse(value.expiresAt) > Date.now()) return value
    expireWidgetSession(key)
  } catch { /* unavailable storage or corrupt data must not prevent sign-in */ }
  return null
}
/** The stored token, even after it expired. A sign-out leaves none. */
export function storedWidgetToken(key: string): string | undefined {
  try { return JSON.parse(localStorage.getItem(key)!)?.accessToken } catch { return undefined }
}
export function writeWidgetSession(key: string, value: WidgetLoginSession | null) {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value))
    else localStorage.removeItem(key)
  } catch { /* private/embedded browsers may deny persistence */ }
}
// Written just before removal, so other tabs can tell an expired or refused session from a sign-out.
export const EXPIRED_SESSION = '"expired"'
export function expireWidgetSession(key: string) {
  try {
    localStorage.setItem(key, EXPIRED_SESSION)
    localStorage.removeItem(key)
  } catch { /* private/embedded browsers may deny persistence */ }
}
export const WIDGET_SESSION_REJECTED = 'crrt:widget-session-rejected'
