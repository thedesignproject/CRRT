import * as React from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const shot = vi.hoisted(() => ({ encode: async (): Promise<{ base64: string; mimeType: string } | null> => null }))
vi.mock('../lib/widgetLogin', async (original) => ({ ...await original<typeof import('../lib/widgetLogin')>(), startWidgetLogin: vi.fn() }))
vi.mock('../lib/screenshotCapture', () => ({ useScreenshotCapture: () => ({ image: null, previewUrl: null, status: 'idle', capture: vi.fn(), clear: vi.fn(), toBase64: () => shot.encode() }) }))
import { startWidgetLogin, type WidgetLoginSession } from '../lib/widgetLogin'
import { FeedbackWidget } from '../components/FeedbackWidget'
import type { FeedbackWidgetProps } from '../components/FeedbackWidget/types'
import { widgetSessionKey, writeWidgetSession } from '../lib/widgetSessionStorage'

// React 18 and its types have no <Activity>.
const { Activity } = React as { Activity?: React.ComponentType<{ mode: 'visible' | 'hidden'; children: React.ReactNode }> }
const key = widgetSessionKey('https://crrt.ai/api', 'p')
const account = (letter: string, personId?: string): WidgetLoginSession => ({
  accessToken: `crrt_widget_${letter.repeat(43)}`, displayName: 'ada', expiresAt: '2099-01-01', personId,
})
const ada = account('a', 'ada-id'), bea = account('b', 'bea-id')
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
let answer: (init: RequestInit) => Response | Promise<Response>
let screenshot: ReturnType<typeof deferred<{ base64: string; mimeType: string } | null>>
const posts = () => vi.mocked(fetch).mock.calls.filter(([url, init]) => init?.method === 'POST' && String(url).endsWith('/public/comments')).map(([, init]) => init!)
const draft = () => document.querySelector('textarea')?.value ?? null
const holdScreenshot = () => { screenshot = deferred(); shot.encode = () => screenshot.promise }
const finishScreenshot = () => act(async () => { screenshot.resolve({ base64: 'eA==', mimeType: 'image/png' }) })
const press = () => act(async () => { fireEvent.click(screen.getByLabelText(/^(Send|Add feedback)$/)) })
const otherTab = () => act(async () => { window.dispatchEvent(new StorageEvent('storage', { key })) })
const saved = { id: 'sent', projectId: 'p', pageUrl: '', selector: 'body', x: 1, y: 1, body: 'saved', reviewStatus: 'open' as const, createdAt: '2026-12-29T00:00:00Z' }
const adapter = () => ({ list: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue(saved), update: vi.fn(), remove: vi.fn() })
const Widget = (props: Partial<FeedbackWidgetProps>) => <FeedbackWidget projectId="p" {...props} />
const boundary = (mode: 'visible' | 'hidden', props: Partial<FeedbackWidgetProps> = {}) => {
  const Boundary = Activity!
  return <Boundary mode={mode}><Widget {...props} /></Boundary>
}
async function compose(text = 'My draft') {
  const target = document.createElement('article'); target.dataset.removalTarget = ''; document.body.appendChild(target)
  if (document.body.style.cursor !== 'crosshair') await act(async () => { fireEvent.keyDown(window, { key: 'c' }) })
  await act(async () => { fireEvent.click(target, { clientX: 60, clientY: 60 }) })
  if (document.querySelector('textarea')) fireEvent.change(document.querySelector('textarea')!, { target: { value: text } })
}

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (name: string) => storage.get(name) ?? null, setItem: (name: string, value: string) => storage.set(name, value), removeItem: (name: string) => storage.delete(name), clear: () => storage.clear() })
  localStorage.setItem('fw-crrt-author-name', 'Guest')
  shot.encode = async () => null
  answer = () => Response.json({ id: 'sent' })
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST' ? answer(init) : Response.json([])))
})
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals()
  document.querySelectorAll('[data-removal-target]').forEach((node) => node.remove())
  window.history.replaceState(null, '', '/')
})

// --- Removed for good ---

it.each(['guest', 'signed in'])('sends a comment once when the app removes the widget while its screenshot is prepared (%s)', async (who) => {
  if (who === 'signed in') writeWidgetSession(key, ada)
  window.history.replaceState(null, '', '/written-here')
  const view = render(<Widget />)
  await compose('Sent before leaving')
  holdScreenshot()
  await press()
  view.unmount()
  window.history.replaceState(null, '', '/next-page')
  const error = vi.spyOn(console, 'error')
  vi.useFakeTimers()
  await finishScreenshot()
  expect(posts()).toHaveLength(1)
  expect(JSON.parse(posts()[0].body as string)).toMatchObject({ projectKey: 'p', body: 'Sent before leaving', pageUrl: expect.stringContaining('/written-here'), imageBase64: 'eA==' })
  expect(new Headers(posts()[0].headers).get('Authorization')).toBe(who === 'signed in' ? `Bearer ${ada.accessToken}` : null)
  expect(vi.getTimerCount()).toBe(0)
  expect(error).not.toHaveBeenCalled()
})

it.each([
  ['signed out', ada, null], ['switched accounts', ada, bea], ['signed in as someone after a guest', null, bea],
] as const)('sends nothing when the person %s and the widget is removed while the screenshot is prepared', async (_what, before, after) => {
  writeWidgetSession(key, before)
  const view = render(<Widget />)
  await compose()
  holdScreenshot()
  await press()
  writeWidgetSession(key, after)
  view.unmount()
  await finishScreenshot()
  expect(posts()).toHaveLength(0)
})

it('sends nothing when a sign-out after the removal comes from another tab', async () => {
  writeWidgetSession(key, ada)
  const view = render(<Widget />)
  await compose()
  holdScreenshot()
  await press()
  view.unmount()
  writeWidgetSession(key, null)
  await finishScreenshot()
  expect(posts()).toHaveLength(0)
})

it.each(['project', 'API', 'viewer'])('sends nothing when the %s changed before the widget was removed', async (what) => {
  const view = render(<Widget />)
  await compose()
  holdScreenshot()
  await press()
  view.rerender(<Widget {...what === 'project' ? { projectId: 'other' } : what === 'API' ? { apiBase: 'https://other.test/api' } : { viewerEmail: 'bea@example.test' }} />)
  view.unmount()
  await finishScreenshot()
  expect(posts()).toHaveLength(0)
})

it.each(['an adapter', 'a viewer'])('sends nothing after removal when the app supplies %s, because removal can mean a sign-out', async (kind) => {
  const personalComments = adapter()
  const view = render(<Widget viewerEmail="ada@example.test" personalComments={kind === 'an adapter' ? personalComments : undefined} />)
  await compose()
  holdScreenshot()
  await press()
  view.unmount()
  await finishScreenshot()
  expect(personalComments.create).not.toHaveBeenCalled()
  expect(posts()).toHaveLength(0)
})

it('sends nothing when the widget is removed at the name prompt', async () => {
  localStorage.clear()
  const view = render(<Widget />)
  await compose()
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  view.unmount()
  await act(async () => {})
  expect(posts()).toHaveLength(0)
})

it.each([200, 401, 500])('leaves a request answered %s after removal alone', async (status) => {
  const reply = deferred<Response>()
  answer = () => reply.promise
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error')
  const view = render(<Widget />)
  await compose()
  await press()
  view.unmount()
  vi.useFakeTimers()
  await act(async () => { reply.resolve(new Response('{}', { status })) })
  expect(posts()).toHaveLength(1)
  expect(vi.getTimerCount()).toBe(0)
  expect(error).not.toHaveBeenCalled()
})

const conversation = (onComment: () => Promise<void>) => ({
  containerSelector: 'body', feedback: [], selection: '', authorName: 'Ada', onClearSelection: vi.fn(), onComment: vi.fn(onComment), errorMessage: (cause: unknown) => (cause as Error).message,
})
it('sends a document note once and leaves the document alone after removal', async () => {
  const reply = deferred<void>()
  const host = conversation(() => reply.promise)
  const view = render(<Widget conversation={host} />)
  await compose('A note')
  await press()
  view.unmount()
  host.onClearSelection.mockClear()
  await act(async () => { reply.resolve() })
  expect(host.onComment).toHaveBeenCalledOnce()
  expect(host.onClearSelection).not.toHaveBeenCalled()
})

// --- Hidden by <Activity> and shown again ---

it.skipIf(!Activity).each(['before', 'after'])('clears the draft when a send succeeds and the widget is shown again %s the reply', async (shownAgain) => {
  const reply = deferred<Response>()
  answer = () => reply.promise
  const view = render(boundary('visible'))
  await compose()
  await press()
  await act(async () => { view.rerender(boundary('hidden')) })
  if (shownAgain === 'before') await act(async () => { view.rerender(boundary('visible')) })
  if (shownAgain === 'before') expect(screen.getByLabelText(/^(Send|Add feedback)$/)).toBeDisabled()
  await act(async () => { reply.resolve(Response.json({ id: 'sent' })) })
  await act(async () => { view.rerender(boundary('visible')) })
  expect(draft()).toBeNull()
  expect(document.body.innerHTML.includes('Saved. Drop another')).toBe(shownAgain === 'before')
  await compose('Next one')
  expect(screen.getByLabelText(/^(Send|Add feedback)$/)).toBeEnabled()
  expect(posts()).toHaveLength(1)
})

it.skipIf(!Activity)('keeps the draft with an error and a working Send when a send fails while hidden', async () => {
  const reply = deferred<Response>()
  answer = () => reply.promise
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const view = render(boundary('visible'))
  await compose()
  await press()
  await act(async () => { view.rerender(boundary('hidden')) })
  await act(async () => { reply.resolve(new Response('{}', { status: 500 })) })
  await act(async () => { view.rerender(boundary('visible')) })
  expect(draft()).toBe('My draft')
  expect(screen.getByRole('alert')).toHaveTextContent('Could not send feedback. Try again.')
  answer = () => Response.json({ id: 'sent' })
  await press()
  expect(posts()).toHaveLength(2)
  expect(draft()).toBeNull()
})

it.skipIf(!Activity)('sends once when hidden while the screenshot is prepared', async () => {
  writeWidgetSession(key, ada)
  const view = render(boundary('visible'))
  await compose()
  holdScreenshot()
  await press()
  await act(async () => { view.rerender(boundary('hidden')) })
  await finishScreenshot()
  await act(async () => { view.rerender(boundary('visible')) })
  expect(posts()).toHaveLength(1)
  expect(draft()).toBeNull()
})

it.skipIf(!Activity)('asks to send again when an adapter widget is hidden while the screenshot is prepared', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const props = { personalComments: adapter(), viewerEmail: 'ada@example.test' }
  const view = render(boundary('visible', props))
  await compose()
  holdScreenshot()
  await press()
  await act(async () => { view.rerender(boundary('hidden', props)) })
  await finishScreenshot()
  expect(props.personalComments.create).not.toHaveBeenCalled()
  await act(async () => { view.rerender(boundary('visible', props)) })
  expect(draft()).toBe('My draft')
  expect(screen.getByRole('alert')).toHaveTextContent('Could not send feedback. Try again.')
  await press()
  expect(props.personalComments.create).toHaveBeenCalledOnce()
})

it.skipIf(!Activity)('clears a document note sent while hidden', async () => {
  const reply = deferred<void>()
  const host = conversation(() => reply.promise)
  const view = render(boundary('visible', { conversation: host }))
  await compose('A note')
  await press()
  await act(async () => { view.rerender(boundary('hidden', { conversation: host })) })
  await act(async () => { reply.resolve() })
  await act(async () => { view.rerender(boundary('visible', { conversation: host })) })
  expect(draft()).toBeNull()
  expect(host.onComment).toHaveBeenCalledOnce()
})

const stages = ['draft', 'screenshot', 'request'] as const
it.skipIf(!Activity).each(stages.flatMap((stage) => (['signs out', 'switches accounts', 'signs in after a guest'] as const).map((what) => [what, stage] as const)))(
  'shows and sends nothing of the previous person when someone %s in another tab while hidden (%s)', async (what, stage) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    writeWidgetSession(key, what === 'signs in after a guest' ? null : ada)
    const reply = deferred<Response>()
    answer = () => reply.promise
    const view = render(boundary('visible'))
    await compose('Private draft')
    if (stage !== 'request') holdScreenshot()
    if (stage !== 'draft') await press()
    await act(async () => { view.rerender(boundary('hidden')) })
    writeWidgetSession(key, what === 'signs out' ? null : bea)
    await otherTab()
    if (stage === 'screenshot') await finishScreenshot()
    await act(async () => { view.rerender(boundary('visible')) })
    expect(draft()).toBeNull()
    await act(async () => { reply.resolve(new Response('{}', { status: 500 })) })
    expect(draft()).toBeNull()
    expect(screen.queryByText('Could not send feedback. Try again.')).toBeNull()
    expect(posts()).toHaveLength(stage === 'request' ? 1 : 0)
  })

it.skipIf(!Activity).each(stages.flatMap((stage) => (['project', 'viewer', 'adapter'] as const).map((what) => [what, stage] as const)))(
  'drops the draft when the %s changes while hidden (%s), also when it changes back', async (what, stage) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const reply = deferred<Response>()
    answer = () => reply.promise
    const next = { project: { projectId: 'other' }, viewer: { viewerEmail: 'bea@example.test' }, adapter: { personalComments: adapter() } }[what]
    const view = render(boundary('visible'))
    await compose('Private draft')
    if (stage !== 'request') holdScreenshot()
    if (stage !== 'draft') await press()
    await act(async () => { view.rerender(boundary('hidden')) })
    await act(async () => { view.rerender(boundary('hidden', next)) })
    if (stage === 'screenshot') await finishScreenshot()
    await act(async () => { reply.resolve(Response.json({ id: 'sent' })) })
    await act(async () => { view.rerender(boundary('hidden')) })
    await act(async () => { view.rerender(boundary('visible')) })
    expect(draft()).toBeNull()
    expect(posts()).toHaveLength(stage === 'request' ? 1 : 0)
    await compose('Mine')
    expect(screen.getByLabelText(/^(Send|Add feedback)$/)).toBeEnabled()
  })

it.skipIf(!Activity)('resets the recorder hint and the launcher hover when hidden', async () => {
  const view = render(boundary('visible'))
  await compose()
  const launcher = screen.getByLabelText('Open CRRT menu')
  await act(async () => { fireEvent.click(screen.getByLabelText('Record screen')) })
  fireEvent.mouseOver(launcher)
  fireEvent.mouseOut(launcher, { relatedTarget: document.body })
  expect(document.body).toHaveTextContent('Open the CRRT Chrome extension')
  expect(document.body.innerHTML).toContain('translateY(-1px) scale(1.02)')
  await act(async () => { view.rerender(boundary('hidden')) })
  await act(async () => { view.rerender(boundary('visible')) })
  expect(document.body).not.toHaveTextContent('Open the CRRT Chrome extension')
  expect(document.body.innerHTML).not.toContain('translateY(-1px) scale(1.02)')
})

// --- A session expires and someone signs in again in this tab ---

it.each([
  ['the same person', 1, account('b', 'ada-id')],
  ['a different person', 0, bea],
  ['someone the server does not identify', 0, account('b')],
] as const)('after an expired session and a sign-in by %s, sends the waiting draft %i times', async (_who, times, next) => {
  writeWidgetSession(key, ada)
  let expired = false
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => new Response(init?.method === 'POST' ? '{"id":"sent"}' : '[]', {
    status: !expired || new Headers(init?.headers).get('Authorization') === `Bearer ${next.accessToken}` ? 200 : 401,
  })))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  render(<Widget />)
  await compose('Typed before it expired')
  expired = true
  await press()
  expect(draft()).toBe('Typed before it expired')
  await press()
  expect(screen.getByText('Log in to leave feedback')).toBeInTheDocument()
  vi.mocked(startWidgetLogin).mockResolvedValue(next)
  await act(async () => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  expect(screen.queryByRole('dialog')).toBeNull()
  const sent = posts().filter((init) => new Headers(init.headers).get('Authorization') === `Bearer ${next.accessToken}`)
  // Send had asked for the sign-in, so the same person's draft goes out once.
  expect(sent).toHaveLength(times)
  expect(draft()).toBeNull()
})

it.each([['same', 'Typed before it expired'], ['different', null]])('after an expired session, signing in from the Agent panel as the %s person leaves the draft at %s', async (who, expected) => {
  writeWidgetSession(key, ada)
  let expired = false
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/agent/eligibility')) return Response.json({ state: 'ready', comments: [] })
    return new Response('[]', { status: expired && new Headers(init?.headers).get('Authorization') === `Bearer ${ada.accessToken}` ? 401 : 200 })
  }))
  render(<Widget />)
  await compose('Typed before it expired')
  expired = true
  await act(async () => { fireEvent.focus(window) })
  expect(draft()).toBe('Typed before it expired')
  vi.mocked(startWidgetLogin).mockResolvedValue(who === 'same' ? account('b', 'ada-id') : bea)
  await act(async () => { fireEvent.keyDown(window, { key: 'A', shiftKey: true }) })
  await act(async () => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  expect(draft()).toBe(expected)
  expect(posts()).toHaveLength(0)
})

// --- Hidden while the session expires ---

const showAgain = async (view: ReturnType<typeof render>) => act(async () => { view.rerender(boundary('visible')) })
it.skipIf(!Activity).each(stages)('keeps the draft and asks to sign in again when the session expires while hidden (%s)', async (stage) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T10:00:00Z') })
  writeWidgetSession(key, { ...ada, expiresAt: '2026-12-29T11:00:00Z' })
  const reply = deferred<Response>()
  answer = () => reply.promise
  const view = render(boundary('visible'))
  await compose('Typed before it expired')
  if (stage === 'screenshot') holdScreenshot()
  if (stage !== 'draft') await press()
  await act(async () => { view.rerender(boundary('hidden')) })
  vi.setSystemTime(new Date('2026-12-29T12:00:00Z'))
  if (stage === 'screenshot') await finishScreenshot()
  await act(async () => { reply.resolve(new Response('{}', { status: 500 })) })
  await showAgain(view)
  expect(draft()).toBe('Typed before it expired')
  expect(screen.getByLabelText('Send')).toBeEnabled()
  expect(screen.getByRole('alert')).toHaveTextContent('Session expired. Log in to CRRT again.')
  expect(posts()).toHaveLength(stage === 'request' ? 1 : 0)
})

it.skipIf(!Activity).each([
  ['the same person', 1, account('b', 'ada-id')], ['a different person', 0, bea],
] as const)('after a session expired while hidden and a sign-in by %s, sends the waiting draft %i times', async (_who, times, next) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T10:00:00Z') })
  writeWidgetSession(key, { ...ada, expiresAt: '2026-12-29T11:00:00Z' })
  const view = render(boundary('visible'))
  await compose('Typed before it expired')
  localStorage.setItem('fw-crrt-author-name', '')
  await act(async () => { view.rerender(boundary('hidden')) })
  vi.setSystemTime(new Date('2026-12-29T12:00:00Z'))
  await showAgain(view)
  await press()
  vi.mocked(startWidgetLogin).mockResolvedValue(next)
  await act(async () => { fireEvent.click(screen.getByText('Log in to CRRT')) })
  expect(posts()).toHaveLength(times)
  expect(draft()).toBeNull()
})

it.skipIf(!Activity).each([['a sign-out', null], ['another account', bea]] as const)('clears the draft after %s while hidden, also once the old session would have expired', async (_what, next) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T10:00:00Z') })
  writeWidgetSession(key, { ...ada, expiresAt: '2026-12-29T11:00:00Z' })
  const view = render(boundary('visible'))
  await compose('Private draft')
  await act(async () => { view.rerender(boundary('hidden')) })
  writeWidgetSession(key, next)
  vi.setSystemTime(new Date('2026-12-29T12:00:00Z'))
  await showAgain(view)
  expect(draft()).toBeNull()
})

// --- Suspended by a neighbour, then removed or shown again ---

function suspendable(props: Partial<FeedbackWidgetProps>) {
  let release!: () => void, waiting: Promise<void> | null = null
  const Neighbour = () => { if (waiting) throw waiting; return null }
  const tree = (present = true) => <React.StrictMode>{present && <React.Suspense fallback="Loading"><Neighbour /><Widget {...props} /></React.Suspense>}</React.StrictMode>
  const view = render(tree())
  return {
    suspend: () => { waiting = new Promise((done) => { release = done }); return act(async () => { view.rerender(tree()) }) },
    resume: () => { waiting = null; return act(async () => { release(); view.rerender(tree()) }) },
    remove: () => act(async () => { view.rerender(tree(false)) }),
  }
}

it.each([['removed', 0], ['shown again', 1]] as const)('when a suspended widget is %s, finishes a document note %i times', async (then, times) => {
  const reply = deferred<void>()
  const host = conversation(() => reply.promise)
  const view = suspendable({ conversation: host })
  await compose('A note')
  await press()
  await view.suspend()
  expect(document.body).toHaveTextContent('Loading')
  if (then === 'removed') await view.remove()
  host.onClearSelection.mockClear()
  await act(async () => { reply.resolve() })
  expect(host.onClearSelection).toHaveBeenCalledTimes(times)
  if (then === 'removed') return
  await view.resume()
  expect(draft()).toBeNull()
})

it('opens no tracker page once a suspended widget is removed', async () => {
  const open = vi.fn()
  vi.stubGlobal('open', open)
  const prepared = deferred<{ destination: string; title: string; body: string; existingUrl: string }>()
  const personalComments = { ...adapter(), list: vi.fn().mockResolvedValue([{ ...saved, pageUrl: window.location.href }]), externalWork: { providers: ['github' as const], prepare: vi.fn(() => prepared.promise), send: vi.fn() } }
  const view = suspendable({ personalComments })
  await act(async () => { fireEvent.keyDown(window, { key: 'f' }) })
  fireEvent.click(screen.getByRole('button', { name: 'More' }))
  fireEvent.click(screen.getByRole('button', { name: 'Send to…' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'GitHub' })) })
  expect(personalComments.externalWork.prepare).toHaveBeenCalledOnce()
  await view.suspend()
  await view.remove()
  await act(async () => { prepared.resolve({ destination: '', title: '', body: '', existingUrl: 'https://tracker.example.test/1' }) })
  expect(open).not.toHaveBeenCalled()
})

// --- Rendered into an element that is not on the page ---

it('sends after Strict Mode mounts it in an element that joins the page later', async () => {
  const container = document.createElement('div')
  render(<React.StrictMode><Widget /></React.StrictMode>, { container })
  document.body.append(container)
  await compose()
  await press()
  expect(posts()).toHaveLength(1)
  expect(draft()).toBeNull()
  container.remove()
})

it.skipIf(!Activity)('sends after its element was off the page while <Activity> hid it', async () => {
  const container = document.body.appendChild(document.createElement('div'))
  const view = render(boundary('visible'), { container })
  await compose()
  container.remove()
  await act(async () => { view.rerender(boundary('hidden')) })
  document.body.append(container)
  await showAgain(view)
  await press()
  expect(posts()).toHaveLength(1)
  expect(draft()).toBeNull()
  container.remove()
})
