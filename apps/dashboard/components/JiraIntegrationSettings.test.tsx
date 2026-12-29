import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({
  disconnectJira: vi.fn(),
  finishConnection: vi.fn(),
  getJiraIntegration: vi.fn(),
  selectJiraProject: vi.fn(),
}))

import { disconnectJira, finishConnection, getJiraIntegration, selectJiraProject } from '../api'
import { JiraIntegrationSettings } from './JiraIntegrationSettings'

const signed = (nonce: string) => `${btoa(JSON.stringify({ nonce }))}.signature`
const authorizeUrl = `https://auth.atlassian.com/authorize?state=${encodeURIComponent(signed('attempt'))}`
const grant = { provider: 'jira' as const, code: 'code', state: signed('attempt') }
const props = { apiBase: 'https://api.crrt.test', accessToken: 'session', projectKey: 'shop' }
const connected = {
  provider: 'jira' as const,
  connected: true,
  workspace: 'Acme Jira',
  selectedDestinationId: 'cloud:web',
  destinations: [
    { id: 'cloud:web', name: 'Acme Jira · WEB · Website' },
    { id: 'cloud:product', name: 'Acme Jira · PROD · Product' },
  ],
}

beforeEach(() => {
  vi.mocked(getJiraIntegration).mockReset()
  vi.mocked(selectJiraProject).mockReset()
  vi.mocked(disconnectJira).mockReset()
  vi.mocked(finishConnection).mockReset().mockResolvedValue({})
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('<JiraIntegrationSettings />', () => {
  it('loads a connection and changes its destination project', async () => {
    vi.mocked(getJiraIntegration).mockResolvedValue(connected)
    vi.mocked(selectJiraProject).mockResolvedValue({ ...connected, selectedDestinationId: 'cloud:product' })
    render(<JiraIntegrationSettings {...props} />)
    expect(await screen.findByText('Acme Jira')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Jira project'), { target: { value: 'cloud:product' } })
    await waitFor(() => expect(selectJiraProject).toHaveBeenCalledWith(
      props.apiBase, props.accessToken, props.projectKey, 'cloud:product',
    ))
    expect(screen.getByLabelText('Jira project')).toHaveValue('cloud:product')
  })

  it('renders an empty selected project safely', async () => {
    vi.mocked(getJiraIntegration).mockResolvedValue({ ...connected, selectedDestinationId: null })
    render(<JiraIntegrationSettings {...props} />)
    expect(await screen.findByLabelText('Jira project')).toHaveValue('cloud:web')
  })

  it('accepts only an origin-bound OAuth result from Atlassian', async () => {
    vi.mocked(getJiraIntegration)
      .mockResolvedValueOnce({ provider: 'jira', connected: false, destinations: [] })
      .mockResolvedValueOnce({
        provider: 'jira', connected: false, destinations: [],
        authorizeUrl,
      })
      .mockResolvedValueOnce(connected)
    const popup = { closed: false, close: vi.fn() } as unknown as Window
    vi.spyOn(window, 'open').mockReturnValue(popup)
    render(<JiraIntegrationSettings {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Jira' }))
    await waitFor(() => expect(window.open).toHaveBeenCalledWith(
      authorizeUrl, '_blank',
    ))
    act(() => window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://untrusted.test', source: popup,
      data: { type: 'crrt:connect', ...grant },
    })))
    expect(finishConnection).not.toHaveBeenCalled()
    act(() => window.dispatchEvent(new MessageEvent('message', {
      origin: window.location.origin, source: popup,
      data: { type: 'crrt:connect', ...grant },
    })))
    expect(await screen.findByText('Acme Jira')).toBeInTheDocument()
    expect(popup.close).toHaveBeenCalledOnce()
    expect(finishConnection).toHaveBeenCalledExactlyOnceWith(props.apiBase, props.accessToken, grant)
  })

  it('shows safe load, selection, and disconnect failures', async () => {
    vi.mocked(getJiraIntegration).mockRejectedValueOnce(new Error('secret'))
    const view = render(<JiraIntegrationSettings {...props} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load')
    view.unmount()

    vi.mocked(getJiraIntegration).mockResolvedValue(connected)
    vi.mocked(selectJiraProject).mockRejectedValueOnce(new Error('secret'))
    vi.mocked(disconnectJira).mockRejectedValueOnce(new Error('secret'))
    render(<JiraIntegrationSettings {...props} />)
    await screen.findByText('Acme Jira')
    fireEvent.change(screen.getByLabelText('Jira project'), { target: { value: 'cloud:product' } })
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not update the Jira project.')
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not disconnect Jira.')
  })

  it('disconnects and reloads a connected site', async () => {
    vi.mocked(getJiraIntegration)
      .mockResolvedValueOnce(connected)
      .mockResolvedValueOnce({ provider: 'jira', connected: false, destinations: [] })
    vi.mocked(disconnectJira).mockResolvedValue()
    render(<JiraIntegrationSettings {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByRole('button', { name: 'Connect Jira' })).toBeInTheDocument()
  })

  it('rejects invalid authorization URLs and blocked popups', async () => {
    vi.mocked(getJiraIntegration)
      .mockResolvedValueOnce({ provider: 'jira', connected: false, destinations: [] })
      .mockResolvedValueOnce({ provider: 'jira', connected: false, destinations: [], authorizeUrl: 'https://attacker.test/oauth' })
      .mockResolvedValueOnce({ provider: 'jira', connected: false, destinations: [], authorizeUrl })
    vi.spyOn(window, 'open').mockReturnValue(null)
    render(<JiraIntegrationSettings {...props} />)
    const connect = await screen.findByRole('button', { name: 'Connect Jira' })
    fireEvent.click(connect)
    expect(await screen.findByRole('alert')).toHaveTextContent('Allow pop-ups')
    fireEvent.click(connect)
    expect(await screen.findByRole('alert')).toHaveTextContent('Allow pop-ups')
  })

  it('ignores unrelated messages, reports a refused connection, and notices a closed popup', async () => {
    vi.useFakeTimers()
    vi.mocked(getJiraIntegration)
      .mockResolvedValueOnce({ provider: 'jira', connected: false, destinations: [] })
      .mockResolvedValue({ provider: 'jira', connected: false, destinations: [], authorizeUrl })
    const popup = { closed: false, close: vi.fn(), postMessage: vi.fn() } as unknown as Window
    vi.spyOn(window, 'open').mockReturnValue(popup)
    render(<JiraIntegrationSettings {...props} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Connect Jira' }))
    await act(async () => {})
    const receive = (data: unknown, source: Window = popup) =>
      act(async () => { window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, source, data })) })
    await receive(null)
    await receive({ type: 'crrt:connect-ready', provider: 'jira', attempt: 'another attempt' })
    expect(popup.postMessage).not.toHaveBeenCalled()
    await receive({ ...grant, type: 'other' })
    await receive({ type: 'crrt:connect', ...grant, provider: 'github' })
    await receive({ type: 'crrt:connect', ...grant }, window)
    // The same window can come back with another attempt. That one stays there for review.
    await receive({ type: 'crrt:connect', ...grant, state: signed('another attempt') })
    await receive({ type: 'crrt:connect', ...grant, state: 'unreadable' })
    expect(popup.close).not.toHaveBeenCalled()
    expect(finishConnection).not.toHaveBeenCalled()
    vi.mocked(finishConnection).mockRejectedValueOnce(new Error('A different CRRT account started this connection'))
    await receive({ type: 'crrt:connect', ...grant })
    expect(screen.getByRole('alert')).toHaveTextContent('A different CRRT account started this connection')
    await receive({ type: 'crrt:connect', ...grant })
    expect(finishConnection).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('button', { name: 'Connect Jira' }))
    await act(async () => {})
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(screen.getByRole('button', { name: 'Connecting…' })).toBeDisabled()
    ;(popup as { closed: boolean }).closed = true
    await act(async () => { vi.advanceTimersByTime(1_000) })
    expect(screen.getByRole('button', { name: 'Connect Jira' })).toBeEnabled()
  })
})
