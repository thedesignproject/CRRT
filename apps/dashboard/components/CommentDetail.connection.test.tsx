import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The real dialog, API client and endpoint, with a stored connection that changes under them.
const state = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  beforeSend: () => {},
  sent: [] as string[],
}))

vi.mock('../../../api/_lib/tracker-dispatch-lock.js', () => ({
  withTrackerDispatchLock: async (_project: string, work: (signal: AbortSignal) => Promise<unknown>) => work(new AbortController().signal),
}))
vi.mock('../../../api/v1/comments/[commentId]/github-issue.js', () => ({ default: vi.fn() }))
vi.mock('../../../api/_lib/external-work-sync.js', () => ({ closeLinkedExternalWork: vi.fn() }))
vi.mock('../../../api/_lib/linear-connection.js', () => ({ getLinearAccessToken: async () => 'token' }))
vi.mock('../../../api/_lib/linear.js', () => ({
  createLinearIssue: async (_token: string, { teamId, title }: { teamId: string; title: string }) => {
    state.sent.push(`${teamId}: ${title}`)
    return { externalId: 'issue', externalKey: 'WEB-1', externalUrl: 'https://linear.app/issue/WEB-1' }
  },
}))
vi.mock('../../../api/_lib/auth.js', () => ({
  requireUser: async () => ({ userId: 'sender' }),
  requireProjectCommentCapability: async () => true,
  requireProjectCapability: async () => { state.beforeSend(); return true },
}))
vi.mock('../../../api/_lib/store.js', () => ({
  getComment: async () => comment,
  getCommentForGithubIssue: async () => ({ ...comment, authorName: 'Ada' }),
  getCommentExternalWork: async () => null,
  getProjectIntegration: async () => ({ ...state.row }),
  claimCommentExternalWork: async ({ leaseToken }: { leaseToken: string }) => ({ id: 'work', state: 'creating', leaseToken }),
  beginTrackerDispatch: async () => true,
  releaseCommentExternalWork: async () => undefined,
  acknowledgeTrackerDispatchStopped: async () => undefined,
  finalizeCommentExternalWork: async () => ({ createdAt: 'now' }),
  acceptCommentIfOpen: async () => true,
}))

import handler from '../../../api/v1/comments/[commentId]/external-work.js'
import type { Comment } from '../lib/types'
import { CommentDetail } from './CommentDetail'

const comment: Comment = {
  id: 'comment-1', projectId: 'project-1', pageUrl: 'https://example.com', selector: '#hero', x: 10, y: 20, body: 'Increase contrast',
  reviewStatus: 'accepted', implementationStatus: 'unassigned', claimedByAgentId: null, createdAt: '2026-07-23T11:00:00Z', updatedAt: '2026-07-23T11:00:00Z',
  author: 'Ada', authorInitial: 'A', authorColor: '#6366F1', screenshotUrl: null, targetType: 'element_point', anchor: null, githubIssue: null,
}
const teamA = { id: 'connection-a', workspaceId: 'workspace-a', containerId: 'team-a', containerName: 'Team A' }
let statuses: number[]

beforeEach(() => {
  Object.assign(state, { row: teamA, beforeSend: () => {}, sent: [] })
  statuses = []
  vi.spyOn(window, 'open').mockReturnValue(null)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!url.includes('/external-work')) return Response.json({ github: { connected: true }, linear: { connected: true }, jira: { connected: true } })
    let status = 200
    let data: unknown
    const res = { setHeader() {}, status(value: number) { status = value; return this }, json(value: unknown) { data = value; return this } }
    const body = init.body && JSON.parse(init.body as string)
    await handler({ method: init.method ?? 'GET', query: { commentId: comment.id, provider: 'linear' }, body, headers: {} } as never, res as never)
    statuses.push(status)
    return new Response(JSON.stringify(data), { status })
  })
  render(<CommentDetail
    selectedComment={comment} selectedProject="project-1" commentsLoading={false} commentsError={null}
    projectComments={[comment]} filteredComments={[comment]} selectedIdx={0} goPrev={vi.fn()} goNext={vi.fn()}
    toggleReview={vi.fn()} handleToggleDone={vi.fn()} apiBase="/api" accessToken="session-token"
  />)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function openDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
  const item = await screen.findByRole('menuitem', { name: 'Send to Linear' })
  await waitFor(() => expect(item).not.toHaveAttribute('aria-disabled', 'true'))
  fireEvent.click(item)
  return screen.findByRole('dialog')
}

async function create(...expected: number[]) {
  const button = screen.getByRole('button', { name: 'Create issue' })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
  await waitFor(() => expect(statuses).toEqual(expected))
}

it.each([
  ['another workspace', { id: 'connection-b', workspaceId: 'workspace-b', containerId: 'team-b', containerName: 'Team B' }],
  ['another team in the same workspace', { ...teamA, containerId: 'team-b', containerName: 'Team B' }],
])('never sends to %s until the person has seen it', async (_name, teamB) => {
  expect(await openDialog()).toHaveTextContent('Team A')
  fireEvent.change(screen.getByLabelText('External work title'), { target: { value: 'Edited title' } })
  state.beforeSend = () => { state.row = teamB }

  await create(200, 409)
  expect(await screen.findByRole('alert')).toHaveTextContent('close this dialog and open it again to see the current destination')
  await create(200, 409, 409)
  expect(await screen.findByRole('alert')).toHaveTextContent('The Linear connection or destination changed, so no issue was created.')
  expect(screen.getByLabelText('External work title')).toHaveValue('Edited title')
  expect(state.sent).toEqual([])

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(await openDialog()).toHaveTextContent('Team B')
  fireEvent.change(screen.getByLabelText('External work title'), { target: { value: 'Edited title' } })
  await create(200, 409, 409, 200, 201)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(state.sent).toEqual(['team-b: Edited title'])
})

it('still sends after only the tokens were refreshed', async () => {
  await openDialog()
  state.row = { ...teamA, accessTokenCiphertext: 'refreshed', tokenExpiresAt: '2999-01-01T00:00:00Z' }
  await create(200, 201)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(state.sent).toEqual([expect.stringMatching(/^team-a: /)])
})
