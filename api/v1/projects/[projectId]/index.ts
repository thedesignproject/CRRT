import { protectProjectScreenshots } from '../../../_lib/private-project.js'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { requireUser } from '../../../_lib/auth.js'
import { isCloud } from '../../../_lib/billing/plans.js'
import { normalizeAllowedDomain } from '../../../_lib/origins.js'
import { deleteOwnedProject, getProjectMember, updateProject } from '../../../_lib/store.js'
import { getStringQuery, handleOptions, jsonError, methodNotAllowed, setCors } from '../../../_lib/http.js'

const MAX_ALLOWED_ORIGINS = 50

function parseAllowedOrigins(value: unknown): { domains: string[] } | { error: string } {
  if (!Array.isArray(value)) return { error: 'allowedOrigins must be an array of domains' }
  if (value.length > MAX_ALLOWED_ORIGINS) return { error: `allowedOrigins is limited to ${MAX_ALLOWED_ORIGINS} domains` }

  const domains = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') return { error: 'allowedOrigins entries must be strings' }
    const domain = normalizeAllowedDomain(entry)
    if (!domain) return { error: `allowedOrigins contains an invalid domain: "${entry.trim()}"` }
    domains.add(domain)
  }
  return { domains: [...domains] }
}

const METHODS = ['PATCH', 'DELETE', 'OPTIONS']

// Owner only. Removes the project with its feedback, members, invites, shares,
// integrations and Storybook connections in one transaction.
async function deleteProject(req: VercelRequest, res: VercelResponse, projectKey: string, userId: string) {
  try {
    const status = await deleteOwnedProject(projectKey, userId)
    if (status === 'not_found') return jsonError(req, res, 404, 'Project not found')
    if (status === 'forbidden') return jsonError(req, res, 403, 'Only the project owner can delete it')
    setCors(req, res, METHODS)
    return res.status(204).end()
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (code === 'tracker_dispatch_in_progress') return jsonError(req, res, 409, 'A tracker export is pending. Resolve it before deleting the project.', error)
    const documents = Number(code.match(/^project_has_documents:(\d+)$/)?.[1])
    if (documents) return jsonError(req, res, 409, `${documents === 1
      ? 'This project has 1 document whose creator is no longer an admin or member. Move it to another project or delete it first.'
      : `This project has ${documents} documents whose creators are no longer admins or members. Move them to another project or delete them first.`} Archived documents must be restored before moving.${isCloud() ? ' Without an active plan you can still delete them, but not move or restore them.' : ''}`, error)
    if (code === 'feedback_delivery_in_progress' || code === 'project_membership_busy') return jsonError(req, res, 409, 'The project is busy. Try deleting it again shortly.', error)
    console.error(error)
    return jsonError(req, res, 500, 'Internal server error', error)
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (handleOptions(req, res, METHODS)) return
  if (req.method !== 'PATCH' && req.method !== 'DELETE') return methodNotAllowed(req, res, METHODS)
  const user = await requireUser(req, res)
  if (!user) return

  // `projectId` is the project public_key (see sibling invites.ts note).
  const projectKey = getStringQuery(req.query.projectId)
  if (!projectKey) return jsonError(req, res, 400, 'Missing projectId')
  if (req.method === 'DELETE') return deleteProject(req, res, projectKey, user.userId)

  const body = (req.body ?? {}) as { name?: unknown; allowedOrigins?: unknown; widgetPrivate?: unknown; feedbackAccess?: unknown }
  const patch: { name?: string; allowedOrigins?: string[]; widgetPrivate?: boolean; feedbackAccess?: 'team' | 'admins' } = {}

  if (body.widgetPrivate !== undefined) {
    if (typeof body.widgetPrivate !== 'boolean') return jsonError(req, res, 400, 'widgetPrivate must be a boolean')
    patch.widgetPrivate = body.widgetPrivate
  }
  if (body.feedbackAccess !== undefined) {
    if (body.feedbackAccess !== 'team' && body.feedbackAccess !== 'admins') return jsonError(req, res, 400, 'Invalid feedback access')
    patch.feedbackAccess = body.feedbackAccess
  }
  if (body.allowedOrigins !== undefined) {
    const parsed = parseAllowedOrigins(body.allowedOrigins)
    if ('error' in parsed) return jsonError(req, res, 400, parsed.error)
    patch.allowedOrigins = parsed.domains
  }

  // Name is required whenever it is present, and also when the request
  // carries no allowedOrigins — that case is a plain rename, preserving the
  // original PATCH contract.
  if (body.name !== undefined || Object.keys(patch).length === 0) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) return jsonError(req, res, 400, 'Project name is required')
    if (name.length > 80) return jsonError(req, res, 400, 'Project name must be 80 characters or fewer')
    patch.name = name
  }

  try {
    const membership = await getProjectMember(user.userId, projectKey)
    if (!membership) return jsonError(req, res, 403, 'Forbidden')
    if (membership.role !== 'admin') return jsonError(req, res, 403, 'Admin role required')

    if (patch.widgetPrivate) await protectProjectScreenshots(projectKey)
    // Database triggers serialize privacy activation with comment/notification
    // writes and clean restricted notifications in the same transaction.
    const project = await updateProject(projectKey, patch, user.userId)
    if (!project) return jsonError(req, res, 404, 'Project not found')

    setCors(req, res, ['PATCH', 'OPTIONS'])
    return res.status(200).json(project)
  } catch (error) {
    if (error instanceof Error && error.message === 'forbidden') return jsonError(req, res, 403, 'Admin role required', error)
    if (error instanceof Error && error.message === 'tracker_dispatch_in_progress') return jsonError(req, res, 409, 'A tracker export is pending. Resolve it before changing privacy.', error)
    if (error instanceof Error && error.message === 'feedback_delivery_in_progress') return jsonError(req, res, 409, 'An activity email is being delivered. Retry saving privacy shortly.', error)
    console.error(error)
    return jsonError(req, res, 500, 'Internal server error', error)
  }
}
