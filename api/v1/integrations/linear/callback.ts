import type { VercelRequest, VercelResponse } from '@vercel/node'
import { redirectToConnectPage } from '../../../_lib/connect-page.js'
import { verifyLinearOAuthState } from '../../../_lib/linear.js'
import { getStringQuery, methodNotAllowed } from '../../../_lib/http.js'

// This request carries no CRRT sign-in, so it only hands the result to the dashboard,
// which finishes through /v1/integrations/complete.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return methodNotAllowed(req, res, ['GET'])
  const code = getStringQuery(req.query.code)
  const state = getStringQuery(req.query.state)
  return redirectToConnectPage(res, verifyLinearOAuthState(state ?? '')?.returnUrl, { provider: 'linear', code, state })
}
