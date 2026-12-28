import type { VercelRequest, VercelResponse } from '@vercel/node'
import { redirectToConnectPage } from '../../_lib/connect-page.js'
import {
  createGitHubAppSetupAuthState,
  verifyGitHubAppInstallState,
} from '../../_lib/github-app.js'
import { getStringQuery, handleOptions, jsonError, methodNotAllowed, setCors } from '../../_lib/http.js'
import { buildGitHubAuthorizeUrl } from '../../_lib/widget-github-auth.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (handleOptions(req, res, ['GET', 'OPTIONS'])) return
  if (req.method !== 'GET') return methodNotAllowed(req, res, ['GET', 'OPTIONS'])

  const installationId = getStringQuery(req.query.installation_id)
  const installState = getStringQuery(req.query.state)
  if (!installationId) return jsonError(req, res, 400, 'Missing installationId')
  if (!installState) return jsonError(req, res, 400, 'Missing installState')

  try {
    const verifiedState = verifyGitHubAppInstallState(installState)
    if (!verifiedState) {
      return redirectToConnectPage(res, undefined, { provider: 'github' })
    }

    const setupAuthState = createGitHubAppSetupAuthState({
      projectKey: verifiedState.projectKey,
      userId: verifiedState.userId,
      returnUrl: verifiedState.returnUrl,
      installationId,
      // Same attempt: the settings page that opened the install recognizes its result by this.
      nonce: verifiedState.nonce,
      ...(verifiedState.mcpFlow ? { mcpFlow: verifiedState.mcpFlow } : {}),
    })
    const authorizeUrl = buildGitHubAuthorizeUrl(setupAuthState)
    setCors(req, res, ['GET', 'OPTIONS'])
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Location', authorizeUrl)
    return res.status(302).end()
  } catch (error) {
    console.error('GitHub setup redirect failed')
    return jsonError(req, res, 500, 'Internal server error')
  }
}
