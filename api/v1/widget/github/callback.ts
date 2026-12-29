import type { VercelRequest, VercelResponse } from '@vercel/node'
import { redirectToConnectPage } from '../../../_lib/connect-page.js'
import {
  isGitHubAppState,
  verifyGitHubAppReuseAuthState,
  verifyGitHubAppSetupAuthState,
} from '../../../_lib/github-app.js'
import { getRepoConfig } from '../../../_lib/store.js'
import {
  assertGitHubRepoAccess,
  createWidgetAuthToken,
  exchangeGitHubCode,
  getGitHubUser,
  verifyWidgetGithubState,
  widgetCallbackHtml,
} from '../../../_lib/widget-github-auth.js'
import { isWidgetGithubOriginAllowed } from '../../../_lib/widget-github-origin.js'
import { widgetOrigin } from '../../../../src/lib/widgetAuthContract.js'
import { getStringQuery, handleOptions, jsonError, methodNotAllowed } from '../../../_lib/http.js'

function html(res: VercelResponse, body: string) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  return res.status(200).send(body)
}

async function checkWidgetCallbackOrigin(req: VercelRequest, res: VercelResponse, projectKey: string, origin: string) {
  try {
    if (await isWidgetGithubOriginAllowed(projectKey, origin)) return true
  } catch {
    console.error('Widget GitHub callback origin lookup failed')
    jsonError(req, res, 500, 'Internal server error')
    return false
  }
  jsonError(req, res, 403, 'Website is not allowed for this project')
  return false
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (handleOptions(req, res, ['GET', 'OPTIONS'])) return
  if (req.method !== 'GET') return methodNotAllowed(req, res, ['GET', 'OPTIONS'])

  const code = getStringQuery(req.query.code)
  const state = getStringQuery(req.query.state)
  // Repository connections finish in the dashboard, which can check who is signed in.
  if (state && isGitHubAppState(state)) {
    const verified = verifyGitHubAppSetupAuthState(state) ?? verifyGitHubAppReuseAuthState(state)
    return redirectToConnectPage(res, verified?.returnUrl, { provider: 'github', code, state })
  }
  if (!code || !state) return jsonError(req, res, 400, 'Missing code or state')

  const verifiedState = verifyWidgetGithubState(state)
  if (!verifiedState) return jsonError(req, res, 400, 'Invalid or expired state')
  const origin = widgetOrigin(verifiedState.origin)
  if (!origin) return jsonError(req, res, 400, 'Invalid widget origin')
  if (!await checkWidgetCallbackOrigin(req, res, verifiedState.projectKey, origin)) return

  try {
    const config = await getRepoConfig(verifiedState.projectKey)
    if (!config?.githubOwner || !config.githubRepo) {
      return html(res, widgetCallbackHtml(origin, {
        type: 'crrt:github-auth',
        ok: false,
        error: 'repo_not_configured',
      }))
    }

    const accessToken = await exchangeGitHubCode(code)
    await assertGitHubRepoAccess(accessToken, config.githubOwner, config.githubRepo)
    const user = await getGitHubUser(accessToken)
    if (!await checkWidgetCallbackOrigin(req, res, verifiedState.projectKey, origin)) return
    const token = createWidgetAuthToken({
      projectKey: verifiedState.projectKey,
      githubUserId: user.id,
      githubLogin: user.login,
      githubOwner: config.githubOwner,
      githubRepo: config.githubRepo,
    })

    return html(res, widgetCallbackHtml(origin, {
      type: 'crrt:github-auth',
      ok: true,
      token,
      githubLogin: user.login,
    }))
  } catch (error) {
    const known = error instanceof Error && [
      'github_code_exchange_failed',
      'github_user_lookup_failed',
      'github_repo_inaccessible',
      'github_repo_lookup_failed',
    ].includes(error.message)
    if (!known) console.error('GitHub OAuth callback failed')
    return html(res, widgetCallbackHtml(origin, {
      type: 'crrt:github-auth',
      ok: false,
      error: known && error instanceof Error ? error.message : 'github_auth_failed',
    }))
  }
}
