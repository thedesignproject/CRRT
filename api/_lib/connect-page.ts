import type { VercelResponse } from '@vercel/node'
import { documentDashboardUrl } from '../../server/mcp/document-unlock.js'

/** Dashboard page that finishes provider connections. Built from server config, never from the request. */
export function connectPageUrl() {
  return documentDashboardUrl('./connect').href
}

export function redirectToConnectPage(
  res: VercelResponse,
  returnUrl: string | undefined,
  input: { provider: 'github' | 'linear' | 'jira'; code?: string; state?: string },
) {
  const url = new URL(returnUrl ?? connectPageUrl())
  url.searchParams.set('provider', input.provider)
  // Not "code" and "state": the dashboard's sign-in client reads those from its own URL.
  if (input.code) url.searchParams.set('connectCode', input.code)
  if (input.state) url.searchParams.set('connectState', input.state)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Location', url.href)
  return res.status(302).end()
}
