import { hashToken } from '../../../../_lib/tokens.js'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { getAgentId, getStringQuery, handleOptions, jsonError, methodNotAllowed, setCors } from '../../../../_lib/http.js'
import { reserveAgentPresence, writeAgentPresence } from '../../../../_lib/store.js'
import { requireAgentShare } from '../../../../_lib/shares.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (handleOptions(req, res, ['POST', 'OPTIONS'])) return
  if (req.method !== 'POST') return methodNotAllowed(req, res, ['POST', 'OPTIONS'])

  try {
    const slug = getStringQuery(req.query.slug)
    if (!slug) return jsonError(req, res, 400, 'Missing slug')

    const authorized = await requireAgentShare(req, res, slug)
    if (!authorized) return

    const agentId = getAgentId(req)
    const status = req.body?.status
    const summary = typeof req.body?.summary === 'string' ? req.body.summary : null

    if (!agentId) return jsonError(req, res, 400, 'Missing X-Agent-Id')
    if (typeof status !== 'string' || status.length === 0) {
      return jsonError(req, res, 400, 'Missing presence status')
    }
    // The MCP tool has the same agent ID and summary limits.
    if (agentId.length > 64) return jsonError(req, res, 400, 'Agent ID must be at most 64 characters')
    if (status.length > 64) return jsonError(req, res, 400, 'Presence status must be at most 64 characters')
    if (summary && summary.length > 2000) return jsonError(req, res, 400, 'Presence summary must be at most 2000 characters')

    const wait = await reserveAgentPresence(authorized.share.id)
    if (wait) {
      res.setHeader('Retry-After', String(wait))
      return jsonError(req, res, 429, `Presence update limit reached. Keep working and retry in ${wait}s.`)
    }

    await writeAgentPresence(authorized.share.id, hashToken(authorized.token), agentId, status, summary)

    setCors(req, res, ['POST', 'OPTIONS'])
    return res.status(200).json({ success: true })
  } catch (error) {
    if (error instanceof Error && error.message === 'share_unavailable') return jsonError(req, res, 410, 'Share unavailable')
    if (error instanceof Error && error.message === 'agent_limit_reached') {
      // A place opens once an agent has been quiet for 90 seconds.
      res.setHeader('Retry-After', '90')
      return jsonError(req, res, 429, 'This share already shows its maximum of 50 active agents. Keep working and retry in 90s.')
    }
    return jsonError(req, res, 500, error instanceof Error ? error.message : 'Unexpected error')
  }
}

