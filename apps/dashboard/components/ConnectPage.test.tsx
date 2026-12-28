import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('./LoginPage', () => ({ LoginPage: ({ continuationPath }: { continuationPath: string }) => <div>Login {continuationPath}</div> }))
import { ConnectPage } from './ConnectPage'

const search = (provider = 'github') => `?${new URLSearchParams({ provider, connectCode: 'code', connectState: 'state' })}`
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const review = { account: '@acme', repositoryCount: 2, projectName: 'Web app', confirmation: 'sealed' }
const fetcher = vi.fn()
const sent = () => fetcher.mock.calls.map(([url, init]) => [url, init.headers.Authorization, JSON.parse(init.body)])
const page = (accessToken: string | null = 'session') => <ConnectPage apiBase="/api" accessToken={accessToken} email="me@example.test" />
const open = (query: string, opener: unknown = null) => {
  window.history.replaceState({}, '', `/connect${query}`)
  Object.defineProperty(window, 'opener', { configurable: true, value: opener })
}

beforeEach(() => { fetcher.mockReset(); vi.stubGlobal('fetch', fetcher) })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); Object.defineProperty(window, 'opener', { configurable: true, value: null }) })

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
  expect(screen.getByRole('status')).toHaveTextContent('Return to your agent, or to Project settings in CRRT, to choose a repository.')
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
  expect(await screen.findByRole('status')).toHaveTextContent('You can close this page.')
})

it('explains a refusal and offers nothing to confirm', async () => {
  open(search())
  fetcher.mockResolvedValueOnce(reply({ error: 'A different CRRT account started this connection.' }, 403))
  render(page())
  expect(await screen.findByRole('alert')).toHaveTextContent('A different CRRT account started this connection.')
  expect(screen.getByRole('heading', { name: 'Connection not finished' })).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
})

it('asks for sign-in and keeps the link', () => {
  open(search())
  render(page(null))
  expect(screen.getByText(/Login/)).toHaveTextContent(`/connect${search()}`)
  expect(fetcher).not.toHaveBeenCalled()
})

it.each(['', '?provider=github', '?provider=github&connectCode=c', search('other')])('asks to start again from an unusable link %#', (query) => {
  open(query, { postMessage: vi.fn() })
  render(page(null))
  expect(screen.getByRole('alert')).toHaveTextContent('Start again from CRRT or your agent.')
  expect(window.opener.postMessage).not.toHaveBeenCalled()
  expect(fetcher).not.toHaveBeenCalled()
})

it('hands the result only to its own dashboard, then asks for confirmation if nobody takes it', async () => {
  vi.useFakeTimers()
  const opener = { postMessage: vi.fn() }
  open(search(), opener)
  fetcher.mockResolvedValue(reply({ ...review, repositoryCount: 1 }))
  const view = render(page())
  expect(opener.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'crrt:connect', provider: 'github', code: 'code', state: 'state' }, window.location.origin)
  await act(async () => { vi.advanceTimersByTime(1_000) })
  expect(fetcher).not.toHaveBeenCalled()
  await act(async () => { vi.advanceTimersByTime(1_000) })
  expect(fetcher).toHaveBeenCalledOnce()
  expect(screen.getByText('@acme (1 repository)')).toBeInTheDocument()
  view.unmount()

  // The dashboard closed the popup, so the page never asks.
  fetcher.mockClear()
  render(page()).unmount()
  await act(async () => { vi.advanceTimersByTime(5_000) })
  expect(fetcher).not.toHaveBeenCalled()
})
