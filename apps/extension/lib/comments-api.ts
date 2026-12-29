import { browser } from 'wxt/browser'
import type { SessionSummary } from './auth'
import type { WireComment } from '../../../src/components/FeedbackWidget/types'
import type { ExtensionProject } from './project-context'

export type ExtensionComment = {
  id: string
  projectId: string | null
  pageUrl: string
  pageHostname: string
  x: number
  y: number
  selector: string
  body: string
  visibility?: 'shared' | 'internal'
  reviewStatus?: 'open' | 'accepted' | 'rejected'
  editable?: boolean
  screenshotUrl: string | null
  authorName: string | null
  createdAt: string
  updatedAt: string
  targetType?: WireComment['targetType']
  anchor?: WireComment['anchor']
}

export type ExternalWorkDraft = {
  provider: 'github' | 'linear' | 'jira'
  connected: boolean
  destination: string | null
  /** Linear and Jira only. Sent back with the issue, so it cannot go to a destination that was not shown. */
  connection?: string
  existing: { issueNumber?: number; issueUrl?: string; externalUrl?: string; createdAt: string } | null
  draft: { title: string; body: string }
}

type AuthResponse = { ok: true; data: SessionSummary | null } | { ok: false; error: string }

export async function extensionSession() {
  const response = await browser.runtime.sendMessage({ type: 'auth:get' }) as AuthResponse
  if (!response?.ok) throw new Error(response?.error || 'CRRT authentication is unavailable')
  return response.data
}

export async function extensionOwner() {
  const response = await browser.runtime.sendMessage({ type: 'auth:owner' }) as { ok: true; data: string | null } | { ok: false; error: string }
  if (!response?.ok) throw new Error(response?.error || 'CRRT authentication is unavailable')
  return response.data
}

async function request<T>(path: string, init?: RequestInit, expectedAccessToken?: string): Promise<T> {
  const session = await extensionSession()
  if(expectedAccessToken !== undefined && session?.accessToken !== expectedAccessToken)throw new Error('Sign-in changed; import stopped. Your local feedback is retained.')
  return send<T>(session, path, init)
}

/** Ties a widget request to the person who opened it: once another account is signed in, nothing is sent. */
async function requestAs<T>(userId: string | undefined, path: string, init?: RequestInit): Promise<T> {
  const session = await extensionSession()
  if (session && userId !== undefined && session.userId !== userId) throw new Error('Your CRRT account changed. Nothing was sent.')
  return send<T>(session, path, init)
}

async function send<T>(session: SessionSummary | null, path: string, init?: RequestInit): Promise<T> {
  if (!session) throw new Error('Sign in to CRRT from the extension')
  const response = await fetch(`${import.meta.env.WXT_API_BASE.replace(/\/$/, '')}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.accessToken}`, ...init?.headers },
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: string }
    throw new Error(payload.error || `CRRT request failed (${response.status})`)
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>
}

export async function listExtensionProjects(userId?: string) {
  return requestAs<ExtensionProject[]>(userId, '/v1/projects')
}

export async function listPageComments(pageUrl: string, page = 1, projectId?: string, userId?: string) {
  const query = new URLSearchParams({ pageUrl, limit: '50', page: String(page), elementPointAnchors: '1' })
  if (projectId) query.set('projectId', projectId)
  return requestAs<{ items: ExtensionComment[]; total: number }>(userId, `/v1/extension/comments?${query}`)
}

export async function listProjectComments(projectId: string, page = 1, userId?: string) {
  const query = new URLSearchParams({ projectId, limit: '50', page: String(page), elementPointAnchors: '1' })
  return requestAs<{ items: ExtensionComment[]; total: number }>(userId, `/v1/extension/comments?${query}`)
}

export function createPageComment(input: { projectId?: string; pageUrl: string; selector: string; x: number; y: number; body: string; visibility?: 'shared' | 'internal'; targetType?: WireComment['targetType']; anchor?: WireComment['anchor']; screenshot: { base64: string; mimeType: string } | null }, userId?: string) {
  return requestAs<ExtensionComment>(userId, '/v1/extension/comments', { method: 'POST', body: JSON.stringify(input) })
}

export function updatePageComment(id: string, body: string, userId?: string) {
  return requestAs<ExtensionComment>(userId, `/v1/extension/comments/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ body }) })
}

export function deletePageComment(id: string, userId?: string) {
  return requestAs<void>(userId, `/v1/extension/comments/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function getExternalWorkDraft(commentId: string, provider: 'github' | 'linear' | 'jira' = 'github', userId?: string) {
  return requestAs<ExternalWorkDraft>(userId, `/v1/comments/${encodeURIComponent(commentId)}/external-work?provider=${provider}`)
}

export function sendExternalWork(commentId: string, provider: 'github' | 'linear' | 'jira', draft: { title: string; body: string }, userId?: string, connection?: string) {
  return requestAs<{ issueNumber?: number; issueUrl?: string; externalUrl?: string; createdAt: string; created: boolean }>(
    userId,
    `/v1/comments/${encodeURIComponent(commentId)}/external-work`,
    { method: 'POST', body: JSON.stringify({ provider, draft, connection }) },
  )
}

// The API binds the import to the bearer owner, never a client-supplied owner id.
export function importLocalProject(projectId: string, name: string, comments: WireComment[], expectedAccessToken:string, signal?:AbortSignal) {
  return request<{ projectId: string; imported: number }>('/v1/extension/import', {
    method: 'POST', body: JSON.stringify({ projectId, name, comments }),signal,
  },expectedAccessToken)
}
