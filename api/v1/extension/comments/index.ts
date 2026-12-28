import type { VercelRequest, VercelResponse } from '@vercel/node'
import { requireProjectCapability, requireUser } from '../../../_lib/auth.js'
import { createExtensionComment, ExtensionCommentError, listExtensionComments, requireFeedbackVisibility } from '../../../_lib/extension-comments.js'
import { handleOptions, jsonError, methodNotAllowed, setCors } from '../../../_lib/http.js'
import { widgetCommentList } from '../../../_lib/anchor.js'

const METHODS = ['GET', 'POST', 'OPTIONS']

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (handleOptions(req, res, METHODS)) return
  if (req.method !== 'GET' && req.method !== 'POST') return methodNotAllowed(req, res, METHODS)
  const user = await requireUser(req, res)
  if (!user) return
  try {
    const candidate = req.method === 'GET' ? req.query.projectId : req.body?.projectId
    const projectId = typeof candidate === 'string' && candidate.trim() ? candidate.trim() : null
    if (candidate !== undefined && candidate !== null && candidate !== '' && !projectId) {
      return jsonError(req, res, 400, 'projectId must be a string')
    }
    const access = projectId
      ? await requireProjectCapability(req, res, user, projectId, req.method === 'GET' ? 'feedback:read' : 'feedback:create')
      : null
    if (projectId && !access) return
    if (req.method === 'GET') {
      const result = await listExtensionComments(user.userId, { ...req.query, projectId }, access?.role === 'guest' ? 'shared' : undefined)
      setCors(req, res, METHODS)
      return res.status(200).json({ ...result, items: widgetCommentList(result.items, req.query.elementPointAnchors) })
    }
    const { visibility: requested = 'shared' } = req.body ?? {}
    const visibility = requireFeedbackVisibility(requested, access?.role)
    const result = await createExtensionComment(user.userId, req.body ?? {}, projectId, user.email, access ? visibility : 'shared')
    setCors(req, res, METHODS)
    return res.status(201).json(result)
  } catch (error) {
    if (error instanceof ExtensionCommentError) return jsonError(req, res, error.status, error.message, error)
    console.error(error)
    return jsonError(req, res, 500, 'Internal server error', error)
  }
}
