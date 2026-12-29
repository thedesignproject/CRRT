import { withTrackerDispatchLock } from '../../../_lib/tracker-dispatch-lock.js'
import { randomUUID } from 'node:crypto'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { waitUntil } from '@vercel/functions'
import { requireProjectCapability, requireProjectCommentCapability, requireUser } from '../../../_lib/auth.js'
import { createDefaultCommentIssueContent } from '../../../_lib/comment-issue-content.js'
import { isGitHubInstallationActive } from '../../../_lib/github-app.js'
import { formatGithubIssueBody } from '../../../_lib/github-issues.js'
import { connectionKey, sameConnection } from '../../../_lib/integration-connection.js'
import { getJiraAccessToken } from '../../../_lib/jira-connection.js'
import { createJiraIssue, getJiraDestinations } from '../../../_lib/jira.js'
import { getLinearAccessToken } from '../../../_lib/linear-connection.js'
import { createLinearIssue } from '../../../_lib/linear.js'
import { getStringQuery, handleOptions, jsonError, methodNotAllowed, setCors } from '../../../_lib/http.js'
import { closeLinkedExternalWork } from '../../../_lib/external-work-sync.js'
import {
  acceptCommentIfOpen,
  claimCommentExternalWork,
  finalizeCommentExternalWork,
  getComment,
  getCommentExternalWork,
  getCommentForGithubIssue,
  getGithubIssueConnection,
  getProjectIntegration,
  beginTrackerDispatch,
  acknowledgeTrackerDispatchStopped,
  releaseCommentExternalWork,
} from '../../../_lib/store.js'
import githubIssueHandler from './github-issue.js'

const METHODS = ['GET', 'POST', 'OPTIONS']

async function acceptOpenOrCloseRejected(projectId: string, commentId: string, actorUserId: string) {
  if (await acceptCommentIfOpen(projectId, commentId, actorUserId)) return
  const current = await getCommentForGithubIssue(projectId, commentId, actorUserId)
  if (current?.projectId === projectId && current.reviewStatus === 'rejected') {
    waitUntil(closeLinkedExternalWork(projectId, commentId, current.updatedAt).catch(() => undefined))
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (handleOptions(req, res, METHODS)) return
  if (req.method !== 'GET' && req.method !== 'POST') return methodNotAllowed(req, res, METHODS)
  const provider = req.method === 'GET' ? getStringQuery(req.query.provider) : req.body?.provider
  if (provider !== 'github' && provider !== 'linear' && provider !== 'jira') return jsonError(req, res, 400, 'unsupported_external_work_provider')
  if (req.method === 'POST' && provider === 'github') return githubIssueHandler(req, res)

  const user = await requireUser(req, res)
  if (!user) return
  const commentId = getStringQuery(req.query.commentId)
  if (!commentId) return jsonError(req, res, 400, 'Missing commentId')

  try {
    const publicComment = await getComment(commentId)
    if (!publicComment?.projectId) return jsonError(req, res, 404, 'Comment not found')
    if (!(await requireProjectCommentCapability(req, res, user, publicComment, 'integrations:send'))) return
    const comment = await getCommentForGithubIssue(publicComment.projectId, commentId, user.userId)
    if (!comment) return jsonError(req, res, 404, 'Comment not found')
    const content = createDefaultCommentIssueContent(comment)
    if (provider === 'linear' || provider === 'jira') {
      const existing = await getCommentExternalWork(commentId, provider)
      const integration = await getProjectIntegration(publicComment.projectId, provider)
      if (req.method === 'GET') {
        const current = await getCommentForGithubIssue(publicComment.projectId, commentId, user.userId)
        if (!current) return jsonError(req, res, 404, 'Comment not found')
        const currentContent = createDefaultCommentIssueContent(current)
        setCors(req, res, METHODS)
        return res.status(200).json({
          provider,
          connected: Boolean(integration?.containerId),
          destination: integration?.containerName ?? null,
          connection: integration ? connectionKey(integration) : undefined,
          existing: existing?.state === 'created' ? {
            externalId: existing.externalId,
            externalKey: existing.externalKey,
            externalUrl: existing.externalUrl,
            createdAt: existing.createdAt,
          } : null,
          draft: { title: currentContent.title, body: formatGithubIssueBody(current, currentContent, '').trim() },
        })
      }
      if (comment.reviewStatus === 'rejected') return jsonError(req, res, 409, 'comment_rejected')
      if (existing?.state === 'created' && existing.externalUrl) {
        await acceptOpenOrCloseRejected(publicComment.projectId, commentId, user.userId)
        setCors(req, res, METHODS)
        return res.status(200).json({
          externalId: existing.externalId,
          externalKey: existing.externalKey,
          externalUrl: existing.externalUrl,
          createdAt: existing.createdAt,
          created: false,
        })
      }
      const shownConnection = req.body?.connection
      if (shownConnection !== undefined) {
        if (typeof shownConnection !== 'string') return jsonError(req, res, 400, 'invalid_external_work_connection')
        if (!integration || connectionKey(integration) !== shownConnection) throw new Error('integration_changed')
      }
      if (!integration?.containerId) return jsonError(req, res, 409, `${provider}_not_connected`)
      const draft = req.body?.draft
      const title = typeof draft?.title === 'string' ? draft.title.trim() : ''
      const body = typeof draft?.body === 'string' ? draft.body.trim() : ''
      if (!title || !body) return jsonError(req, res, 400, 'invalid_external_work_draft')

      const leaseToken = randomUUID()
      const claim = await claimCommentExternalWork({
        projectId: publicComment.projectId, commentId, provider, leaseToken,
      })
      if (claim?.state === 'created' && claim.externalUrl) {
        await acceptOpenOrCloseRejected(publicComment.projectId, commentId, user.userId)
        setCors(req, res, METHODS)
        return res.status(200).json({
          externalId: claim.externalId,
          externalKey: claim.externalKey,
          externalUrl: claim.externalUrl,
          createdAt: claim.createdAt,
          created: false,
        })
      }
      if (!claim || claim.leaseToken !== leaseToken) {
        return jsonError(req, res, 409, claim?.uncertainAt ? `${provider}_issue_recovery_pending` : `${provider}_issue_creation_in_progress`)
      }
      const containerId = integration.containerId
      return await withTrackerDispatchLock(publicComment.projectId, async signal => {
        let dispatchStarted = false
        try {
          const accessToken = provider === 'linear'
            ? await getLinearAccessToken(integration)
            : await getJiraAccessToken(integration)
          // Complete all provider preparation before making the atomic dispatch decision.
          const destinations = provider === 'jira' ? await getJiraDestinations(accessToken) : null
          const destination = destinations?.find((candidate) => (
            candidate.cloudId === integration.workspaceId && candidate.projectId === containerId
          ))
          if (provider === 'jira' && !destination) throw new Error('jira_project_unavailable')
          if (!(await requireProjectCapability(req, res, user, publicComment.projectId, 'integrations:send'))) {
            await releaseCommentExternalWork(claim.id, leaseToken)
            return
          }
          if (!sameConnection(integration, await getProjectIntegration(publicComment.projectId, provider))) throw new Error('integration_changed')
          if (!(await beginTrackerDispatch(publicComment.projectId, commentId, user.userId, leaseToken, claim.id))) throw new Error(`${provider}_issue_creation_in_progress`)
          dispatchStarted = true
          const result = provider === 'linear'
            ? await createLinearIssue(accessToken, { teamId: containerId, title, description: body, signal })
            : await createJiraIssue(accessToken, {
                signal,
                cloudId: destination!.cloudId,
                siteUrl: destination!.siteUrl,
                projectId: destination!.projectId,
                title,
                description: body,
              })
          const finalized = await finalizeCommentExternalWork({
            id: claim.id,
            leaseToken,
            workspaceId: integration.workspaceId,
            containerId: containerId,
            ...result,
          })
          if (!finalized) throw new Error(`${provider}_issue_persistence_failed`)
          await acceptOpenOrCloseRejected(publicComment.projectId, commentId, user.userId)
          setCors(req, res, METHODS)
          return res.status(201).json({ ...result, createdAt: finalized.createdAt, created: true })
        } catch (error) {
          const code = error instanceof Error ? error.message : ''
          const deterministicProviderFailure = (
            (code.startsWith('linear_') && ![
              'linear_result_indeterminate', 'linear_issue_persistence_failed', 'linear_issue_creation_in_progress',
            ].includes(code))
            || (code.startsWith('jira_') && ![
              'jira_result_indeterminate', 'jira_issue_persistence_failed', 'jira_issue_creation_in_progress',
            ].includes(code))
          )
          if (!dispatchStarted || deterministicProviderFailure) {
            await releaseCommentExternalWork(claim.id, leaseToken)
          }
          throw error
        }
      }, () => acknowledgeTrackerDispatchStopped(publicComment.projectId, commentId, leaseToken, claim.id))
    }

    const connection = await getGithubIssueConnection(publicComment.projectId)
    const current = await getCommentForGithubIssue(publicComment.projectId, commentId, user.userId)
    if (!current) return jsonError(req, res, 404, 'Comment not found')
    // Only GitHub saying the installation is gone counts as revoked; a failed check keeps the saved connection.
    const revoked = connection ? !(await isGitHubInstallationActive(connection.installationId).catch(() => true)) : false
    const currentContent = createDefaultCommentIssueContent(current)
    setCors(req, res, METHODS)
    return res.status(200).json({
      provider: 'github',
      connected: Boolean(connection) && !revoked,
      ...(revoked ? { reason: 'installation_revoked' } : {}),
      destination: connection ? `${connection.owner}/${connection.repo}` : null,
      existing: current.githubIssue ?? null,
      draft: {
        title: currentContent.title,
        body: formatGithubIssueBody(current, currentContent, '').trim(),
      },
    })
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (code === 'forbidden') return jsonError(req, res, 403, 'Forbidden', error)
    if (code === 'integration_changed') {
      setCors(req, res, METHODS)
      return res.status(409).json({
        error: 'This connection was changed or disconnected in the meantime, so no issue was created. Copy any edits, then close this and open it again to see the current destination.',
        code,
      })
    }
    const status = code.includes('recovery_pending') || code.includes('creation_in_progress')
      ? 409
      : code.startsWith('linear_') || code.startsWith('jira_') ? 502 : 500
    if (status === 500) console.error(error)
    return jsonError(req, res, status, req.method === 'POST' ? 'External issue creation failed' : 'Could not prepare external work', error)
  }
}
