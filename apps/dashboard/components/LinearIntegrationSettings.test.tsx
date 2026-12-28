import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({
  disconnectLinear: vi.fn(),
  finishConnection: vi.fn(),
  getLinearIntegration: vi.fn(),
  selectLinearTeam: vi.fn(),
}))

import { disconnectLinear, finishConnection, getLinearIntegration, selectLinearTeam } from '../api'
import { LinearIntegrationSettings } from './LinearIntegrationSettings'

const signed = (nonce: string) => `${btoa(JSON.stringify({ nonce }))}.signature`
const authorizeUrl = `https://linear.app/oauth/authorize?state=${encodeURIComponent(signed('attempt'))}`
const grant = { provider: 'linear' as const, code: 'code', state: signed('attempt') }
const props = { apiBase: 'https://api.crrt.test', accessToken: 'session', projectKey: 'shop' }
const connected = {
  provider: 'linear' as const,
  connected: true,
  workspace: 'Acme',
  selectedDestinationId: 'team-web',
  destinations: [
    { id: 'team-web', name: 'WEB · Website' },
    { id: 'team-product', name: 'PROD · Product' },
  ],
}

beforeEach(() => {
  vi.mocked(getLinearIntegration).mockReset()
  vi.mocked(selectLinearTeam).mockReset()
  vi.mocked(disconnectLinear).mockReset()
  vi.mocked(finishConnection).mockReset().mockResolvedValue({})
})

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('<LinearIntegrationSettings />', () => {
  it('loads a connection and changes its destination team', async () => {
    vi.mocked(getLinearIntegration).mockResolvedValue(connected)
    vi.mocked(selectLinearTeam).mockResolvedValue({ ...connected, selectedDestinationId: 'team-product' })

    render(<LinearIntegrationSettings {...props} />)
    expect(await screen.findByText('Acme')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Linear team'), { target: { value: 'team-product' } })

    await waitFor(() => expect(selectLinearTeam).toHaveBeenCalledWith(
      props.apiBase, props.accessToken, props.projectKey, 'team-product',
    ))
    expect(screen.getByLabelText('Linear team')).toHaveValue('team-product')
  })

  it('renders an empty selected team safely', async () => {
    vi.mocked(getLinearIntegration).mockResolvedValue({ ...connected, selectedDestinationId: null })
    render(<LinearIntegrationSettings {...props} />)
    expect(await screen.findByLabelText('Linear team')).toHaveValue('team-web')
  })

  it('accepts only an origin-bound OAuth result from its popup', async () => {
    vi.mocked(getLinearIntegration)
      .mockResolvedValueOnce({ provider: 'linear', connected: false, destinations: [] })
      .mockResolvedValueOnce({
        provider: 'linear', connected: false, destinations: [],
        authorizeUrl,
      })
      .mockResolvedValueOnce(connected)
    const popup = { closed: false, close: vi.fn() } as unknown as Window
    vi.spyOn(window, 'open').mockReturnValue(popup)

    render(<LinearIntegrationSettings {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Linear' }))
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
    expect(await screen.findByText('Acme')).toBeInTheDocument()
    expect(popup.close).toHaveBeenCalledOnce()
    expect(finishConnection).toHaveBeenCalledExactlyOnceWith(props.apiBase, props.accessToken, grant)
  })

  it('shows safe load, selection, and disconnect failures', async () => {
    vi.mocked(getLinearIntegration).mockRejectedValueOnce(new Error('secret'))
    const view = render(<LinearIntegrationSettings {...props} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load')
    view.unmount()

    vi.mocked(getLinearIntegration).mockResolvedValue(connected)
    vi.mocked(selectLinearTeam).mockRejectedValueOnce(new Error('secret'))
    vi.mocked(disconnectLinear).mockRejectedValueOnce(new Error('secret'))
    render(<LinearIntegrationSettings {...props} />)
    await screen.findByText('Acme')
    fireEvent.change(screen.getByLabelText('Linear team'), { target: { value: 'team-product' } })
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not update the Linear team.')
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not disconnect Linear.')
  })

  it('disconnects and reloads a connected workspace', async () => {
    vi.mocked(getLinearIntegration)
      .mockResolvedValueOnce(connected)
      .mockResolvedValueOnce({ provider: 'linear', connected: false, destinations: [] })
    vi.mocked(disconnectLinear).mockResolvedValue()
    render(<LinearIntegrationSettings {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByRole('button', { name: 'Connect Linear' })).toBeInTheDocument()
  })

  it('offers reconnection when the saved authorization lacks write access', async () => {
    vi.mocked(getLinearIntegration)
      .mockResolvedValueOnce({ ...connected, reauthorizationRequired: true })
      .mockResolvedValueOnce({ ...connected, reauthorizationRequired: true, authorizeUrl })
    const popup = { closed: false, close: vi.fn() } as unknown as Window
    vi.spyOn(window, 'open').mockReturnValue(popup)
    render(<LinearIntegrationSettings {...props} />)
    expect(await screen.findByRole('status')).toHaveTextContent('Reconnect Linear')
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }))
    await waitFor(() => expect(window.open).toHaveBeenCalledWith(authorizeUrl, '_blank'))
  })

  it('rejects invalid authorization URLs and blocked popups', async () => {
    vi.mocked(getLinearIntegration)
      .mockResolvedValueOnce({ provider: 'linear', connected: false, destinations: [] })
      .mockResolvedValueOnce({ provider: 'linear', connected: false, destinations: [], authorizeUrl: 'https://attacker.test/oauth' })
      .mockResolvedValueOnce({ provider: 'linear', connected: false, destinations: [], authorizeUrl })
    vi.spyOn(window, 'open').mockReturnValue(null)
    render(<LinearIntegrationSettings {...props} />)
    const connect = await screen.findByRole('button', { name: 'Connect Linear' })
    fireEvent.click(connect)
    expect(await screen.findByRole('alert')).toHaveTextContent('Allow pop-ups')
    fireEvent.click(connect)
    expect(await screen.findByRole('alert')).toHaveTextContent('Allow pop-ups')
  })

  it('ignores unrelated messages, reports a refused connection, and notices a closed popup', async () => {
    vi.useFakeTimers()
    vi.mocked(getLinearIntegration)
      .mockResolvedValueOnce({ provider: 'linear', connected: false, destinations: [] })
      .mockResolvedValue({ provider: 'linear', connected: false, destinations: [], authorizeUrl })
    const popup = { closed: false, close: vi.fn(), postMessage: vi.fn() } as unknown as Window
    vi.spyOn(window, 'open').mockReturnValue(popup)
    render(<LinearIntegrationSettings {...props} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Connect Linear' }))
    await act(async () => {})
    const receive = (data: unknown, source: Window = popup) =>
      act(async () => { window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, source, data })) })
    await receive(null)
    await receive({ type: 'crrt:connect-ready', provider: 'linear', attempt: 'another attempt' })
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

    fireEvent.click(screen.getByRole('button', { name: 'Connect Linear' }))
    await act(async () => {})
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(screen.getByRole('button', { name: 'Connecting…' })).toBeDisabled()
    ;(popup as { closed: boolean }).closed = true
    await act(async () => { vi.advanceTimersByTime(1_000) })
    expect(screen.getByRole('button', { name: 'Connect Linear' })).toBeEnabled()
  })
})
