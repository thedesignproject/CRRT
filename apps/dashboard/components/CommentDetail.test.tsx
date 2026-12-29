import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useKeyboardShortcuts } from '../../../src/lib/useKeyboardShortcuts'

vi.mock('../api', () => ({
  getExternalWorkDraft: vi.fn(),
  // Pending by default: the menu offers every tracker until it knows which are connected.
  getProjectTrackers: vi.fn(() => new Promise(() => {})),
  retryExternalWorkSync: vi.fn(),
  sendExternalWork: vi.fn(),
  resolvePendingExternalWork: vi.fn(),
}))

const mockMode = vi.hoisted(() => ({ on: false }))
vi.mock('../lib/mocks', async (original) => ({ ...(await original<object>()), get mocksEnabled() { return mockMode.on } }))

import { getExternalWorkDraft, getProjectTrackers, retryExternalWorkSync, resolvePendingExternalWork, sendExternalWork } from '../api'
import type { CommentRecord } from '../api'
import { mapServerComment } from '../lib/comment'
import type { Comment } from '../lib/types'
import { CommandPalette } from './CommandPalette'
import { CommentDetail, CommentScreenshot } from './CommentDetail'
import { CommentList } from './CommentList'
import { ExternalWorkDialog } from './ExternalWorkDialog'
import { ExternalWorkProviderDialog } from './ExternalWorkProviderDialog'

const issue = {
  issueNumber: 42,
  issueUrl: 'https://github.com/acme/site/issues/42',
  createdAt: '2026-07-23T12:00:00Z',
}
const comment: Comment = {
  id: 'comment-1',
  projectId: 'project-1',
  pageUrl: 'https://example.com',
  selector: '#hero',
  x: 10,
  y: 20,
  body: 'Increase contrast',
  reviewStatus: 'accepted',
  implementationStatus: 'unassigned',
  claimedByAgentId: null,
  createdAt: '2026-07-23T11:00:00Z',
  updatedAt: '2026-07-23T11:00:00Z',
  author: 'Ada',
  authorInitial: 'A',
  authorColor: '#6366F1',
  screenshotUrl: null,
  targetType: 'element_point',
  anchor: null,
  githubIssue: null,
}

const recordWithoutPageContext: CommentRecord = {
  id: 'legacy-comment',
  projectId: 'project-1',
  pageUrl: null,
  selector: null,
  x: null,
  y: null,
  body: 'The feedback is still available.',
  reviewStatus: 'accepted',
  implementationStatus: 'unassigned',
  claimedByAgentId: null,
  imageUrl: null,
  authorName: null,
  createdAt: '2026-07-23T08:27:59Z',
  updatedAt: '2026-07-23T08:27:59Z',
  targetType: 'element_point',
  anchor: null,
  githubIssue: null,
}

const commentWithoutPageContext = mapServerComment(recordWithoutPageContext)

const props = {
  selectedComment: comment,
  selectedProject: 'project-1',
  commentsLoading: false,
  commentsError: null,
  projectComments: [comment],
  filteredComments: [comment],
  selectedIdx: 0,
  goPrev: vi.fn(),
  goNext: vi.fn(),
  toggleReview: vi.fn(),
  handleToggleDone: vi.fn(),
  apiBase: '/api',
  accessToken: 'session-token',
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(resolvePendingExternalWork).mockReset().mockResolvedValue({resolved:true})
  vi.mocked(retryExternalWorkSync).mockResolvedValue({ externalWork: [] })
  vi.mocked(sendExternalWork).mockResolvedValue({ ...issue, created: true })
  vi.mocked(getExternalWorkDraft).mockResolvedValue({ provider: 'github', connected: true, destination: 'acme/site', existing: null, draft: { title: 'Improve contrast', body: 'Issue body' } })
})

// Radix menus open on pointerdown, not click.
function openMoreActions() {
  fireEvent.pointerDown(screen.getByRole('button', { name: 'More actions' }), { button: 0, ctrlKey: false })
}

async function sendToItem(provider: 'GitHub' | 'Linear' | 'Jira') {
  if (!screen.queryByRole('menu')) openMoreActions()
  const item = await screen.findByRole('menuitem', { name: `Send to ${provider}` })
  await waitFor(() => expect(item).not.toHaveAttribute('aria-disabled', 'true'))
  return item
}

async function sendTo(provider: 'GitHub' | 'Linear' | 'Jira') {
  fireEvent.click(await sendToItem(provider))
}

async function expectSendDisabled(provider: 'GitHub' | 'Linear' | 'Jira') {
  openMoreActions()
  expect(await screen.findByRole('menuitem', { name: `Send to ${provider}` })).toHaveAttribute('aria-disabled', 'true')
}

async function openExternalWorkDraft() {
  await sendTo('GitHub')
  const create = await screen.findByRole('button', { name: 'Create issue' })
  await waitFor(() => expect(create).toBeEnabled())
  return create
}

describe('dashboard shortcut hints', () => {
  beforeEach(() => {
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('updates empty comment-panel hints when shortcuts are toggled', () => {
    const preference = renderHook(() => useKeyboardShortcuts('dashboard'))
    const view = render(<CommentDetail {...props} selectedComment={null} />)
    const keys = () => [...view.container.querySelectorAll('kbd')].map(key => key.textContent)
    expect(keys()).toEqual(['J', 'K', 'A', 'D'])
    act(() => preference.result.current[1](false))
    expect(keys()).toEqual([])
    expect(screen.getByText('Select a comment')).toBeInTheDocument()
    act(() => preference.result.current[1](true))
    expect(keys()).toEqual(['J', 'K', 'A', 'D'])
  })

  it('hides empty comment-panel hints when the saved preference is off', () => {
    localStorage.setItem('crrt:keyboard-shortcuts:dashboard', 'disabled')
    const view = render(<CommentDetail {...props} selectedComment={null} />)
    expect(view.container.querySelector('kbd')).toBeNull()
    expect(screen.getByText('Select a comment')).toBeInTheDocument()
  })

  it('hides palette action hints while retaining comment metadata, mouse actions, and dialog keys', () => {
    localStorage.setItem('crrt:keyboard-shortcuts:dashboard', 'disabled')
    const preference = renderHook(() => useKeyboardShortcuts('dashboard'))
    const onAction = vi.fn()
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const view = render(<CommandPalette
      comments={[{ ...comment, pageUrl: 'https://example.com/page' }]}
      onAction={onAction}
      onSelect={onSelect}
      onClose={onClose}
      selectedCommentId=""
    />)
    const actionHints = [
      ['Toggle Send to Agent', 'A'], ['Toggle Done', 'M'],
      ['Toggle Reject', 'D'], ['Open Next steps', 'S'],
    ]
    for (const [label, key] of actionHints) {
      expect(within(screen.getByRole('button', { name: label })).queryByText(key)).toBeNull()
    }
    expect(screen.getByText('Ada · /page')).toBeInTheDocument()
    expect([...view.container.querySelectorAll('kbd')].map(key => key.textContent))
      .toEqual(['ESC', '↑', '↓', '↵', 'esc'])
    fireEvent.click(screen.getByRole('button', { name: 'Toggle Done' }))
    expect(onAction).toHaveBeenLastCalledWith('done')
    fireEvent.click(screen.getByRole('button', { name: /Increase contrast/ }))
    expect(onSelect).toHaveBeenCalledWith('comment-1')
    const input = screen.getByRole('textbox')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onAction).toHaveBeenLastCalledWith('accept')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    act(() => preference.result.current[1](true))
    for (const [label, key] of actionHints) {
      const button = screen.getByRole('button', { name: new RegExp(label) })
      expect(within(button).getByText(key, { selector: 'kbd' })).toBeInTheDocument()
      expect(within(button).getByText(key, { selector: 'p' })).toBeInTheDocument()
    }
  })
})

describe('<CommentDetail /> feedback audience', () => {
  it('lets internal members change visibility and presents guests as shared-only', async () => {
    const onVisibilityChange = vi.fn()
    const view = render(
      <CommentDetail
        {...props}
        selectedComment={{ ...comment, visibility: 'internal' }}
        onVisibilityChange={onVisibilityChange}
      />,
    )
    expect(screen.getByText('Internal')).toBeInTheDocument()
    openMoreActions()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Share with project' }))
    expect(onVisibilityChange).toHaveBeenCalledWith('comment-1', 'shared')

    view.rerender(
      <CommentDetail
        {...props}
        selectedComment={{ ...comment, visibility: 'shared' }}
        onVisibilityChange={onVisibilityChange}
      />,
    )
    openMoreActions()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Make internal' }))
    expect(onVisibilityChange).toHaveBeenCalledWith('comment-1', 'internal')

    view.rerender(
      <CommentDetail
        {...props}
        selectedComment={{ ...comment, visibility: 'shared' }}
        readOnly
      />,
    )
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull()
    expect(screen.getByText('Shared with project')).toBeInTheDocument()
  })

  it('places Reject and Send to Agent under the page preview, keeping More actions in the header', () => {
    const view = render(<CommentDetail {...props} />)
    const header = view.container.querySelector('header')!
    const review = screen.getByRole('group', { name: 'Review' })

    expect(within(review).getByRole('button', { name: /Reject/ })).toBeInTheDocument()
    expect(within(review).getByRole('button', { name: /Send to Agent/ })).toBeInTheDocument()
    expect(header.contains(review)).toBe(false)
    expect(within(header).getByRole('button', { name: 'More actions' })).toBeInTheDocument()
    const preview = screen.getByText('No screenshot captured')
    expect(preview.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    view.rerender(<CommentDetail {...props} readOnly />)
    expect(screen.queryByRole('group', { name: 'Review' })).toBeNull()
  })
})

describe('<CommentDetail /> GitHub issue action', () => {
  it('creates an issue for accepted feedback and updates local state', async () => {
    let resolveIssue!: (value: typeof issue & { created: boolean }) => void
    vi.mocked(sendExternalWork).mockReturnValueOnce(new Promise((resolve) => {
      resolveIssue = resolve
    }))
    render(<CommentDetail {...props} />)
    const createButton = await openExternalWorkDraft()
    fireEvent.change(screen.getByLabelText('External work title'), { target: { value: 'Customer-facing title' } })
    fireEvent.click(createButton)
    expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled()
    resolveIssue({ ...issue, created: true })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(sendExternalWork).toHaveBeenCalledWith('/api', 'session-token', 'comment-1', 'github', {
      title: 'Customer-facing title', body: 'Issue body',
    }, undefined)
  })

  it('allows open feedback to be reviewed before sending', async () => {
    render(<CommentDetail {...props} selectedComment={{ ...comment, reviewStatus: 'open' }} />)
    await openExternalWorkDraft()
    expect(screen.getByRole('dialog')).toHaveTextContent('Send to GitHub')
  })

  it('requires rejected feedback to be reopened before sending', async () => {
    render(<CommentDetail {...props} selectedComment={{ ...comment, reviewStatus: 'rejected' }} />)
    await expectSendDisabled('GitHub')
    expect(getExternalWorkDraft).not.toHaveBeenCalled()
  })

  it('opens a persisted issue in a protected new tab regardless of later status', async () => {
    const opened = { opener: 'parent' }
    const open = vi.spyOn(window, 'open').mockReturnValue(opened as never)
    render(<CommentDetail
      {...props}
      selectedComment={{ ...comment, reviewStatus: 'rejected', githubIssue: issue }}
    />)
    fireEvent.click(screen.getByRole('button', { name: 'Open GitHub #42' }))
    expect(open).toHaveBeenCalledWith(issue.issueUrl, '_blank', 'noopener,noreferrer')
    expect(opened.opener).toBeNull()
    open.mockRestore()
  })

  it('handles browsers that block the new tab', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(<CommentDetail {...props} selectedComment={{ ...comment, githubIssue: issue }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open GitHub #42' }))
    expect(open).toHaveBeenCalled()
    open.mockRestore()
  })

  it('shows direct links and close lifecycle state for every provider', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(<CommentDetail {...props} selectedComment={{ ...comment, externalWork: [
      { provider: 'github', externalId: '42', externalKey: '#42', externalUrl: issue.issueUrl, lifecycleStatus: 'closed', closedAt: 'later', createdAt: issue.createdAt, updatedAt: 'later' },
      { provider: 'linear', externalId: 'linear', externalKey: 'WEB-7', externalUrl: 'https://linear.app/issue/WEB-7', lifecycleStatus: 'closing', closedAt: null, createdAt: issue.createdAt, updatedAt: issue.createdAt },
      { provider: 'jira', externalId: 'jira', externalKey: 'WEB-8', externalUrl: 'https://acme.atlassian.net/browse/WEB-8', lifecycleStatus: 'blocked', closedAt: null, createdAt: issue.createdAt, updatedAt: issue.createdAt },
    ] }} />)
    expect(screen.getByRole('button', { name: 'Open GitHub #42 · Closed' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open Linear WEB-7 · Closing…' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open Jira WEB-8 · Needs attention' }))
    expect(open).toHaveBeenCalledWith('https://acme.atlassian.net/browse/WEB-8', '_blank', 'noopener,noreferrer')
  })

  it('retries failed close synchronization and refreshes the displayed state', async () => {
    const failed = { provider: 'linear' as const, externalId: 'linear', externalKey: 'WEB-7', externalUrl: 'https://linear.app/issue/WEB-7', lifecycleStatus: 'failed' as const, closedAt: null, createdAt: issue.createdAt, updatedAt: issue.createdAt }
    vi.mocked(resolvePendingExternalWork).mockReset().mockResolvedValue({resolved:true})
  vi.mocked(retryExternalWorkSync).mockResolvedValueOnce({ externalWork: [{ ...failed, lifecycleStatus: 'closed', closedAt: 'later', updatedAt: 'later' }] })
    const view = render(<CommentDetail {...props} selectedComment={{ ...comment, reviewStatus: 'rejected', externalWork: [failed] }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Retry closing' }))
    expect(screen.getByRole('button', { name: 'Retrying close…' })).toBeDisabled()
    expect(await screen.findByRole('button', { name: 'Open Linear WEB-7 · Closed' })).toBeInTheDocument()
    expect(retryExternalWorkSync).toHaveBeenCalledWith('/api', 'session-token', 'comment-1')
    view.rerender(<CommentDetail {...props} selectedComment={{ ...comment, reviewStatus: 'rejected', externalWork: [{
      ...failed, lifecycleStatus: 'active', updatedAt: 'server-active',
    }] }} />)
    expect(screen.getByRole('button', { name: 'Open Linear WEB-7 · Closed' })).toBeInTheDocument()
  })

  it('reports a safe close retry failure', async () => {
    const failed = { provider: 'jira' as const, externalId: 'jira', externalKey: 'WEB-8', externalUrl: 'https://acme.atlassian.net/browse/WEB-8', lifecycleStatus: 'blocked' as const, syncAction: 'check_permissions' as const, closedAt: null, createdAt: issue.createdAt, updatedAt: issue.createdAt }
    vi.mocked(retryExternalWorkSync).mockRejectedValueOnce(new Error('secret'))
    render(<CommentDetail {...props} selectedComment={{ ...comment, reviewStatus: 'rejected', externalWork: [failed] }} />)
    expect(screen.getByText('Grant Jira permission to update this issue, then retry.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry after fixing' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not retry closing the linked issues. Try again.')
  })

  it('lets fresher server lifecycle state replace a remembered active issue', async () => {
    const view = render(<CommentDetail {...props} />)
    fireEvent.click(await openExternalWorkDraft())
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Open GitHub #42' })).toBeInTheDocument()

    view.rerender(<CommentDetail {...props} selectedComment={{ ...comment, externalWork: [{
      provider: 'github', externalId: '42', externalKey: '#42', externalUrl: issue.issueUrl,
      lifecycleStatus: 'closed', closedAt: 'closed', createdAt: issue.createdAt, updatedAt: 'closed',
    }] }} />)
    expect(screen.getByRole('button', { name: 'Open GitHub #42 · Closed' })).toBeInTheDocument()
  })

  it('blocks untrusted external-work URLs instead of executing them', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(<CommentDetail {...props} selectedComment={{ ...comment, externalWork: [{
      provider: 'linear', externalId: 'i', externalKey: 'WEB-7', externalUrl: 'javascript:alert(1)',
      lifecycleStatus: 'active', closedAt: null, createdAt: issue.createdAt, updatedAt: issue.createdAt,
    }] }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Linear WEB-7' }))
    expect(open).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('link is invalid')
  })

  it('rejects malformed and cross-provider HTTPS issue links', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { rerender } = render(<CommentDetail {...props} selectedComment={{ ...comment, externalWork: [{
      provider: 'github', externalId: '1', externalKey: '#1', externalUrl: 'https://evil.example/acme/site/issues/1',
      lifecycleStatus: 'active', closedAt: null, createdAt: 'now', updatedAt: 'now',
    }] }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open GitHub #1' }))
    rerender(<CommentDetail {...props} selectedComment={{ ...comment, externalWork: [{
      provider: 'linear', externalId: '1', externalKey: 'WEB-1', externalUrl: 'https://evil.example/issue/WEB-1',
      lifecycleStatus: 'active', closedAt: null, createdAt: 'now', updatedAt: 'now',
    }] }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Linear WEB-1' }))
    rerender(<CommentDetail {...props} selectedComment={{ ...comment, externalWork: [{
      provider: 'jira', externalId: '1', externalKey: 'WEB-1', externalUrl: 'https://acme.atlassian.net/not-browse/WEB-1',
      lifecycleStatus: 'active', closedAt: null, createdAt: 'now', updatedAt: 'now',
    }] }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Jira WEB-1' }))
    rerender(<CommentDetail {...props} selectedComment={{ ...comment, externalWork: [{
      provider: 'jira', externalId: '1', externalKey: 'WEB-1', externalUrl: 'not a url',
      lifecycleStatus: 'active', closedAt: null, createdAt: 'now', updatedAt: 'now',
    }] }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Jira WEB-1' }))
    expect(open).not.toHaveBeenCalled()
  })

  it('explains each blocked-sync remediation without exposing provider errors', () => {
    const view = render(<CommentDetail {...props} selectedComment={{ ...comment, reviewStatus: 'rejected', externalWork: [
      { provider: 'github', externalId: '1', externalKey: '#1', externalUrl: issue.issueUrl, lifecycleStatus: 'blocked', syncAction: 'check_issue', closedAt: null, createdAt: 'now', updatedAt: 'now' },
      { provider: 'linear', externalId: '2', externalKey: 'WEB-2', externalUrl: 'https://linear.app/issue/WEB-2', lifecycleStatus: 'blocked', syncAction: 'configure_workflow', closedAt: null, createdAt: 'now', updatedAt: 'now' },
      { provider: 'jira', externalId: '3', externalKey: 'WEB-3', externalUrl: 'https://acme.atlassian.net/browse/WEB-3', lifecycleStatus: 'blocked', syncAction: 'reconnect', closedAt: null, createdAt: 'now', updatedAt: 'now' },
    ] }} />)
    expect(screen.getByText('Check that the GitHub issue still exists and matches this project.')).toBeInTheDocument()
    expect(screen.getByText('Configure a usable rejected or canceled workflow state in Linear, then retry.')).toBeInTheDocument()
    expect(screen.getByText('Reconnect Jira in Project Settings, then retry.')).toBeInTheDocument()
    view.rerender(<CommentDetail {...props} selectedComment={{ ...comment, reviewStatus: 'rejected', externalWork: [{
      provider: 'github', externalId: '1', externalKey: '#1', externalUrl: issue.issueUrl,
      lifecycleStatus: 'blocked', syncAction: null, closedAt: null, createdAt: 'now', updatedAt: 'now',
    }] }} />)
    expect(screen.getByText('Resolve the GitHub issue configuration, then retry.')).toBeInTheDocument()
  })

  it('uses update time to reconcile remembered and server-active work', async () => {
    vi.mocked(sendExternalWork).mockResolvedValueOnce({ ...issue, createdAt: '2026-02-01', created: true })
    const view = render(<CommentDetail {...props} />)
    fireEvent.click(await openExternalWorkDraft())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    view.rerender(<CommentDetail {...props} selectedComment={{ ...comment, externalWork: [{
      provider: 'github', externalId: '99', externalKey: '#99', externalUrl: 'https://github.com/acme/site/issues/99',
      lifecycleStatus: 'active', closedAt: null, createdAt: '2026-01-01', updatedAt: '2026-01-01',
    }] }} />)
    expect(screen.getByRole('button', { name: 'Open GitHub #42' })).toBeInTheDocument()
    view.rerender(<CommentDetail {...props} selectedComment={{ ...comment, externalWork: [{
      provider: 'github', externalId: '99', externalKey: '#99', externalUrl: 'https://github.com/acme/site/issues/99',
      lifecycleStatus: 'active', closedAt: null, createdAt: '2026-03-01', updatedAt: '2026-03-01',
    }] }} />)
    expect(screen.getByRole('button', { name: 'Open GitHub #99' })).toBeInTheDocument()
  })

  it('falls back safely when active-work timestamps are malformed', async () => {
    vi.mocked(sendExternalWork).mockResolvedValueOnce({ ...issue, createdAt: 'invalid-local', created: true })
    const view = render(<CommentDetail {...props} />)
    fireEvent.click(await openExternalWorkDraft())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    view.rerender(<CommentDetail {...props} selectedComment={{ ...comment, externalWork: [{
      provider: 'github', externalId: '99', externalKey: '#99', externalUrl: 'https://github.com/acme/site/issues/99',
      lifecycleStatus: 'active', closedAt: null, createdAt: 'invalid-server', updatedAt: 'invalid-server',
    }] }} />)
    expect(screen.getByRole('button', { name: 'Open GitHub #42' })).toBeInTheDocument()
  })

  it('fences duplicate close retries before the busy render commits', async () => {
    const failed = { provider: 'linear' as const, externalId: 'linear', externalKey: 'WEB-7', externalUrl: 'https://linear.app/issue/WEB-7', lifecycleStatus: 'failed' as const, closedAt: null, createdAt: issue.createdAt, updatedAt: issue.createdAt }
    let resolveRetry!: (value: { externalWork: [] }) => void
    vi.mocked(retryExternalWorkSync).mockReturnValueOnce(new Promise((resolve) => { resolveRetry = resolve }))
    render(<CommentDetail {...props} selectedComment={{ ...comment, reviewStatus: 'rejected', externalWork: [failed] }} />)
    const retry = screen.getByRole('button', { name: 'Retry closing' })
    act(() => { retry.click(); retry.click() })
    expect(retryExternalWorkSync).toHaveBeenCalledTimes(1)
    resolveRetry({ externalWork: [] })
    await act(async () => {})
  })

  it('does not apply late close retry success or failure to another comment', async () => {
    const failed = { provider: 'jira' as const, externalId: 'jira', externalKey: 'WEB-8', externalUrl: 'https://acme.atlassian.net/browse/WEB-8', lifecycleStatus: 'failed' as const, closedAt: null, createdAt: issue.createdAt, updatedAt: issue.createdAt }
    const next = { ...comment, id: 'comment-2', body: 'Move the button' }
    let resolveRetry!: (value: { externalWork: [] }) => void
    vi.mocked(retryExternalWorkSync).mockReturnValueOnce(new Promise((resolve) => { resolveRetry = resolve }))
    const first = render(<CommentDetail {...props} selectedComment={{ ...comment, reviewStatus: 'rejected', externalWork: [failed] }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Retry closing' }))
    first.rerender(<CommentDetail {...props} selectedComment={next} projectComments={[next]} filteredComments={[next]} />)
    resolveRetry({ externalWork: [] })
    await act(async () => {})
    expect(screen.getByText('Move the button')).toBeInTheDocument()
    first.unmount()

    let rejectRetry!: (reason: Error) => void
    vi.mocked(retryExternalWorkSync).mockReturnValueOnce(new Promise((_resolve, reject) => { rejectRetry = reject }))
    const second = render(<CommentDetail {...props} selectedComment={{ ...comment, reviewStatus: 'rejected', externalWork: [failed] }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Retry closing' }))
    second.rerender(<CommentDetail {...props} selectedComment={next} projectComments={[next]} filteredComments={[next]} />)
    rejectRetry(new Error('late failure'))
    await act(async () => {})
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows a safe inline error and allows retry', async () => {
    vi.mocked(sendExternalWork)
      .mockRejectedValueOnce(new Error('response contained a secret'))
      .mockResolvedValueOnce({ ...issue, created: false })
    render(<CommentDetail {...props} />)
    const createButton = await openExternalWorkDraft()
    fireEvent.click(createButton)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not create the external issue. Try again.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Create issue' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('shows a safe, retryable message when preparation fails unexpectedly', async () => {
    vi.mocked(getExternalWorkDraft)
      .mockRejectedValueOnce(new Error('response contained a secret'))
      .mockResolvedValueOnce({ provider: 'github', connected: true, destination: 'acme/site', existing: null, draft: { title: 'Title', body: 'Body' } })
    render(<CommentDetail {...props} />)
    await sendTo('GitHub')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("Couldn't prepare the GitHub issue. Try again.")
    expect(alert).not.toHaveTextContent('secret')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(getExternalWorkDraft).toHaveBeenLastCalledWith(props.apiBase, props.accessToken, comment.id, 'github')
  })

  it('offers to connect a disconnected tracker to people who manage the project', async () => {
    const onOpenIntegrations = vi.fn()
    vi.mocked(getExternalWorkDraft)
      .mockResolvedValueOnce({ provider: 'github', connected: false, destination: null, existing: null, draft: { title: 'Title', body: 'Body' } })
    render(<CommentDetail {...props} onOpenIntegrations={onOpenIntegrations} />)
    await sendTo('GitHub')
    expect(await screen.findByRole('alert')).toHaveTextContent("GitHub isn't connected to this project yet.")
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Connect GitHub' }))
    expect(onOpenIntegrations).toHaveBeenCalledTimes(1)
  })

  it('explains a revoked GitHub installation and offers the same Connect action', async () => {
    const onOpenIntegrations = vi.fn()
    vi.mocked(getExternalWorkDraft)
      .mockResolvedValueOnce({ provider: 'github', connected: false, reason: 'installation_revoked', destination: 'acme/site', existing: null, draft: { title: 'Title', body: 'Body' } })
    render(<CommentDetail {...props} onOpenIntegrations={onOpenIntegrations} />)
    await sendTo('GitHub')
    expect(await screen.findByRole('alert')).toHaveTextContent('GitHub lost access to this project.')
    fireEvent.click(screen.getByRole('button', { name: 'Connect GitHub' }))
    expect(onOpenIntegrations).toHaveBeenCalledTimes(1)
  })

  it('skips the tracker check in the mock preview, which has no integrations API', () => {
    mockMode.on = true
    try {
      vi.mocked(getProjectTrackers).mockClear()
      render(<CommentDetail {...props} />)
      expect(getProjectTrackers).not.toHaveBeenCalled()
    } finally { mockMode.on = false }
  })

  it('offers to connect unconnected trackers from the menu, before sending', async () => {
    vi.mocked(getProjectTrackers).mockResolvedValueOnce({ github: { connected: true }, linear: { connected: false }, jira: { connected: false } })
    const onOpenIntegrations = vi.fn()
    render(<CommentDetail {...props} onOpenIntegrations={onOpenIntegrations} />)
    expect(getProjectTrackers).toHaveBeenCalledWith('/api', 'session-token', 'project-1')
    openMoreActions()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Connect Linear' }))
    expect(onOpenIntegrations).toHaveBeenCalledTimes(1)
    expect(getExternalWorkDraft).not.toHaveBeenCalled()
    openMoreActions()
    expect(await screen.findByRole('menuitem', { name: 'Connect Jira' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Send to GitHub' })).toBeInTheDocument()
  })

  it('explains unconnected trackers to people who cannot connect them', async () => {
    vi.mocked(getProjectTrackers).mockResolvedValueOnce({ github: { connected: false }, linear: { connected: true }, jira: { connected: true } })
    render(<CommentDetail {...props} />)
    openMoreActions()
    const item = await screen.findByRole('menuitem', { name: /GitHub\s*Not connected\. Ask a project manager\./ })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByRole('menuitem', { name: 'Send to GitHub' })).toBeNull()
  })

  it('keeps every send item when the tracker check fails, skips it without a project, and ignores a stale answer', async () => {
    vi.mocked(getProjectTrackers).mockRejectedValueOnce(new Error('offline'))
    const { rerender } = render(<CommentDetail {...props} />)
    expect(await sendToItem('Linear')).toBeInTheDocument()
    let answer!: (value: Record<'github' | 'linear' | 'jira', { connected: boolean }>) => void
    vi.mocked(getProjectTrackers).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    rerender(<CommentDetail {...props} selectedProject="project-2" />)
    rerender(<CommentDetail {...props} selectedProject="" />)
    rerender(<CommentDetail {...props} readOnly />)
    await act(async () => answer({ github: { connected: false }, linear: { connected: false }, jira: { connected: false } }))
    expect(getProjectTrackers).toHaveBeenCalledTimes(2)
    rerender(<CommentDetail {...props} />)
    expect(await sendToItem('Jira')).toBeInTheDocument()
  })

  it('tells other people who can connect a disconnected tracker', async () => {
    vi.mocked(getExternalWorkDraft)
      .mockResolvedValueOnce({ provider: 'github', connected: false, destination: null, existing: null, draft: { title: 'Title', body: 'Body' } })
    render(<CommentDetail {...props} />)
    await sendTo('GitHub')
    expect(await screen.findByRole('alert')).toHaveTextContent('Ask a project manager to connect it in Project settings.')
    expect(screen.queryByRole('button', { name: 'Connect GitHub' })).not.toBeInTheDocument()
  })

  it.each([
    [403, 'Your project role can\'t send feedback to GitHub. Ask a project manager for access.'],
    [404, 'This feedback was deleted or moved to another project.'],
  ])('explains a %i preparation failure without offering a retry', async (status, message) => {
    vi.mocked(getExternalWorkDraft).mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status }))
    render(<CommentDetail {...props} onOpenIntegrations={vi.fn()} />)
    await sendTo('GitHub')
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Connect GitHub' })).not.toBeInTheDocument()
  })

  it('opens an issue discovered during preparation and protects its opener', async () => {
    const opened = { opener: 'parent' }
    const open = vi.spyOn(window, 'open').mockReturnValue(opened as never)
    vi.mocked(getExternalWorkDraft).mockResolvedValueOnce({
      provider: 'github', connected: true, destination: 'acme/site', existing: issue,
      draft: { title: '', body: '' },
    })
    render(<CommentDetail {...props} />)
    await sendTo('GitHub')
    await waitFor(() => expect(open).toHaveBeenCalledWith(issue.issueUrl, '_blank', 'noopener,noreferrer'))
    expect(opened.opener).toBeNull()
  })

  it('handles a blocked popup and a late preparation failure after selection changes', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    vi.mocked(getExternalWorkDraft).mockResolvedValueOnce({
      provider: 'github', connected: true, destination: 'acme/site', existing: issue,
      draft: { title: '', body: '' },
    })
    const first = render(<CommentDetail {...props} />)
    await sendTo('GitHub')
    await waitFor(() => expect(open).toHaveBeenCalled())
    first.unmount()

    let rejectDraft!: (reason: Error) => void
    vi.mocked(getExternalWorkDraft).mockReturnValueOnce(new Promise((_resolve, reject) => { rejectDraft = reject }))
    const view = render(<CommentDetail {...props} />)
    await sendTo('GitHub')
    const next = { ...comment, id: 'comment-2', body: 'Move the button' }
    view.rerender(<CommentDetail {...props} selectedComment={next} projectComments={[next]} filteredComments={[next]} />)
    rejectDraft(new Error('late failure'))
    await act(async () => {})
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('uses the default destination label and lets a prepared draft be cancelled', async () => {
    vi.mocked(getExternalWorkDraft).mockResolvedValueOnce({
      provider: 'github', connected: true, destination: null, existing: null,
      draft: { title: 'Title', body: 'Body' },
    })
    render(<CommentDetail {...props} />)
    await openExternalWorkDraft()
    expect(screen.getByRole('dialog')).toHaveTextContent('creating in GitHub')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('clears transient state when selecting a different comment', async () => {
    vi.mocked(sendExternalWork).mockRejectedValueOnce(new Error('failure'))
    const { rerender } = render(<CommentDetail {...props} />)
    const createButton = await openExternalWorkDraft()
    fireEvent.click(createButton)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    const next = { ...comment, id: 'comment-2', body: 'Move the button' }
    rerender(<CommentDetail
      {...props}
      selectedComment={next}
      projectComments={[next]}
      filteredComments={[next]}
    />)
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('ignores a prepared draft for a previously selected comment', async () => {
    let resolveFirst!: (value: Awaited<ReturnType<typeof getExternalWorkDraft>>) => void
    vi.mocked(getExternalWorkDraft)
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve }))
    const { rerender } = render(<CommentDetail {...props} />)
    await sendTo('GitHub')

    const next = { ...comment, id: 'comment-2', body: 'Move the button' }
    rerender(<CommentDetail
      {...props}
      selectedComment={next}
      projectComments={[next]}
      filteredComments={[next]}
    />)
    resolveFirst({ provider: 'github', connected: true, destination: 'old/repo', existing: null, draft: { title: 'Old', body: 'Old' } })
    await act(async () => {})
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText('Move the button')).toBeInTheDocument()
  })

  it('renders feedback-only anonymous comments without invented page or DOM context', () => {
    render(<CommentDetail
      {...props}
      selectedComment={{
        ...comment,
        pageUrl: null,
        selector: null,
        x: null,
        y: null,
        author: 'Anonymous',
        authorInitial: 'A',
      }}
    />)
    expect(screen.getByText('Increase contrast')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open page' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Pin placed at/)).not.toBeInTheDocument()
  })

  it('shows the selector in the meta line and follows the selected comment', () => {
    const view = render(<CommentDetail {...props} />)
    expect(screen.getByText(/#hero/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show selector' })).toBeNull()

    const next = { ...comment, id: 'comment-2', selector: '#footer' }
    view.rerender(<CommentDetail {...props} selectedComment={next} projectComments={[next]} filteredComments={[next]} />)
    expect(screen.getByText(/#footer/)).toBeInTheDocument()
    expect(screen.queryByText(/#hero/)).toBeNull()
  })

  it('falls back to the comment id when it is outside the current filter', () => {
    const other = { ...comment, id: 'comment-9' }
    render(<CommentDetail {...props} selectedComment={other} selectedIdx={-1} />)
    expect(screen.getByRole('heading', { name: 'Comment #comment-9' })).toBeInTheDocument()
  })

  it('uses the text-range container as the selector context', () => {
    const textRange = {
      ...comment,
      targetType: 'text_range' as const,
      anchor: {
        kind: 'text_range' as const,
        prefix: 'Before ',
        selectedText: 'selected',
        normalizedText: 'selected',
        suffix: ' after',
        containerSelector: '#article > p',
        startOffset: 7,
        endOffset: 15,
        createdFromUrl: 'https://example.com',
      },
    }
    render(<CommentDetail {...props} selectedComment={textRange} projectComments={[textRange]} filteredComments={[textRange]} />)
    expect(screen.getByText('selected')).toBeInTheDocument()
    expect(screen.getByText(/#article > p/)).toBeInTheDocument()
  })

  it('links the preview URL only for http pages', () => {
    const view = render(<CommentDetail {...props} />)
    const link = screen.getByRole('link')
    expect(link.getAttribute('href')).toMatch(/^https:\/\/example\.com\/?$/)
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')

    const unsafe = { ...comment, pageUrl: 'javascript:alert(1)' }
    view.rerender(<CommentDetail {...props} selectedComment={unsafe} projectComments={[unsafe]} filteredComments={[unsafe]} />)
    expect(screen.queryByRole('link')).toBeNull()

    const malformed = { ...comment, pageUrl: 'not a url' }
    view.rerender(<CommentDetail {...props} selectedComment={malformed} projectComments={[malformed]} filteredComments={[malformed]} />)
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('renders screenshot and action variants and invokes nearby controls', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { rerender } = render(<CommentDetail
      {...props}
      selectedComment={{ ...comment, screenshotUrl: 'https://cdn.example/image.png' }}
    />)
    expect(screen.getByAltText('Screenshot of https://example.com')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Send to Agent/ }))
    fireEvent.click(screen.getByRole('button', { name: /Reject/ }))
    openMoreActions()
    fireEvent.click(await screen.findByRole('menuitem', { name: /Mark Done/ }))
    expect(props.toggleReview).toHaveBeenCalledTimes(2)
    expect(props.handleToggleDone).toHaveBeenCalledWith('comment-1')
    expect(open).not.toHaveBeenCalled()

    rerender(<CommentDetail
      {...props}
      selectedComment={{
        ...comment,
        pageUrl: null,
        screenshotUrl: 'https://cdn.example/image.png',
        implementationStatus: 'done',
      }}
    />)
    expect(screen.getByAltText('Feedback screenshot')).toBeInTheDocument()
    openMoreActions()
    expect(await screen.findByRole('menuitem', { name: /Mark not done/ })).toBeInTheDocument()
    // The open menu is modal and hides the page from assistive tech; close it first.
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    rerender(<CommentDetail
      {...props}
      selectedComment={{ ...comment, implementationStatus: 'ready_for_testing' }}
    />)
    expect(screen.getByText('Testing')).toHaveClass('text-status-testing-fg')
    expect(screen.getByRole('heading', { name: 'Comment #1' })).toHaveAttribute('title', 'comment-1')
    expect(screen.getByText('No screenshot captured').closest('figure')).toBeInTheDocument()
    open.mockRestore()
  })

  it('does not dispatch a duplicate request before the busy render commits', async () => {
    let resolveDraft!: (value: Awaited<ReturnType<typeof getExternalWorkDraft>>) => void
    vi.mocked(getExternalWorkDraft).mockReturnValueOnce(new Promise((resolve) => {
      resolveDraft = resolve
    }))
    render(<CommentDetail {...props} />)
    const item = await sendToItem('GitHub')
    act(() => { item.click(); item.click() })
    expect(getExternalWorkDraft).toHaveBeenCalledTimes(1)
    resolveDraft({ provider: 'github', connected: true, destination: 'acme/site', existing: null, draft: { title: 'Title', body: 'Body' } })
    await screen.findByRole('dialog')
  })

  it('does not dispatch duplicate creates before the busy render commits', async () => {
    let resolveIssue!: (value: typeof issue & { created: boolean }) => void
    vi.mocked(sendExternalWork).mockReturnValueOnce(new Promise((resolve) => { resolveIssue = resolve }))
    render(<CommentDetail {...props} />)
    const create = await openExternalWorkDraft()
    act(() => {
      create.click()
      create.click()
    })
    expect(sendExternalWork).toHaveBeenCalledTimes(1)
    resolveIssue({ ...issue, created: true })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('does not surface a late create failure after selection changes', async () => {
    let rejectIssue!: (reason: Error) => void
    vi.mocked(sendExternalWork).mockReturnValueOnce(new Promise((_resolve, reject) => { rejectIssue = reject }))
    const { rerender } = render(<CommentDetail {...props} />)
    const create = await openExternalWorkDraft()
    fireEvent.click(create)
    const next = { ...comment, id: 'comment-2', body: 'Move the button' }
    rerender(<CommentDetail {...props} selectedComment={next} projectComments={[next]} filteredComments={[next]} />)
    rejectIssue(new Error('late failure'))
    await act(async () => {})
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('renders the no-selection state safely', () => {
    render(<CommentDetail {...props} selectedComment={null} />)
    expect(screen.getByText('Select a comment')).toBeInTheDocument()
    expect(screen.getByText('See the pinned element, what the agent did and the thread.')).toBeInTheDocument()
    expect(screen.queryByText('Select an extension comment')).toBeNull()
  })

  it('renders project onboarding when the selected project has no feedback', () => {
    render(
      <CommentDetail
        {...props}
        selectedComment={null}
        projectComments={[]}
        filteredComments={[]}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Bring feedback into this project' })).toBeInTheDocument()
  })

  it('explains when the selected provider is not connected', async () => {
    vi.mocked(getExternalWorkDraft).mockResolvedValueOnce({ provider: 'github', connected: false, destination: null, existing: null, draft: { title: 'T', body: 'B' } })
    render(<CommentDetail {...props} />)
    await sendTo('Jira')
    expect(await screen.findByRole('alert')).toHaveTextContent("Jira isn't connected to this project yet.")

    vi.mocked(getExternalWorkDraft).mockResolvedValueOnce({ provider: 'jira', connected: false, destination: null, existing: null, draft: { title: 'T', body: 'B' } })
    await sendTo('Jira')
    expect(await screen.findByRole('alert')).toHaveTextContent("Jira isn't connected to this project yet.")
  })

  it('does not request connection status when no project is selected', async () => {
    render(<CommentDetail {...props} selectedProject="" />)
    await expectSendDisabled('GitHub')
  })

  it('keeps a saved issue openable without a current repository connection', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(<CommentDetail {...props} selectedComment={{ ...comment, githubIssue: issue }} />)
    await sendTo('GitHub')
    expect(open).toHaveBeenCalledWith(issue.issueUrl, '_blank', 'noopener,noreferrer')
    open.mockRestore()
  })

  it('creates Linear issues and opens the result without an opener reference', async () => {
    const opened = { opener: 'parent' }
    const open = vi.spyOn(window, 'open').mockReturnValue(opened as never)
    vi.mocked(getExternalWorkDraft).mockResolvedValueOnce({
      provider: 'linear', connected: true, destination: 'WEB · Web', existing: null,
      draft: { title: 'Title', body: 'Body' },
    })
    vi.mocked(sendExternalWork).mockResolvedValueOnce({ externalId: 'i', externalKey: 'WEB-1', externalUrl: 'https://linear.app/issue/WEB-1', createdAt: 'now', created: true })
    render(<CommentDetail {...props} />)
    await sendTo('Linear')
    fireEvent.click(await screen.findByRole('button', { name: 'Create issue' }))
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://linear.app/issue/WEB-1', '_blank', 'noopener,noreferrer'))
    expect(opened.opener).toBeNull()
  })

  it('creates Jira issues through the selected provider', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    vi.mocked(getExternalWorkDraft).mockResolvedValueOnce({
      provider: 'jira', connected: true, destination: 'WEB · Website', connection: 'integration:cloud:100', existing: null,
      draft: { title: 'Title', body: 'Body' },
    })
    vi.mocked(sendExternalWork).mockResolvedValueOnce({ externalId: 'i', externalKey: 'WEB-1', externalUrl: 'https://acme.atlassian.net/browse/WEB-1', createdAt: 'now', created: true })
    render(<CommentDetail {...props} />)
    await sendTo('Jira')
    expect(await screen.findByRole('dialog')).toHaveTextContent('Send to Jira')
    fireEvent.click(screen.getByRole('button', { name: 'Create issue' }))
    await waitFor(() => expect(sendExternalWork).toHaveBeenCalledWith(
      props.apiBase, props.accessToken, comment.id, 'jira', { title: 'Title', body: 'Body' }, 'integration:cloud:100',
    ))
    expect(open).toHaveBeenCalledWith('https://acme.atlassian.net/browse/WEB-1', '_blank', 'noopener,noreferrer')
  })

  it('surfaces missing result URLs and tolerates blocked Linear issue tabs', async () => {
    vi.mocked(getExternalWorkDraft).mockResolvedValue({ provider: 'linear', connected: true, destination: 'WEB · Web', existing: null, draft: { title: 'Title', body: 'Body' } })
    vi.mocked(sendExternalWork)
      .mockResolvedValueOnce({ created: true } as never)
      .mockResolvedValueOnce({ externalUrl: 'https://linear.app/issue/WEB-2', createdAt: 'now', created: true } as never)
      .mockResolvedValueOnce({
        externalId: 'i', externalKey: 'WEB-2', externalUrl: 'https://linear.app/issue/WEB-2', createdAt: 'now', created: true,
      })
    vi.spyOn(window, 'open').mockReturnValue(null)
    render(<CommentDetail {...props} />)
    await sendTo('Linear')
    fireEvent.click(await screen.findByRole('button', { name: 'Create issue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the external issue')
    fireEvent.click(screen.getByRole('button', { name: 'Create issue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the external issue')
    fireEvent.click(screen.getByRole('button', { name: 'Create issue' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('handles incomplete existing work and blocked Linear tabs', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    vi.mocked(getExternalWorkDraft)
      .mockResolvedValueOnce({ provider: 'linear', connected: true, destination: 'WEB · Web', existing: { externalId: 'i', externalKey: 'WEB-1', externalUrl: '', createdAt: 'now' }, draft: { title: '', body: '' } })
      .mockResolvedValueOnce({ provider: 'linear', connected: true, destination: 'WEB · Web', existing: { externalId: '', externalKey: '', externalUrl: 'https://linear.app/issue/WEB-1', createdAt: 'now' }, draft: { title: '', body: '' } })
      .mockResolvedValueOnce({ provider: 'linear', connected: true, destination: 'WEB · Web', existing: { externalId: 'i', externalKey: 'WEB-1', externalUrl: 'https://linear.app/issue/WEB-1', createdAt: 'now' }, draft: { title: '', body: '' } })
    render(<CommentDetail {...props} />)
    await sendTo('Linear')
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn\'t prepare the Linear issue')
    await sendTo('Linear')
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn\'t prepare the Linear issue')
    await sendTo('Linear')
    await waitFor(() => expect(open).toHaveBeenCalled())
    expect(screen.queryByText('Choose a connected project integration.')).toBeNull()
  })

  it('preserves nullable page metadata and renders the feedback safely', () => {
    expect(commentWithoutPageContext).toMatchObject({
      pageUrl: null,
      selector: null,
      x: null,
      y: null,
      author: 'Anonymous',
    })

    const { container } = render(
      <CommentDetail
        {...props}
        selectedComment={commentWithoutPageContext}
        projectComments={[commentWithoutPageContext]}
        filteredComments={[commentWithoutPageContext]}
      />,
    )

    expect(screen.getByText('The feedback is still available.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open page' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Pin placed at/)).not.toBeInTheDocument()
    expect(container.querySelector('code')).not.toBeInTheDocument()
  })

  it('keeps list and command-palette browsing safe without page metadata', () => {
    const { unmount } = render(
      <CommentList
        filteredComments={[commentWithoutPageContext]}
        counts={{ all: 1, open: 0, ready: 1, ready_for_testing: 0, done: 0, rejected: 0 }}
        statusFilter="all"
        selectFilter={vi.fn()}
        bulkMode={false}
        enterBulkMode={vi.fn()}
        exitBulkMode={vi.fn()}
        bulkSelectedIds={new Set()}
        toggleSelectAllVisible={vi.fn()}
        toggleBulkSelect={vi.fn()}
        commentsLoading={false}
        commentsError={null}
        selectedCommentId={commentWithoutPageContext.id}
        setSelectedCommentId={vi.fn()}
      />,
    )
    expect(screen.getByText('No page context')).toBeInTheDocument()
    unmount()

    Element.prototype.scrollIntoView = vi.fn()
    const palette = render(
      <CommandPalette
        onClose={vi.fn()}
        comments={[commentWithoutPageContext]}
        onSelect={vi.fn()}
        onAction={vi.fn()}
        selectedCommentId=""
      />,
    )
    expect(screen.getAllByText('Anonymous')).toHaveLength(1)
    fireEvent.change(screen.getByPlaceholderText(/Search feedback/), {
      target: { value: 'missing page' },
    })
    expect(screen.getByText('No results for "missing page"')).toBeInTheDocument()

    palette.unmount()
    render(
      <CommandPalette
        onClose={vi.fn()}
        comments={[{ ...comment, pageUrl: '/settings' }]}
        onSelect={vi.fn()}
        onAction={vi.fn()}
        selectedCommentId=""
      />,
    )
    expect(screen.getByText('Ada · /settings')).toBeInTheDocument()
  })

})

describe('<ExternalWorkDialog />', () => {
  it('only cancels through enabled controls or the backdrop', () => {
    const onCancel = vi.fn()
    const onSubmit = vi.fn()
    const view = render(<ExternalWorkDialog
      provider="github"
      destination="acme/site"
      initialDraft={{ title: ' Title ', body: ' Body ' }}
      busy={false}
      error={null}
      onCancel={onCancel}
      onSubmit={onSubmit}
    />)
    fireEvent.mouseDown(screen.getByRole('dialog'))
    expect(onCancel).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('textbox', { name: 'External work description' }), { target: { value: ' Updated body ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create issue' }))
    expect(onSubmit).toHaveBeenCalledWith({ title: 'Title', body: 'Updated body' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    fireEvent.mouseDown(screen.getByRole('presentation'))
    expect(onCancel).toHaveBeenCalledTimes(2)

    view.rerender(<ExternalWorkDialog
      provider="github"
      destination="acme/site"
      initialDraft={{ title: 'Title', body: 'Body' }}
      busy
      error="Safe error"
      onCancel={onCancel}
      onSubmit={onSubmit}
    />)
    fireEvent.mouseDown(screen.getByRole('presentation'))
    expect(onCancel).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Safe error')

    view.rerender(<ExternalWorkDialog
      provider="linear"
      destination="WEB · Web"
      initialDraft={{ title: 'Title', body: 'Body' }}
      busy={false}
      error={null}
      onCancel={onCancel}
      onSubmit={onSubmit}
    />)
    expect(screen.getByRole('dialog')).toHaveTextContent('Send to Linear')

    view.rerender(<ExternalWorkDialog
      provider="jira"
      destination="WEB · Website"
      initialDraft={{ title: 'Title', body: 'Body' }}
      busy={false}
      error={null}
      onCancel={onCancel}
      onSubmit={onSubmit}
    />)
    expect(screen.getByRole('dialog')).toHaveTextContent('Send to Jira')
  })
})

describe('<ExternalWorkProviderDialog />', () => {
  it('selects providers and only cancels from controls or the backdrop', () => {
    const onCancel = vi.fn()
    const onSelect = vi.fn()
    render(<ExternalWorkProviderDialog onCancel={onCancel} onSelect={onSelect} />)
    fireEvent.mouseDown(screen.getByRole('dialog'))
    expect(onCancel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'GitHub' }))
    fireEvent.click(screen.getByRole('button', { name: 'Linear' }))
    fireEvent.click(screen.getByRole('button', { name: 'Jira' }))
    expect(onSelect.mock.calls).toEqual([['github'], ['linear'], ['jira']])
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.mouseDown(screen.getByRole('presentation'))
    expect(onCancel).toHaveBeenCalledTimes(2)
  })
})

it('requires tracker acknowledgment before resolving a pending export',async()=>{
 vi.mocked(sendExternalWork).mockRejectedValueOnce(new Error('github_issue_recovery_pending'))
 render(<CommentDetail {...props} />)
 fireEvent.click(await openExternalWorkDraft())
 const resolve=await screen.findByRole('button',{name:'Resolve pending export'})
 expect(resolve).toBeDisabled()
 fireEvent.click(screen.getByRole('checkbox',{name:'I checked the tracker for an existing issue.'}))
 fireEvent.click(resolve)
 await waitFor(()=>expect(resolvePendingExternalWork).toHaveBeenCalledWith('/api','session-token','comment-1','github'))
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
 expect(screen.getByRole('alert')).toHaveTextContent('Pending export resolved')
})
it.each(['reject','success'])('does not apply a late recovery %s to the next comment',async outcome=>{
 vi.mocked(sendExternalWork).mockRejectedValueOnce(new Error('github_issue_recovery_pending'))
 let resolve!:(v:{resolved:boolean})=>void,reject!:(e:Error)=>void
 vi.mocked(resolvePendingExternalWork).mockReturnValueOnce(new Promise((yes,no)=>{resolve=yes;reject=no}))
 const view=render(<CommentDetail {...props} />);fireEvent.click(await openExternalWorkDraft())
 fireEvent.click(await screen.findByRole('checkbox',{name:'I checked the tracker for an existing issue.'}))
 fireEvent.click(screen.getByRole('button',{name:'Resolve pending export'}))
 const next={...comment,id:'other',body:'Other'}
 view.rerender(<CommentDetail {...props} selectedComment={next} projectComments={[next]} filteredComments={[next]} />)
 await act(async()=>{if(outcome==='reject')reject(Error('failed'));else resolve({resolved:true})})
 expect(screen.queryByRole('alert')).toBeNull()
})
it('keeps recovery available if the server reports an active export or non-admin caller',async()=>{
 vi.mocked(sendExternalWork).mockRejectedValueOnce(new Error('github_issue_recovery_pending'))
 vi.mocked(resolvePendingExternalWork).mockRejectedValueOnce(Error('tracker_dispatch_active'))
 render(<CommentDetail {...props} />);fireEvent.click(await openExternalWorkDraft())
 fireEvent.click(await screen.findByRole('checkbox',{name:'I checked the tracker for an existing issue.'}))
 fireEvent.click(screen.getByRole('button',{name:'Resolve pending export'}))
 await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Only project admins'))
 expect(screen.getByRole('button',{name:'Resolve pending export'})).toBeEnabled()
})

describe('CommentScreenshot', () => {
  it('replaces an expired or broken signed image with a reload action, then retries a fresh link', () => {
    const retry = vi.fn()
    const view = render(<CommentScreenshot url="https://signed/old" pageUrl="https://site.test/" onRetry={retry} />)
    fireEvent.error(screen.getByRole('img', { name: 'Screenshot of https://site.test/' }))
    expect(screen.getByRole('status')).toHaveTextContent('Screenshot didn’t load')
    fireEvent.click(screen.getByRole('button', { name: 'Reload screenshot' }))
    expect(retry).toHaveBeenCalledOnce()
    view.rerender(<CommentScreenshot url="https://signed/new" pageUrl={null} onRetry={retry} />)
    expect(screen.getByRole('img', { name: 'Feedback screenshot' })).toHaveAttribute('src', 'https://signed/new')
  })

  it('explains a failed image without a retry when no refresh is available', () => {
    render(<CommentScreenshot url="https://signed/old" />)
    fireEvent.error(screen.getByRole('img', { name: 'Feedback screenshot' }))
    expect(screen.getByRole('status')).toHaveTextContent('secure link may have expired')
    expect(screen.queryByRole('button', { name: 'Reload screenshot' })).not.toBeInTheDocument()
  })
})
