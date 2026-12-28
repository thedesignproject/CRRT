import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
vi.mock('../lib/widgetLogin', async (original) => ({ ...await original<any>(), startWidgetLogin: vi.fn() }))
vi.mock('../lib/screenshotCapture', () => ({ useScreenshotCapture: () => ({ image: null, previewUrl: null, status: 'idle', capture: vi.fn(), clear: vi.fn(), toBase64: async () => null }) }))
import { startWidgetLogin } from '../lib/widgetLogin'
import { FeedbackWidget } from '../components/FeedbackWidget'
import type { WireComment } from '../components/FeedbackWidget/types'
import { widgetSessionKey, writeWidgetSession } from '../lib/widgetSessionStorage'
const session = { accessToken: `crrt_widget_${'a'.repeat(43)}`, displayName: 'Ada', expiresAt: '2099-01-01' }
beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key), clear: () => storage.clear() })
  vi.mocked(startWidgetLogin).mockResolvedValue(session)
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => new Response(JSON.stringify(init?.method === 'POST' ? { id: 'c', authorName: 'Ada' } : []))))
})
afterEach(() => { vi.unstubAllGlobals(); document.querySelectorAll('[data-login-target]').forEach((node) => node.remove()) })
async function selectTarget() {
  const target = document.createElement('article'); target.dataset.loginTarget = ''; document.body.appendChild(target)
  await act(async () => { fireEvent.keyDown(window, { key: 'c' }) })
  await act(async () => { fireEvent.click(target, { clientX: 60, clientY: 60 }) })
}
it('offers guest/login, resumes the composer after handoff, submits with the limited token, and signs out', async () => {
  render(<FeedbackWidget projectId="p" />); await selectTarget()
  expect(screen.getByText('Continue as guest')).toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const textarea = document.querySelector('textarea')!
  expect(textarea).not.toBeNull()
  fireEvent.change(textarea, { target: { value: 'Please fix this' } })
  await act(async () => { fireEvent.click(screen.getByLabelText('Send')) })
  expect(fetch).toHaveBeenCalledWith('https://crrt.ai/api/v1/public/comments', expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Bearer ${session.accessToken}` }) }))
  // Selecting is resumed after submission.
  const target = document.querySelector('[data-login-target]')!
  await act(async () => { fireEvent.click(target) })
  await act(async () => { fireEvent.click(screen.getByTitle('Signed in as Ada')) })
  await act(async () => { fireEvent.click(screen.getByText('Sign out of this widget')) })
  expect(screen.getByText('Log in to CRRT')).toBeInTheDocument()
  expect(fetch).toHaveBeenCalledWith('https://crrt.ai/api/v1/widget/auth/exchange', expect.objectContaining({ method: 'DELETE' }))
})

it('opens Agent in place after login and refreshes the authenticated feed after lifecycle changes', async () => {
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/v1/widget/agent/eligibility')) return new Response(JSON.stringify({
      state: 'ready',
      comments: [{ id: 'agent-c1', pageUrl: window.location.href, selector: '#hero', body: 'Agent feedback', reviewStatus: 'open', implementationStatus: 'unassigned', claimedByAgentId: null, createdAt: '2026-10-07T00:00:00Z' }],
    }))
    if (url.endsWith('/v1/widget/feedback') && init?.method === 'POST') return new Response(JSON.stringify({ comments: [] }))
    return new Response('[]')
  })
  vi.stubGlobal('fetch', request)
  render(<FeedbackWidget projectId="p" />)

  await act(async () => { fireEvent.keyDown(window, { key: 'A', shiftKey: true }) })
  await act(async () => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  await waitFor(() => expect(screen.getByText('Agent feedback')).toBeInTheDocument())
  const authenticatedListsBefore = request.mock.calls.filter(([input]) => String(input).endsWith('/v1/widget/comments?elementPointAnchors=1')).length

  await act(async () => { fireEvent.click(screen.getByText('Accept')) })
  await waitFor(() => {
    const authenticatedListsAfter = request.mock.calls.filter(([input]) => String(input).endsWith('/v1/widget/comments?elementPointAnchors=1')).length
    expect(authenticatedListsAfter).toBeGreaterThan(authenticatedListsBefore)
  })
  const mutation = request.mock.calls.find(([input]) => String(input).endsWith('/v1/widget/feedback'))
  expect(mutation?.[1]).toMatchObject({ method: 'POST', headers: { Authorization: `Bearer ${session.accessToken}` } })
})
it('keeps a draft when sign-in fails and allows guest continuation', async () => {
  vi.mocked(startWidgetLogin).mockRejectedValueOnce(new Error('Allow popups'))
  render(<FeedbackWidget projectId="p" />); await selectTarget()
  await act(async () => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  expect(screen.getByRole('alert')).toHaveTextContent('Allow popups')
  fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Guest' } })
  await act(async () => { fireEvent.click(screen.getByText('Continue as guest')) })
  expect(document.querySelector('textarea')).not.toBeNull()
  expect(window.localStorage.getItem('fw-crrt-author-name')).toBe('Guest')
})
it('resumes a pending send after a guest project becomes private', async () => {
  window.localStorage.setItem('fw-crrt-author-name', 'Guest')
  let restricted = false
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => new Response(
    JSON.stringify(init?.method === 'POST' ? { id: 'posted', authorName: 'Ada' } : []),
    { status: restricted && !init?.headers?.Authorization ? 401 : 200 },
  )))
  render(<FeedbackWidget projectId="p" />)
  await selectTarget()
  fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Draft survives login' } })
  restricted = true
  await act(async () => { fireEvent.focus(window) })
  await act(async () => { fireEvent.click(screen.getByLabelText('Send')) })
  expect(screen.getByText('Log in to leave feedback')).toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('https://crrt.ai/api/v1/public/comments', expect.objectContaining({ body: expect.stringContaining('Draft survives login') })))
})

it('can finish login after leaving selection without opening an empty composer', async () => {
  let finish!: (value: typeof session) => void
  vi.mocked(startWidgetLogin).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  render(<FeedbackWidget projectId="p" />); await selectTarget()
  act(() => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  await act(async () => { fireEvent.keyDown(window, { key: 'c' }) })
  await act(async () => finish(session))
  expect(document.querySelector('textarea')).toBeNull()
})

it('requires login for private projects even when a guest name is saved', async () => {
  window.localStorage.setItem('fw-crrt-author-name', 'Guest')
  vi.stubGlobal('fetch', vi.fn(async (url) => new Response(JSON.stringify([]), { status: String(url).includes('/public/comments?') ? 401 : 200 })))
  render(<FeedbackWidget projectId="p" />)
  await waitFor(() => expect(fetch).toHaveBeenCalled())
  await selectTarget()
  expect(screen.getByText('Log in to leave feedback')).toBeInTheDocument()
  expect(screen.queryByText('Continue as guest')).toBeNull()
  expect(screen.queryByLabelText('Your name')).toBeNull()
  await act(async () => fireEvent.click(screen.getByText('Log in to CRRT')))
  expect(document.querySelector('textarea')).not.toBeNull()
})

it('ignores privacy responses from mount and focus requests after unmount', async () => {
  const finishes: Array<(response: Response) => void> = []
  vi.stubGlobal('fetch', vi.fn((url) => String(url).includes('/public/comments?')
    ? new Promise<Response>((resolve) => finishes.push(resolve))
    : Promise.resolve(new Response('{}'))))
  const { unmount } = render(<FeedbackWidget projectId="p" />)
  act(() => fireEvent.focus(window))
  expect(finishes).toHaveLength(2)
  unmount()
  await act(async () => finishes.forEach((finish) => finish(new Response('[]', { status: 401 }))))
})

it('refreshes privacy when the window regains focus', async () => {
  render(<FeedbackWidget projectId="p" />)
  await act(async () => fireEvent.focus(window))
  await selectTarget()
  expect(screen.getByText('Continue as guest')).toBeInTheDocument()
})

it('preserves loaded public feedback on failed refresh but clears it when privacy is enabled', async () => {
  let status = 200
  vi.stubGlobal('fetch', vi.fn(async (url) => String(url).includes('/public/comments?')
    ? new Response(JSON.stringify([{ id: 'kept', body: 'Keep this feedback', authorName: 'Guest', pageUrl: window.location.href, selector: 'body', x: 20, y: 20, reviewStatus: 'open', implementationStatus: 'unassigned', createdAt: '2026-09-01T00:00:00Z' }]), { status })
    : new Response('{}')))
  render(<FeedbackWidget projectId="p" />)
  await act(async () => fireEvent.keyDown(window, { key: 'f' }))
  await waitFor(() => expect(screen.getByText('Keep this feedback')).toBeInTheDocument())
  status = 503
  await act(async () => fireEvent.focus(window))
  expect(screen.getByText('Keep this feedback')).toBeInTheDocument()
  status = 401
  await act(async () => fireEvent.focus(window))
  expect(screen.queryByText('Keep this feedback')).toBeNull()
})

it('closes private login and posts a pending draft exactly once after a delayed handoff', async () => {
  window.localStorage.setItem('fw-crrt-author-name', 'Guest')
  let restricted = false
  let finish!: (value: typeof session) => void
  vi.mocked(startWidgetLogin).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const request = vi.fn(async (_url, init) => {
    if (init?.method === 'POST' && !init.headers.Authorization) return new Response('{}', { status: 401 })
    return new Response(JSON.stringify(init?.method === 'POST' ? { id: 'posted', authorName: 'Ada' } : []), { status: restricted && !init?.headers?.Authorization ? 401 : 200 })
  })
  vi.stubGlobal('fetch', request)
  const { rerender } = render(<FeedbackWidget projectId="p" />)
  await selectTarget()
  fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Private pending draft' } })
  restricted = true
  await act(async () => fireEvent.click(screen.getByLabelText('Send')))
  expect(screen.getByText('Log in to leave feedback')).toBeInTheDocument()
  expect(screen.queryByText('Continue as guest')).toBeNull()
  act(() => fireEvent.click(screen.getByText('Log in to CRRT')))
  await act(async () => finish(session))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const posted = () => request.mock.calls.filter(([, init]) => init?.method === 'POST' && init?.headers?.Authorization)
  await waitFor(() => expect(posted()).toHaveLength(1))
  expect(posted()[0][1]).toMatchObject({ body: expect.stringContaining('Private pending draft'), headers: { Authorization: `Bearer ${session.accessToken}` } })
  rerender(<FeedbackWidget projectId="p" />)
  await act(async () => fireEvent.focus(window))
  expect(posted()).toHaveLength(1)
  expect(screen.queryByText('Log in to leave feedback')).toBeNull()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function savedFeedback(body: string): WireComment {
  return {
    id: 'feedback', projectId: 'p', pageUrl: window.location.href, selector: 'body',
    x: 20, y: 20, body, authorName: 'Private author', imageUrl: 'https://assets.example.test/screenshot',
    reviewStatus: 'open', createdAt: '2026-12-27T00:00:00Z',
  }
}

it('clears private feedback on sign-out even while the guest feed is unavailable', async () => {
  writeWidgetSession(widgetSessionKey('https://crrt.ai/api', 'p'), session)
  const latePrivate = deferred<Response>()
  const guest = deferred<Response>()
  let privateRead = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return new Response(null, { status: 204 })
    if (url.includes('/widget/comments?')) {
      if (++privateRead === 1) return Response.json([savedFeedback('Private feedback')])
      return latePrivate.promise
    }
    return privateRead === 0 ? new Response('[]', { status: 401 }) : guest.promise
  }))

  render(<FeedbackWidget projectId="p" />)
  await act(async () => { fireEvent.keyDown(window, { key: 'f' }) })
  expect(await screen.findByText('Private feedback')).toBeInTheDocument()
  expect(screen.getByText('Private author')).toBeInTheDocument()
  await act(async () => { fireEvent.focus(window) })

  await selectTarget()
  await act(async () => { fireEvent.click(screen.getByTitle('Signed in as Ada')) })
  await act(async () => { fireEvent.click(screen.getByText('Sign out of this widget')) })
  expect(screen.queryByText('Private feedback')).toBeNull()
  expect(screen.queryByText('Private author')).toBeNull()

  await act(async () => {
    latePrivate.resolve(Response.json([savedFeedback('Late private feedback')]))
    guest.resolve(new Response('[]', { status: 503 }))
  })
  expect(screen.queryByText('Private feedback')).toBeNull()
  expect(screen.queryByText('Late private feedback')).toBeNull()
  expect(screen.getByText('Could not refresh feedback')).toBeInTheDocument()
})

it('ignores a previous viewer’s pending list and create after the supplied identity changes', async () => {
  const lateList = deferred<WireComment[]>()
  const lateCreate = deferred<WireComment>()
  const newFeed = deferred<WireComment[]>()
  const adapter = {
    list: vi.fn().mockResolvedValueOnce([savedFeedback('Previous account')])
      .mockImplementationOnce(() => lateList.promise)
      .mockImplementation(() => newFeed.promise),
    create: vi.fn(() => lateCreate.promise), update: vi.fn(), remove: vi.fn(),
  }
  const { rerender } = render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail="ada@example.test" />)
  await act(async () => { fireEvent.keyDown(window, { key: 'f' }) })
  expect(await screen.findByText('Previous account')).toBeInTheDocument()
  await act(async () => { fireEvent.focus(window) })
  await selectTarget()
  fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Old account response' } })
  await act(async () => { fireEvent.click(screen.getByLabelText('Send')) })
  expect(adapter.create).toHaveBeenCalledTimes(1)

  rerender(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail="bea@example.test" />)
  await act(async () => {
    newFeed.resolve([savedFeedback('New account')])
    lateList.resolve([savedFeedback('Outdated list')])
    lateCreate.resolve({ ...savedFeedback('Unused response body'), id: 'old-create' })
  })
  await act(async () => { fireEvent.keyDown(window, { key: 'f' }) })
  expect(screen.getByText('New account')).toBeInTheDocument()
  expect(screen.queryByText('Old account response')).toBeNull()
  expect(screen.queryByText('Outdated list')).toBeNull()
})

it.each(['saved', 'refused'])('ignores a pending edit %s for the previous viewer, including edits to an ID shown to the next viewer', async (outcome) => {
  const lateEdit = deferred<void>()
  const adapter = {
    list: vi.fn().mockResolvedValueOnce([savedFeedback('Original feedback')])
      .mockResolvedValue([savedFeedback('Current feedback')]),
    create: vi.fn(), update: vi.fn().mockRejectedValueOnce(new Error('Edit unavailable'))
      .mockReturnValueOnce(lateEdit.promise), remove: vi.fn(),
  }
  const { rerender } = render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail="ada@example.test" />)
  await act(async () => { fireEvent.keyDown(window, { key: 'f' }) })
  await screen.findByText('Original feedback')
  fireEvent.click(screen.getByRole('button', { name: 'More' }))
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  const field = screen.getByRole('textbox')
  fireEvent.change(field, { target: { value: 'Private edit' } })
  await act(async () => { fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true }) })
  expect(screen.getByText('Edit unavailable')).toBeInTheDocument()
  await act(async () => { fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true }) })
  expect(adapter.update).toHaveBeenCalledTimes(2)

  rerender(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail="bea@example.test" />)
  await act(async () => { if (outcome === 'saved') lateEdit.resolve(); else lateEdit.reject(new Error('Late edit error')) })
  expect(screen.queryByText('Late edit error')).toBeNull()
  expect(screen.getByText('Current feedback')).toBeInTheDocument()
  expect(screen.queryByText('Private edit')).toBeNull()
  expect(screen.queryByText('Edit unavailable')).toBeNull()
})

it.each([['prepare', 'success'], ['prepare', 'failure'], ['send', 'success'], ['send', 'failure']] as const)('does not reopen a private handoff after switching accounts during %s, then %s', async (pending, outcome) => {
  const open = vi.fn()
  vi.stubGlobal('open', open)
  const draft = { destination: 'project', title: 'Private title', body: 'Private context' }
  const prepare = deferred<typeof draft>()
  const send = deferred<{ issueUrl: string }>()
  const adapter = {
    list: vi.fn().mockResolvedValue([savedFeedback('Available feedback')]),
    create: vi.fn(), update: vi.fn(), remove: vi.fn(),
    externalWork: {
      providers: ['github' as const],
      prepare: vi.fn().mockReturnValue(pending === 'prepare' ? prepare.promise : Promise.resolve(draft)),
      send: vi.fn(() => send.promise),
    },
  }
  const { rerender } = render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail="ada@example.test" />)
  await act(async () => { fireEvent.keyDown(window, { key: 'f' }) })
  await screen.findByText('Available feedback')
  fireEvent.click(screen.getByRole('button', { name: 'More' }))
  fireEvent.click(screen.getByRole('button', { name: 'Send to…' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'GitHub' })) })
  if (pending === 'send') {
    expect(screen.getByRole('textbox', { name: 'External work description' })).toHaveValue('Private context')
    fireEvent.click(screen.getByRole('button', { name: 'Create issue' }))
  }
  rerender(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail="bea@example.test" />)
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => {
    const late = pending === 'prepare' ? prepare : send
    if (outcome === 'failure') late.reject(new Error('Previous account’s error'))
    else { prepare.resolve(draft); send.resolve({ issueUrl: 'https://tracker.example.test/1' }) }
  })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('Previous account’s error')).toBeNull()
  expect(open).not.toHaveBeenCalled()
})

it.each(['viewer', 'project'] as const)('clears an unsent draft when the %s changes', async (boundary) => {
  const adapter = { list: vi.fn().mockResolvedValue([]), create: vi.fn(), update: vi.fn(), remove: vi.fn() }
  const { rerender } = render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail="ada@example.test" />)
  await selectTarget()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Private unsent draft' } })
  rerender(<FeedbackWidget projectId={boundary === 'project' ? 'other' : 'p'} personalComments={adapter}
    viewerEmail={boundary === 'viewer' ? 'bea@example.test' : 'ada@example.test'} />)
  expect(screen.queryByRole('textbox')).toBeNull()
  await selectTarget()
  expect(screen.getByRole('textbox')).toHaveValue('')
  expect(screen.getByLabelText('Send')).toBeDisabled()
  expect(adapter.create).not.toHaveBeenCalled()
})

it('preserves a same-viewer draft when the adapter is recreated', async () => {
  const adapter = { list: vi.fn().mockResolvedValue([]), create: vi.fn(), update: vi.fn(), remove: vi.fn() }
  const { rerender } = render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail="ada@example.test" />)
  await selectTarget()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My current draft' } })
  rerender(<FeedbackWidget projectId="p" personalComments={{ ...adapter }} viewerEmail="ada@example.test" />)
  expect(screen.getByRole('textbox')).toHaveValue('My current draft')
})

it.each(['success', 'failure'] as const)('ignores a previous viewer’s delete %s after a switch', async (outcome) => {
  const lateDelete = deferred<void>()
  const original = {
    list: vi.fn().mockResolvedValue([savedFeedback('Original feedback')]),
    create: vi.fn(), update: vi.fn(), remove: vi.fn(() => lateDelete.promise),
  }
  const replacement = {
    ...original, list: vi.fn().mockResolvedValue([savedFeedback('Replacement feedback')]),
    remove: vi.fn().mockRejectedValue(new Error('Current delete error')),
  }
  const { rerender } = render(<FeedbackWidget projectId="p" personalComments={original} viewerEmail="ada@example.test" />)
  await act(async () => { fireEvent.keyDown(window, { key: 'f' }) })
  await screen.findByText('Original feedback')
  const remove = () => {
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  }
  remove()
  expect(original.remove).toHaveBeenCalledWith('feedback')
  rerender(<FeedbackWidget projectId="p" personalComments={replacement} viewerEmail="bea@example.test" />)
  await screen.findByText('Replacement feedback')
  remove()
  await screen.findByText('Current delete error')

  await act(async () => {
    if (outcome === 'success') lateDelete.resolve()
    else lateDelete.reject(new Error('Previous delete error'))
  })
  expect(screen.getByText('Replacement feedback')).toBeInTheDocument()
  expect(screen.getByText('Current delete error')).toBeInTheDocument()
  expect(screen.queryByText('Previous delete error')).toBeNull()
})

it.each(['success', 'failure'] as const)('ignores a status update %s after changing projects', async (outcome) => {
  const patch = deferred<Response>()
  let replacementReads = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') return patch.promise
    if (url.includes('projectKey=other')) {
      if (++replacementReads === 1) return new Response('[]', { status: 503 })
      return Response.json([{ ...savedFeedback('Replacement feedback'), reviewStatus: 'accepted' }])
    }
    return Response.json([savedFeedback('Original feedback')])
  }))
  const { rerender } = render(<FeedbackWidget projectId="p" />)
  await act(async () => { fireEvent.keyDown(window, { key: 'f' }) })
  await screen.findByText('Original feedback')
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }))

  rerender(<FeedbackWidget projectId="other" />)
  await screen.findByText('Could not refresh feedback')
  await act(async () => { fireEvent.focus(window) })
  await screen.findByText('Replacement feedback')
  expect(screen.getByText('1 comment · 1 ready')).toBeInTheDocument()

  await act(async () => { patch.resolve(new Response(null, { status: outcome === 'success' ? 204 : 503 })) })
  expect(screen.getByText('1 comment · 1 ready')).toBeInTheDocument()
  expect(screen.getByText('Could not refresh feedback')).toBeInTheDocument()
  expect(screen.queryByText('Could not update feedback. Try again.')).toBeNull()
})

it('drops a pending guest submission before login to a different project', async () => {
  window.localStorage.setItem('fw-crrt-author-name', 'Guest')
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) =>
    new Response('[]', { status: init?.method === 'POST' ? 401 : 200 }))
  vi.stubGlobal('fetch', fetcher)
  const { rerender } = render(<FeedbackWidget projectId="p" />)
  await selectTarget()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Draft for original project' } })
  await act(async () => { fireEvent.click(screen.getByLabelText('Send')) })
  expect(screen.getByText('Log in to leave feedback')).toBeInTheDocument()

  rerender(<FeedbackWidget projectId="other" />)
  await act(async () => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  expect(startWidgetLogin).toHaveBeenCalledWith('https://crrt.ai/api', 'other', expect.any(AbortSignal))
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  expect(screen.queryByRole('textbox')).toBeNull()
})

it.each(['failed', 'pending'] as const)('never sends a guest draft after restoring another session with a %s local login', async (state) => {
  const localLogin = deferred<typeof session>()
  vi.mocked(startWidgetLogin).mockReturnValueOnce(localLogin.promise)
  window.localStorage.setItem('fw-crrt-author-name', 'Guest')
  let privateFeed = false
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) =>
    new Response('[]', { status: privateFeed && !(init?.headers && 'Authorization' in init.headers) ? 401 : 200 }))
  vi.stubGlobal('fetch', fetcher)
  render(<FeedbackWidget projectId="p" />)
  await selectTarget()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Guest draft before restore' } })
  privateFeed = true
  await act(async () => { fireEvent.focus(window) })
  await act(async () => { fireEvent.click(screen.getByLabelText('Send')) })
  fireEvent.click(screen.getByText('Log in to CRRT'))
  if (state === 'failed') {
    await act(async () => { localLogin.reject(new Error('Popup closed')) })
    expect(screen.getByText('Popup closed')).toBeInTheDocument()
  }
  const key = widgetSessionKey('https://crrt.ai/api', 'p')
  const restored = { ...session, accessToken: `crrt_widget_${'b'.repeat(43)}`, displayName: 'Bea' }
  await act(async () => {
    writeWidgetSession(key, restored)
    window.dispatchEvent(new StorageEvent('storage', { key }))
  })
  if (state === 'pending') await act(async () => { localLogin.resolve(session) })
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
  expect(screen.queryByDisplayValue('Guest draft before restore')).toBeNull()
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(restored)
})

it('ignores a local login continuation after the composer owner changes', async () => {
  const localLogin = deferred<typeof session>()
  vi.mocked(startWidgetLogin).mockReturnValueOnce(localLogin.promise)
  window.localStorage.setItem('fw-crrt-author-name', 'Guest')
  const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response('[]'))
  vi.stubGlobal('fetch', fetcher)
  const { rerender } = render(<FeedbackWidget projectId="p" />)
  await selectTarget()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Prior owner draft' } })
  fireEvent.click(screen.getByTitle('Signed in as Guest'))
  fireEvent.click(screen.getByText('Log in to CRRT'))
  rerender(<FeedbackWidget projectId="p" viewerEmail="bea@example.test" />)
  await act(async () => { localLogin.resolve(session) })
  expect(screen.queryByDisplayValue('Prior owner draft')).toBeNull()
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
})

const viewer = 'ada@example.test'
const widgetKey = widgetSessionKey('https://crrt.ai/api', 'p')
const suppliedAdapter = (overrides = {}) => ({
  list: vi.fn().mockResolvedValue([savedFeedback('Loaded feedback')]), create: vi.fn(), update: vi.fn(), remove: vi.fn(), ...overrides,
})
const press = (label: string) => act(async () => { fireEvent.click(screen.getByLabelText(label)) })
const openSidebar = () => act(async () => { fireEvent.keyDown(window, { key: 'f' }) })
const draftText = () => document.querySelector('textarea')?.value ?? null
async function composeDraft(text: string) {
  await selectTarget()
  fireEvent.change(document.querySelector('textarea')!, { target: { value: text } })
}
/** The embedded widget polls the address every 300 ms. */
async function changePageAddress() {
  await act(async () => { window.history.pushState(null, '', '?tab=2'); await new Promise((resolve) => setTimeout(resolve, 350)) })
}
const otherTab = (init: StorageEventInit = {}) => act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: widgetKey, ...init })) })
afterEach(() => { window.history.replaceState(null, '', window.location.pathname) })

it('keeps the list and an open edit when the same viewer’s adapter is rebuilt offline', async () => {
  const adapter = suppliedAdapter()
  const { rerender } = render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail={viewer} />)
  await openSidebar()
  fireEvent.click(screen.getByRole('button', { name: 'More' }))
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Half-typed edit' } })
  const offline = suppliedAdapter({ list: vi.fn().mockRejectedValue(new Error('offline')) })
  await act(async () => { rerender(<FeedbackWidget projectId="p" personalComments={offline} viewerEmail={viewer} />) })
  expect(draftText()).toBe('Half-typed edit')
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
  expect(screen.getByText('Loaded feedback')).toBeInTheDocument()
})

it('keeps an external issue draft when the same viewer’s adapter is rebuilt', async () => {
  const externalWork = { providers: ['github' as const], prepare: async () => ({ destination: 'repo', title: 'Title', body: 'Body' }), send: vi.fn() }
  const adapter = suppliedAdapter({ externalWork })
  const { rerender } = render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail={viewer} />)
  await openSidebar()
  fireEvent.click(screen.getByRole('button', { name: 'More' }))
  fireEvent.click(screen.getByRole('button', { name: 'Send to…' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'GitHub' })) })
  fireEvent.change(screen.getByLabelText('External work description'), { target: { value: 'My issue' } })
  await act(async () => { rerender(<FeedbackWidget projectId="p" personalComments={{ ...adapter }} viewerEmail={viewer} />) })
  expect(screen.getByLabelText('External work description')).toHaveValue('My issue')
})

it.each(['adapter', 'page address'])('finishes a send once when the %s changes meanwhile', async (change) => {
  const saved = deferred<WireComment>()
  const adapter = suppliedAdapter({ create: vi.fn(() => saved.promise) })
  const { rerender } = render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail={viewer} />)
  await composeDraft('Send me once')
  await press('Send')
  if (change === 'adapter') rerender(<FeedbackWidget projectId="p" personalComments={{ ...adapter }} viewerEmail={viewer} />)
  else await changePageAddress()
  expect(screen.getByLabelText('Send')).toBeDisabled()
  await act(async () => { saved.resolve({ ...savedFeedback('Send me once'), id: 'sent' }) })
  expect(draftText()).toBeNull()
  expect(adapter.create).toHaveBeenCalledTimes(1)
})

it('rolls back a refused approval after the page address changes', async () => {
  const patch = deferred<Response>()
  let reads = 0
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'PATCH' ? patch.promise
    : ++reads === 1 ? Response.json([savedFeedback('Item')]) : new Response('', { status: 503 })))
  render(<FeedbackWidget projectId="p" />)
  await openSidebar()
  fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
  await changePageAddress()
  await act(async () => { patch.resolve(new Response('', { status: 503 })) })
  await act(async () => { window.history.replaceState(null, '', window.location.pathname); await new Promise((resolve) => setTimeout(resolve, 350)) })
  expect(screen.getByText(/^1 comment · /)).not.toHaveTextContent('1 ready')
})

it('shows a slow first load after a later refresh failed, but not after one succeeded', async () => {
  const first = deferred<WireComment[]>()
  const adapter = suppliedAdapter({ list: vi.fn().mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('offline')).mockResolvedValue([savedFeedback('Newest')]) })
  render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail={viewer} />)
  await openSidebar()
  await act(async () => { fireEvent.focus(window) })
  await act(async () => { first.resolve([savedFeedback('Slow first load')]) })
  expect(screen.getByText('Slow first load')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
  const slow = deferred<WireComment[]>()
  adapter.list.mockReturnValueOnce(slow.promise)
  await act(async () => { fireEvent.focus(window) })
  await act(async () => { fireEvent.focus(window) })
  await act(async () => { slow.resolve([savedFeedback('Outdated')]) })
  expect(screen.getByText('Newest')).toBeInTheDocument()
})

it('sends in browsers without AbortSignal.throwIfAborted', async () => {
  const native = AbortSignal.prototype.throwIfAborted
  AbortSignal.prototype.throwIfAborted = undefined as never
  try {
    const adapter = suppliedAdapter({ create: vi.fn().mockResolvedValue(savedFeedback('Sent')) })
    render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail={viewer} />)
    await composeDraft('Sent')
    await press('Send')
    expect(adapter.create).toHaveBeenCalledTimes(1)
  } finally { AbortSignal.prototype.throwIfAborted = native }
})

it('sends a guest draft once when the page address changes during sign-in', async () => {
  window.localStorage.setItem('fw-crrt-author-name', 'Guest')
  const popup = deferred<typeof session>()
  vi.mocked(startWidgetLogin).mockReturnValueOnce(popup.promise)
  const sent: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json([])
    if (!('Authorization' in init.headers!)) return new Response('{}', { status: 401 })
    sent.push(JSON.parse(init.body as string).body)
    return Response.json({ id: 'sent' })
  }))
  render(<FeedbackWidget projectId="p" />)
  await composeDraft('Guest draft')
  await press('Send')
  fireEvent.click(screen.getByText('Log in to CRRT'))
  await changePageAddress()
  await act(async () => { popup.resolve(session) })
  expect(sent).toEqual(['Guest draft'])
  expect(draftText()).toBeNull()
})

it('keeps a guest draft unsent after signing in from the Agent panel', async () => {
  window.localStorage.setItem('fw-crrt-author-name', 'Guest')
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.includes('/agent/eligibility') ? { state: 'ready', comments: [] } : [])))
  render(<FeedbackWidget projectId="p" />)
  await composeDraft('Guest draft')
  await act(async () => { fireEvent.keyDown(window, { key: 'A', shiftKey: true }) })
  await act(async () => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  expect(draftText()).toBe('Guest draft')
  expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => init?.method === 'POST' && String(url).endsWith('/public/comments'))).toHaveLength(0)
})

it.each([200, 401])('settles a guest send answered %s after they sign in', async (status) => {
  window.localStorage.setItem('fw-crrt-author-name', 'Guest')
  const reply = deferred<Response>()
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST' ? reply.promise : Response.json([])))
  render(<FeedbackWidget projectId="p" />)
  await composeDraft('Guest draft')
  await press('Send')
  fireEvent.click(screen.getByTitle('Signed in as Guest'))
  await act(async () => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  await act(async () => { reply.resolve(new Response('{}', { status })) })
  expect(screen.queryByRole('dialog')).toBeNull()
  if (status === 200) expect(draftText()).toBeNull()
  else { expect(draftText()).toBe('Guest draft'); expect(screen.getByLabelText('Send')).toBeEnabled() }
})

it.each(['a send', 'a refresh', 'another tab'])('keeps the draft and asks to sign in again when %s finds the session refused', async (source) => {
  writeWidgetSession(widgetKey, session)
  let refused = false
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.headers && 'Authorization' in init.headers) return refused ? new Response('{}', { status: 401 }) : Response.json([savedFeedback('Private feedback')])
    return new Response('[]', { status: 401 })
  }))
  render(<FeedbackWidget projectId="p" />)
  await openSidebar()
  expect(screen.getByText('Private feedback')).toBeInTheDocument()
  await composeDraft('Typed for minutes')
  refused = true
  if (source === 'a send') await press('Send')
  else if (source === 'a refresh') await act(async () => { fireEvent.focus(window) })
  else { writeWidgetSession(widgetKey, null); await otherTab({ newValue: '"expired"' }); await otherTab({ oldValue: '"expired"' }) }
  expect(draftText()).toBe('Typed for minutes')
  expect(screen.getByLabelText('Send')).toBeEnabled()
  expect(screen.getByRole('alert')).toHaveTextContent('Session expired. Log in to CRRT again.')
  const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(posts()).toHaveLength(source === 'a send' ? 1 : 0)
  await openSidebar()
  expect(screen.queryByText('Private feedback')).toBeNull()

  await otherTab()
  expect(draftText()).toBeNull()
})

it('never posts a draft whose screenshot was still encoding when the viewer changed', async () => {
  const adapter = suppliedAdapter()
  const { rerender } = render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail={viewer} />)
  await composeDraft('Previous draft')
  fireEvent.click(screen.getByLabelText('Send'))
  rerender(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail="bea@example.test" />)
  await act(async () => {})
  expect(adapter.create).not.toHaveBeenCalled()
})

it.each(['edit', 'delete', 'create', 'approval'] as const)('does not undo a confirmed %s with a list requested before it', async (write) => {
  const row = savedFeedback('Saved feedback'), older = deferred<WireComment[]>()
  const answer = write === 'edit' ? [{ ...row, body: 'Rewritten' }] : write === 'delete' ? [] : write === 'create' ? [{ ...row, id: 'new', body: 'New feedback' }, row] : [{ ...row, reviewStatus: 'accepted' as const }]
  const list = vi.fn().mockResolvedValueOnce([row]).mockReturnValueOnce(older.promise).mockResolvedValue(answer)
  const adapter = write === 'approval' ? undefined : { ...suppliedAdapter(), list, update: vi.fn(), remove: vi.fn(), create: vi.fn().mockResolvedValue({ id: 'new' }) }
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => Response.json(init?.method ? {} : await list())))
  window.localStorage.setItem('fw-crrt-author-name', 'Guest')
  render(<FeedbackWidget projectId="p" personalComments={adapter} viewerEmail={adapter && viewer} />)
  await openSidebar()
  if (write === 'create') await composeDraft('New feedback')
  await act(async () => { fireEvent.focus(window) })
  if (write === 'create') await press('Send')
  else if (write === 'approval') await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Approve' })) })
  else {
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: write === 'edit' ? 'Edit' : 'Delete' })) })
    if (write === 'edit') {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Rewritten' } })
      await act(async () => { fireEvent.click(screen.getByText('Save')) })
    }
  }
  expect(list).toHaveBeenCalledTimes(2)
  await act(async () => { older.resolve([row]) })
  if (write === 'create') await openSidebar()
  expect(list).toHaveBeenCalledTimes(3)
  if (write === 'approval') expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  else expect([screen.queryByText('Rewritten'), screen.queryByText('Saved feedback'), screen.queryByText('New feedback')].map(Boolean)).toEqual([write === 'edit', write === 'create', write === 'create'])
})

it.each(['public', 'private'] as const)('keeps an edit refused by an expired session while a %s comment is still shown', async (kind) => {
  writeWidgetSession(widgetKey, session)
  let refused = false
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/agent/eligibility')) return Response.json({ state: 'ready', comments: [] })
    const signedIn = init?.headers && 'Authorization' in init.headers
    if (signedIn ? refused : kind === 'private') return new Response('{}', { status: 401 })
    return Response.json(init?.method ? {} : [{ ...savedFeedback('Saved feedback'), editable: true }])
  }))
  render(<FeedbackWidget projectId="p" />)
  await openSidebar()
  fireEvent.click(screen.getByRole('button', { name: 'More' }))
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Long rewrite' } })
  const save = () => act(async () => { fireEvent.click(screen.getByText('Save')) })
  refused = true
  await save()
  expect(screen.getByRole('alert')).toHaveTextContent('Session expired. Log in to CRRT again.')
  if (kind === 'public') {
    expect(draftText()).toBe('Long rewrite')
    await save()
    expect(draftText()).toBe('Long rewrite')
  } else expect(draftText()).toBeNull()

  refused = false
  await act(async () => { fireEvent.keyDown(window, { key: 'A', shiftKey: true }) })
  await act(async () => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  await openSidebar()
  expect(window.localStorage.getItem(widgetKey)).toContain('Ada')
  expect(draftText()).toBe(kind === 'public' ? 'Long rewrite' : null)
  if (kind === 'private') return
  writeWidgetSession(widgetKey, null)
  await otherTab()
  expect(draftText()).toBeNull()
})
