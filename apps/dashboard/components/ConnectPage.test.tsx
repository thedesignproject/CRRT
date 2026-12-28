import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('./LoginPage', () => ({ LoginPage: ({ continuationPath }: { continuationPath: string }) => <div>Login {continuationPath}</div> }))
import { useConnectionPopup } from '../hooks/useConnectionPopup'
import { heldConnection, readConnectionLink } from '../lib/connection-link'
import { ConnectPage } from './ConnectPage'

const search = (provider = 'github') => `?${new URLSearchParams({ provider, connectCode: 'code', connectState: 'state' })}`
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const review = { account: '@acme', repositoryCount: 2, projectKey: 'web', projectName: 'Web app', confirmation: 'sealed' }
const fetcher = vi.fn(), replace = vi.fn()
const sent = () => fetcher.mock.calls.map(([url, init]) => [url, init.headers.Authorization, JSON.parse(init.body)])
const page = (accessToken: string | null = 'session') => <ConnectPage apiBase="/api" accessToken={accessToken} email="me@example.test" />
const open = (query: string, opener: unknown = null) => {
  window.history.replaceState({}, '', `/connect${query}`)
  readConnectionLink()
  Object.defineProperty(window, 'opener', { configurable: true, value: opener })
}

beforeEach(() => { fetcher.mockReset(); replace.mockReset(); vi.stubGlobal('fetch', fetcher); vi.spyOn(window.location, 'replace').mockImplementation(replace) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); sessionStorage.clear(); vi.useRealTimers(); Object.defineProperty(window, 'opener', { configurable: true, value: null }) })

it('shows the account, project and signed-in user before connecting anything', async () => {
  open(search())
  fetcher.mockResolvedValueOnce(reply(review))
  const view = render(page())
  expect(screen.getByRole('status', { name: 'Checking the connection' })).toBeInTheDocument()
  expect(await screen.findByText('@acme (2 repositories)')).toBeInTheDocument()
  expect(screen.getByText('Web app')).toBeInTheDocument()
  expect(screen.getByText('me@example.test')).toBeInTheDocument()
  expect(screen.getByText(/close this page and nothing will be connected/)).toBeInTheDocument()
  expect(sent()).toEqual([['/api/v1/integrations/complete', 'Bearer session', { provider: 'github', code: 'code', state: 'state' }]])

  // The provider code works once, so a refreshed session keeps the same review.
  view.rerender(page('refreshed'))
  fetcher.mockResolvedValueOnce(reply({}))
  fireEvent.click(screen.getByRole('button', { name: 'Connect GitHub' }))
  expect(screen.getByRole('button', { name: 'Connecting…' })).toBeDisabled()
  expect(await screen.findByRole('heading', { name: 'GitHub connected' })).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Return to your agent to choose a repository.')
  expect(sent()[1]).toEqual(['/api/v1/integrations/complete', 'Bearer refreshed', { confirmation: 'sealed', confirmed: true }])
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it.each([
  ['linear', 'Linear', { ...review, account: 'Acme', repositoryCount: undefined }, 'Acme'],
  ['jira', 'Jira', { ...review, account: 'Acme Jira', repositoryCount: undefined }, 'Acme Jira'],
])('confirms %s and keeps the choice available after a failure', async (provider, name, body, account) => {
  open(search(provider))
  fetcher.mockResolvedValueOnce(reply(body)).mockResolvedValueOnce(reply({ error: 'The connection could not be finished.' }, 502)).mockResolvedValueOnce(reply({}))
  render(page())
  expect(await screen.findByText(account)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: `Connect ${name}` }))
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be finished')
  fireEvent.click(screen.getByRole('button', { name: `Connect ${name}` }))
  expect(await screen.findByRole('status')).toHaveTextContent('Return to your agent or to CRRT.')
})

it('explains a refusal and offers nothing to confirm', async () => {
  open(search())
  fetcher.mockResolvedValueOnce(reply({ error: 'A different CRRT account started this connection.' }, 403))
  render(page())
  expect(await screen.findByRole('alert')).toHaveTextContent('A different CRRT account started this connection.')
  expect(screen.getByRole('heading', { name: 'Connection not finished' })).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
})

it('leaves nothing to reuse after a refusal, in the page or its address', async () => {
  open(search())
  fetcher.mockResolvedValueOnce(reply({ error: 'A different CRRT account started this connection.' }, 403))
  const view = render(page())
  await screen.findByRole('alert')
  expect(heldConnection()).toBeNull()
  expect(window.location.href).toBe(`${window.location.origin}/connect`)
  // A clean load also drops the first address from the browser's own record of this page.
  expect(replace).toHaveBeenCalledExactlyOnceWith('/connect')
  view.unmount()
  open('')
  const reloaded = render(page('starter'))
  expect(screen.getByRole('alert')).toHaveTextContent('A different CRRT account started this connection.')
  reloaded.unmount()
  open('')
  render(page('starter'))
  expect(screen.getByRole('alert')).toHaveTextContent('start again from CRRT or your agent')
  expect(fetcher).toHaveBeenCalledOnce()
})

it('asks for sign-in without putting the link in an address, then continues in this tab', async () => {
  open(search())
  const signedOut = render(page(null))
  expect(screen.getByText(/Login/).textContent).toBe('Login /connect')
  expect(fetcher).not.toHaveBeenCalled()
  signedOut.unmount()
  fetcher.mockResolvedValueOnce(reply(review))
  render(page())
  expect(await screen.findByText('@acme (2 repositories)')).toBeInTheDocument()
  expect(sent()[0][2]).toEqual({ provider: 'github', code: 'code', state: 'state' })
})

it('lets people choose the repository here when there is no settings page to return to', async () => {
  open(search())
  const site = { owner: 'acme', name: 'site', repoUrl: 'https://github.com/acme/site' }
  fetcher.mockResolvedValueOnce(reply(review))
    .mockResolvedValueOnce(reply({ installationToken: 'proof', repositories: [site], githubAccountLogin: 'acme' }))
    .mockResolvedValueOnce(reply(null))
    .mockResolvedValueOnce(reply({ projectKey: 'web', repoUrl: site.repoUrl, githubOwner: 'acme', githubRepo: 'site', githubConnectionStatus: 'connected' }))
  render(page())
  fireEvent.click(await screen.findByRole('button', { name: 'Connect GitHub' }))
  expect(await screen.findByRole('heading', { name: 'Choose a repository for Web app' })).toBeInTheDocument()
  expect(await screen.findByLabelText('Repository · @acme')).toHaveValue(site.repoUrl)
  fireEvent.click(screen.getByRole('button', { name: 'Connect repository' }))
  expect(await screen.findByText('Connected and ready for GitHub issues.')).toBeInTheDocument()
  expect(fetcher.mock.calls[3][0]).toBe('/api/v1/projects/web/repo-config')
  expect(JSON.parse(fetcher.mock.calls[3][1].body)).toEqual({ repoUrl: site.repoUrl, installationToken: 'proof' })
})

it('says how to go on when the check cannot reach CRRT', async () => {
  open(search())
  fetcher.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  render(page())
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be reached, so nothing was connected. Start again')
})

it('ends a refused confirmation without offering it again', async () => {
  open(search('linear'))
  fetcher.mockResolvedValueOnce(reply(review)).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(reply({ error: 'Unauthorized' }, 401)).mockResolvedValueOnce(reply({ error: 'This connection was changed or disconnected.' }, 409))
  render(page())
  await screen.findByText('Web app')
  for (const [message, buttons] of [['CRRT could not be reached. Try again.', 1], ['Unauthorized', 1], ['changed or disconnected', 0]] as const) {
    fireEvent.click(screen.getByRole('button', { name: 'Connect Linear' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.queryAllByRole('button')).toHaveLength(buttons)
  }
  expect(screen.getByRole('heading', { name: 'Connection not finished' })).toBeInTheDocument()
  // Only the final refusal loads a clean page, which shows the same reason.
  expect(replace).toHaveBeenCalledExactlyOnceWith('/connect')
  expect(sessionStorage.getItem('crrt:connect-refusal')).toBe('This connection was changed or disconnected.')
})

it.each(['', '?provider=github', '?provider=github&connectCode=c', search('other')])('asks to start again from an unusable link %#', (query) => {
  open(query, { postMessage: vi.fn() })
  render(page(null))
  expect(screen.getByRole('alert')).toHaveTextContent('start again from CRRT or your agent.')
  expect(window.opener.postMessage).not.toHaveBeenCalled()
  expect(fetcher).not.toHaveBeenCalled()
})

it('hands the result only to the dashboard that asks for this attempt, then asks for confirmation if nobody does', async () => {
  vi.useFakeTimers()
  const opener = { postMessage: vi.fn() }
  const state = `${btoa(JSON.stringify({ nonce: 'mine' }))}.signature`
  const link = `?${new URLSearchParams({ provider: 'github', connectCode: 'code', connectState: state })}`
  const ask = (data: unknown, source: unknown = opener, origin = window.location.origin) =>
    act(async () => { window.dispatchEvent(new MessageEvent('message', { origin, source: source as Window, data })) })
  const request = { type: 'crrt:connect-request', attempt: 'mine' }
  open(link, opener)
  fetcher.mockResolvedValue(reply({ ...review, repositoryCount: 1 }))
  const view = render(page())
  await ask(null)
  await ask({ ...request, type: 'other' })
  await ask({ ...request, attempt: 'another' })
  await ask(request, window)
  await ask(request, opener, 'https://untrusted.test')
  // Only the announcement went out, and it carries nothing that can be used.
  expect(opener.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'crrt:connect-ready', provider: 'github', attempt: 'mine' }, window.location.origin)
  await act(async () => { vi.advanceTimersByTime(1_499) })
  expect(fetcher).not.toHaveBeenCalled()
  await act(async () => { vi.advanceTimersByTime(1) })
  expect(fetcher).toHaveBeenCalledOnce()
  expect(screen.getByText('@acme (1 repository)')).toBeInTheDocument()
  // Too late: the review here owns the result now.
  await ask(request)
  expect(opener.postMessage).toHaveBeenCalledOnce()
  view.unmount()

  open(link, opener)
  fetcher.mockClear(); opener.postMessage.mockClear()
  render(page())
  await ask(request)
  await ask(request)
  expect(opener.postMessage.mock.calls.slice(1)).toEqual([[{ type: 'crrt:connect', provider: 'github', code: 'code', state }, window.location.origin]])
  await act(async () => { vi.advanceTimersByTime(5_000) })
  expect(fetcher).not.toHaveBeenCalled()
})

/** A settings page and its popup sharing this window, so each message names the window it came from. */
function openFromSettings({ delay = 0, resultDelay = delay }: { delay?: number; resultDelay?: number }) {
  vi.useFakeTimers()
  const state = `${btoa(JSON.stringify({ nonce: 'mine' }))}.signature`
  const deliver = (source: unknown, data: unknown, origin: string, after: number) =>
    void setTimeout(() => window.dispatchEvent(new MessageEvent('message', { origin, source: source as Window, data })), after)
  const settings = { postMessage: vi.fn((data: { type: string }, origin: string) => deliver(popup, data, origin, data.type === 'crrt:connect' ? resultDelay : delay)) }
  const popup = { closed: false, close: vi.fn(), postMessage: vi.fn((data: unknown, origin: string) => deliver(settings, data, origin, 0)) }
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
  const received = vi.fn()
  function Settings() {
    const launch = useConnectionPopup('linear', received, () => {})
    return <button onClick={() => launch(`https://linear.app/oauth?state=${encodeURIComponent(state)}`, 'https://linear.app')}>Launch</button>
  }
  const settingsView = render(<Settings />)
  fireEvent.click(screen.getByText('Launch'))
  open(`?${new URLSearchParams({ provider: 'linear', connectCode: 'code', connectState: state })}`, settings)
  fetcher.mockResolvedValue(reply(review))
  const view = render(page())
  popup.close.mockImplementation(view.unmount)
  const messages = new Set<string>()
  /** Moves in small steps, so the page renders as time passes, and notes every message it shows. */
  const pass = async (ms: number) => {
    for (let passed = 0; passed < ms; passed += 100) {
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      for (const alert of screen.queryAllByRole('alert')) messages.add(alert.textContent!)
    }
    return [...messages]
  }
  return { settings, settingsView, popup, received, pass }
}
const uncertain = 'This connection may not have finished. Check Project settings in CRRT, and start again if it is not connected there.'

it.each([[0, true], [1_400, true], [1_600, false]])('redeems the code once when the settings page answers after %i ms', async (delay, handedOver) => {
  const { popup, received, pass } = openFromSettings({ delay })
  expect(await pass(4_000)).toEqual([])
  expect(received).toHaveBeenCalledTimes(handedOver ? 1 : 0)
  expect(popup.close).toHaveBeenCalledTimes(handedOver ? 1 : 0)
  expect(fetcher).toHaveBeenCalledTimes(handedOver ? 0 : 1)
  expect(screen.queryAllByRole('button', { name: 'Connect Linear' })).toHaveLength(handedOver ? 0 : 1)
})

it('keeps the result for its own review when a request arrives right as the time ends', async () => {
  const { settings, received, pass } = openFromSettings({ delay: 1_600 })
  await act(async () => {
    vi.advanceTimersByTime(1_500)
    // Still inside act, so the page has not rendered or cleaned up yet.
    window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, source: settings as unknown as Window, data: { type: 'crrt:connect-request', attempt: 'mine' } }))
  })
  expect(settings.postMessage.mock.calls.map(([message]) => message.type)).toEqual(['crrt:connect-ready'])
  expect(screen.getByRole('button', { name: 'Connect Linear' })).toBeInTheDocument()
  expect(await pass(4_000)).toEqual([])
  expect(received).not.toHaveBeenCalled()
  expect(fetcher).toHaveBeenCalledOnce()
})

it.each([
  ['the settings page leaves', () => {}],
  ['the settings window closes', () => { Object.defineProperty(window, 'opener', { configurable: true, value: null }) }],
])('explains what to check when %s right after asking', async (_name, leave) => {
  const { settings, settingsView, popup, received, pass } = openFromSettings({})
  const answer = popup.postMessage.getMockImplementation()!
  popup.postMessage.mockImplementation((...message) => { answer(...message); settingsView.unmount(); leave() })
  expect(await pass(1_400)).toEqual([])
  expect(await pass(4_000)).toEqual([uncertain])
  expect(screen.getByRole('heading', { name: 'Connection not finished' })).toBeInTheDocument()
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  // The result went out once and is never used here.
  expect(settings.postMessage.mock.calls.map(([message]) => message.type)).toEqual(['crrt:connect-ready', 'crrt:connect'])
  expect(received).not.toHaveBeenCalled()
  expect(fetcher).not.toHaveBeenCalled()
})

it('still closes when the settings page receives the result after the message appeared', async () => {
  const { popup, received, pass } = openFromSettings({ resultDelay: 2_500 })
  expect(await pass(2_000)).toEqual([uncertain])
  expect(popup.close).not.toHaveBeenCalled()
  // Loading the page again would stop the settings page from recognizing this window.
  expect(replace).not.toHaveBeenCalled()
  await pass(1_000)
  expect(popup.close).toHaveBeenCalledOnce()
  expect(received).toHaveBeenCalledOnce()
  expect(fetcher).not.toHaveBeenCalled()
})
