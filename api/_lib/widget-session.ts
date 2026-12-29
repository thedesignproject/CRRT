import type { VercelRequest } from '@vercel/node'
import { createProof, hashProof, pkceChallenge } from './extension-auth-contracts.js'
import { getServiceSupabase } from './supabase.js'
import { getProject } from './store.js'
import { isHostnameAllowed } from './origins.js'
import { parseWidgetAuthRequest, WIDGET_PROOF, widgetOrigin, type WidgetAuthRequest } from '../../src/lib/widgetAuthContract.js'

export class WidgetSessionError extends Error {
  constructor(public status: number, message: string) { super(message) }
}
export type WidgetSession = { user_id: string; project_key: string; origin: string; display_name: string; expires_at: string }

export async function assertWidgetProject(projectKey: string, origin: string) {
  const project = await getProject(projectKey)
  if (!project || !isHostnameAllowed(new URL(origin).hostname, project.allowedOrigins)) {
    throw new WidgetSessionError(403, 'Website is not allowed for this project')
  }
}

export async function createWidgetHandoff(input: Partial<WidgetAuthRequest>, user: { userId: string; email: string }, connectionId: string | null = null) {
  const request = parseWidgetAuthRequest(input)
  if (!request) throw new WidgetSessionError(400, 'Invalid widget sign-in request')
  await assertWidgetProject(request.projectKey, request.origin)
  const code = createProof()
  const now = Date.now()
  const db = getServiceSupabase()
  const cleanup = await db.from('widget_auth_sessions').delete().lt('expires_at', new Date(now).toISOString())
  if (cleanup.error) throw new Error('Widget session cleanup failed')
  const { error } = await db.from('widget_auth_sessions').insert({
    code_hash: hashProof(code), state_hash: hashProof(request.state), pkce_challenge: request.codeChallenge,
    user_id: user.userId, project_key: request.projectKey, origin: request.origin, storybook_connection_id: connectionId,
    display_name: user.email.split('@')[0],
    handoff_expires_at: new Date(now + 5 * 60_000).toISOString(),
    // Website sessions survive reloads for two days; Storybook retains its shorter boundary.
    expires_at: new Date(now + (connectionId === null ? 2 * 24 : 1) * 60 * 60_000).toISOString(),
  })
  if (error) throw new Error('Widget handoff creation failed')
  return { code, state: request.state }
}

export async function exchangeWidgetHandoff(input: Record<string, unknown>, origin: unknown, connectionId: string | null = null) {
  const { code, state, verifier, projectKey } = input
  if (!widgetOrigin(origin) || typeof projectKey !== 'string' || !projectKey
    || typeof code !== 'string' || !WIDGET_PROOF.test(code)
    || typeof state !== 'string' || !WIDGET_PROOF.test(state)
    || typeof verifier !== 'string' || !WIDGET_PROOF.test(verifier)) {
    throw new WidgetSessionError(400, 'Invalid widget exchange')
  }
  await assertWidgetProject(projectKey, origin as string)
  const token = `crrt_widget_${createProof()}`
  const { data, error } = await getServiceSupabase().rpc('exchange_widget_handoff', {
    p_code_hash: hashProof(code),
    p_state_hash: hashProof(state),
    p_pkce_challenge: pkceChallenge(verifier),
    p_project: projectKey,
    p_origin: origin,
    p_connection: connectionId,
    p_token_hash: hashProof(token),
  }).maybeSingle<WidgetSession>()
  if (error) throw new Error('Widget exchange failed')
  if (!data) throw new WidgetSessionError(400, 'Invalid or expired widget sign-in')
  // Lets the widget recognise the same person after a new sign-in, without giving the website their account ID.
  return { accessToken: token, displayName: data.display_name, expiresAt: data.expires_at, personId: hashProof(`${data.project_key}:${data.user_id}`) }
}

function requestOrigin(req: VercelRequest): string | null {
  if (req.headers.origin !== undefined) return widgetOrigin(req.headers.origin)
  // Same-origin GETs can omit Origin. Referer is checked against the same
  // exact credential origin; it is never used as authentication on its own.
  if (typeof req.headers.referer !== 'string') return null
  try { return widgetOrigin(new URL(req.headers.referer).origin) } catch { return null }
}

function widgetCredential(req: VercelRequest) {
  const authorization = req.headers.authorization
  const origin = requestOrigin(req)
  if (typeof authorization !== 'string' || !/^Bearer crrt_widget_[A-Za-z0-9_-]{43}$/.test(authorization)
    || !origin) throw new WidgetSessionError(401, 'Sign in to CRRT again')
  return { tokenHash: hashProof(authorization.slice(7)), origin }
}

export async function requireWidgetSession(req: VercelRequest, connectionId: string | null = null): Promise<WidgetSession> {
  const { tokenHash, origin } = widgetCredential(req)
  const { data, error } = await getServiceSupabase().rpc('read_widget_session', {
    p_token_hash: tokenHash,
    p_origin: origin,
    p_connection: connectionId,
  }).maybeSingle<WidgetSession>()
  if (error) throw new Error('Widget session lookup failed')
  if (!data) throw new WidgetSessionError(401, 'Sign in to CRRT again')
  await assertWidgetProject(data.project_key, data.origin)
  return data
}

export async function revokeWidgetSession(req: VercelRequest, connectionId: string | null = null) {
  const { tokenHash, origin } = widgetCredential(req)
  const db = getServiceSupabase()
  // Website logout keeps its live-session and project checks. A Storybook session
  // can be surrendered even after the connection or project access changes.
  if (connectionId === null) {
    // Read the table, not read_widget_session: inactive accounts must still be able to sign out.
    const lookup = await db.from('widget_auth_sessions').select('project_key').eq('token_hash', tokenHash)
      .eq('origin', origin).is('storybook_connection_id', null).gt('expires_at', new Date().toISOString()).maybeSingle()
    if (lookup.error) throw new Error('Widget session lookup failed')
    if (!lookup.data) throw new WidgetSessionError(401, 'Sign in to CRRT again')
    await assertWidgetProject(lookup.data.project_key, origin)
  }
  const query = db.from('widget_auth_sessions').delete().eq('token_hash', tokenHash).eq('origin', origin)
  const { error } = await (connectionId === null
    ? query.is('storybook_connection_id', null)
    : query.eq('storybook_connection_id', connectionId))
  if (error) throw new Error('Widget sign-out failed')
}

export function assertWidgetPage(session: WidgetSession, projectKey: string, pageUrl: string) {
  let origin: string
  try { origin = new URL(pageUrl).origin } catch { throw new WidgetSessionError(400, 'Invalid page URL') }
  if (session.project_key !== projectKey || session.origin !== origin) {
    throw new WidgetSessionError(403, 'Widget session does not allow this project or page')
  }
}
