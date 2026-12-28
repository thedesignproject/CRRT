import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockConfig = vi.hoisted(() => ({ enabled: false }))

vi.mock('../api', () => ({
  beginBillingCheckout: vi.fn(),
  createStorybookPairing: vi.fn(),
  getStorybookIntegration: vi.fn(),
}))
vi.mock('../lib/mocks', () => ({
  get mocksEnabled() { return mockConfig.enabled },
}))

import { beginBillingCheckout, createStorybookPairing, getStorybookIntegration } from '../api'
import { StorybookIntegrationSettings } from './StorybookIntegrationSettings'

const command = `npx @thedesignproject/crrt-storybook connect --code ${'a'.repeat(43)}`

const props = {
  apiBase: '/api',
  accessToken: 'session',
  projectKey: 'demo',
}

function requestError(message: string, status?: number, code?: string) {
  return Object.assign(new Error(message), { status, code })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockConfig.enabled = false
  vi.mocked(getStorybookIntegration).mockResolvedValue({ state: 'not_connected' })
  vi.mocked(createStorybookPairing).mockResolvedValue({
    state: 'waiting',
    command,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('StorybookIntegrationSettings', () => {
  it('creates and copies a short-lived connection command', async () => {
    render(<StorybookIntegrationSettings {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Storybook' }))
    expect(await screen.findByText('Run this in your Storybook project')).toBeInTheDocument()
    expect(createStorybookPairing).toHaveBeenCalledWith('/api', 'session', 'demo')

    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }))
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      command,
    ))
    expect(await screen.findByText('Command copied.')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Advanced'))
    expect(screen.getByText(/Requires Storybook 10/)).toBeInTheDocument()
  })

  it('offers manual copying when the clipboard is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    vi.mocked(getStorybookIntegration).mockResolvedValue({
      state: 'waiting',
      command: 'npx connect',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    render(<StorybookIntegrationSettings {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Copy command' }))
    expect(await screen.findByText(/Copy failed/)).toBeInTheDocument()
  })

  it('checks the connection and opens only safe Storybook URLs', async () => {
    vi.mocked(getStorybookIntegration)
      .mockResolvedValueOnce({ state: 'waiting', command: 'npx connect' })
      .mockResolvedValueOnce({ state: 'connected', storybookUrl: 'https://storybook.example.com' })
    const onConnectedChange = vi.fn()
    const rendered = render(<StorybookIntegrationSettings {...props} onConnectedChange={onConnectedChange} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Check connection' }))
    expect(await screen.findByText('Storybook connected')).toBeInTheDocument()
    expect(onConnectedChange.mock.calls).toEqual([[false], [true]])
    expect(screen.getByRole('link', { name: /Open Storybook/ })).toHaveAttribute('href', 'https://storybook.example.com/')

    vi.mocked(getStorybookIntegration).mockResolvedValue({ state: 'connected', storybookUrl: 'http://example.com' })
    rendered.rerender(<StorybookIntegrationSettings {...props} projectKey="unsafe" />)
    await screen.findByText('Storybook connected')
    expect(screen.queryByRole('link', { name: /Open Storybook/ })).toBeNull()
  })

  it('allows localhost Storybook and can create a replacement connection', async () => {
    vi.mocked(getStorybookIntegration).mockResolvedValue({ state: 'connected', storybookUrl: 'http://127.0.0.1:6008' })
    render(<StorybookIntegrationSettings {...props} />)

    expect(await screen.findByRole('link', { name: /Open Storybook/ })).toHaveAttribute('href', 'http://127.0.0.1:6008/')
    fireEvent.click(screen.getByRole('button', { name: 'Connect a different Storybook' }))
    expect(await screen.findByText('Run this in your Storybook project')).toBeInTheDocument()
  })

  it('hides the open action for malformed Storybook URLs', async () => {
    vi.mocked(getStorybookIntegration).mockResolvedValue({ state: 'connected', storybookUrl: 'not a URL' })
    render(<StorybookIntegrationSettings {...props} />)

    expect(await screen.findByText('Storybook connected')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Open Storybook/ })).toBeNull()
  })

  it('does not render an open action when the backend has no Storybook URL', async () => {
    vi.mocked(getStorybookIntegration).mockResolvedValue({ state: 'connected' })
    render(<StorybookIntegrationSettings {...props} />)

    expect(await screen.findByText('Storybook connected')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Open Storybook/ })).toBeNull()
  })

  it('shows the auth recovery state and retries', async () => {
    vi.mocked(getStorybookIntegration)
      .mockRejectedValueOnce(requestError('Unauthorized', 401))
      .mockResolvedValueOnce({ state: 'not_connected' })
    render(<StorybookIntegrationSettings {...props} />)

    expect(await screen.findByText('Sign in again')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('No Storybook connected')).toBeInTheDocument()
  })

  it('routes Pro upgrades through the existing billing checkout', async () => {
    const navigate = vi.fn()
    vi.mocked(getStorybookIntegration).mockRejectedValue(requestError('Payment required', 402))
    vi.mocked(beginBillingCheckout).mockResolvedValue({ url: 'https://billing.stripe.com/p/session' })
    render(<StorybookIntegrationSettings {...props} navigateToCheckout={navigate} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }))
    await waitFor(() => expect(beginBillingCheckout).toHaveBeenCalledWith('/api', 'session'))
    expect(navigate).toHaveBeenCalledWith('https://billing.stripe.com/p/session')
  })

  it('shows an error without navigating to a non-Stripe checkout destination', async () => {
    const navigate = vi.fn()
    vi.mocked(getStorybookIntegration).mockResolvedValue({ state: 'upgrade_required' })
    vi.mocked(beginBillingCheckout).mockResolvedValue({ url: 'https://checkout.example.test/session' })
    render(<StorybookIntegrationSettings {...props} navigateToCheckout={navigate} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Billing returned an invalid destination')
    expect(navigate).not.toHaveBeenCalled()
  })

  it('recovers when billing checkout fails', async () => {
    vi.mocked(getStorybookIntegration).mockResolvedValue({ state: 'upgrade_required' })
    vi.mocked(beginBillingCheckout).mockRejectedValue(new Error('Checkout unavailable'))
    render(<StorybookIntegrationSettings {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Checkout unavailable')
  })

  it.each([
    ['project change', 'success'], ['project change', 'error'],
    ['account change', 'success'], ['account change', 'error'],
    ['unmount', 'success'], ['unmount', 'error'],
  ])('ignores a checkout reply that arrives after %s (%s)', async (change, reply) => {
    const navigate = vi.fn()
    let settle!: () => void
    vi.mocked(getStorybookIntegration).mockRejectedValueOnce(requestError('Payment required', 402))
    vi.mocked(beginBillingCheckout).mockReturnValueOnce(new Promise((resolve, reject) => {
      settle = () => reply === 'success' ? resolve({ url: 'https://checkout.stripe.com/c/late' }) : reject(new Error('Late failure'))
    }))
    const view = render(<StorybookIntegrationSettings {...props} navigateToCheckout={navigate} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }))
    if (change === 'unmount') view.unmount()
    else {
      view.rerender(<StorybookIntegrationSettings {...props} {...(change === 'project change' ? { projectKey: 'other' } : { accessToken: 'other-session' })} navigateToCheckout={navigate} />)
      expect(await screen.findByRole('button', { name: 'Connect Storybook' })).toBeEnabled()
    }
    await act(async () => { settle() })
    expect(navigate).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
    if (change !== 'unmount') expect(screen.getByRole('button', { name: 'Connect Storybook' })).toBeEnabled()
  })

  it('finishes loading and pairing when sign-out is requested meanwhile', async () => {
    const view = render(<StorybookIntegrationSettings {...props} signOutRequests={0} />)
    view.rerender(<StorybookIntegrationSettings {...props} signOutRequests={1} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Storybook' }))
    view.rerender(<StorybookIntegrationSettings {...props} signOutRequests={2} />)
    expect(await screen.findByText('Run this in your Storybook project')).toBeInTheDocument()
  })

  it('uses the default checkout navigation', async () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => undefined as never)
    vi.mocked(getStorybookIntegration).mockResolvedValue({ state: 'upgrade_required' })
    vi.mocked(beginBillingCheckout).mockResolvedValue({ url: 'https://checkout.stripe.com/c/default' })
    render(<StorybookIntegrationSettings {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/default'))
    // Coming back with the browser's Back button must not find the control stuck.
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeEnabled()
  })

  it('falls back to a useful message for empty request errors', async () => {
    vi.mocked(getStorybookIntegration).mockRejectedValue(new Error(''))
    render(<StorybookIntegrationSettings {...props} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('CRRT could not load the Storybook connection.')
  })

  it('regenerates expired commands and handles pairing errors', async () => {
    vi.mocked(getStorybookIntegration).mockRejectedValue(requestError('Gone', 410))
    vi.mocked(createStorybookPairing).mockRejectedValueOnce(
      requestError('Owner must upgrade', undefined, 'owner_upgrade_required'),
    )
    render(<StorybookIntegrationSettings {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Generate new command' }))
    expect(await screen.findByText('Storybook is a Pro integration')).toBeInTheDocument()
  })

  it('maps an expired pairing code to a recoverable state', async () => {
    vi.mocked(getStorybookIntegration).mockRejectedValue(
      requestError('Pair expired', undefined, 'pairing_expired'),
    )
    render(<StorybookIntegrationSettings {...props} />)
    expect(await screen.findByText('Connection command expired')).toBeInTheDocument()
  })

  it('provides fallback copy for backend states without a message', async () => {
    vi.mocked(getStorybookIntegration).mockResolvedValueOnce({ state: 'expired' })
    const rendered = render(<StorybookIntegrationSettings {...props} />)
    expect(await screen.findByText('Generate a fresh command to continue.')).toBeInTheDocument()

    vi.mocked(getStorybookIntegration).mockResolvedValueOnce({ state: 'error' } as never)
    rendered.rerender(<StorybookIntegrationSettings {...props} projectKey="error" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('CRRT could not load the Storybook connection.')
  })

  it('expires a command whose deadline has passed', async () => {
    vi.mocked(getStorybookIntegration).mockResolvedValue({
      state: 'waiting',
      command: 'npx old',
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
    })
    render(<StorybookIntegrationSettings {...props} />)
    expect(await screen.findByText('Connection command expired')).toBeInTheDocument()
  })

  it('expires an active command when its deadline arrives', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-14T18:00:00.000Z'))
    vi.mocked(getStorybookIntegration).mockResolvedValue({
      state: 'waiting',
      command: 'npx current',
      expiresAt: '2026-10-14T18:00:01.000Z',
    })
    render(<StorybookIntegrationSettings {...props} />)
    await act(async () => {})
    expect(screen.getByText('Run this in your Storybook project')).toBeInTheDocument()

    act(() => vi.advanceTimersByTime(1_000))
    expect(screen.getByText('Connection command expired')).toBeInTheDocument()
  })

  it('ignores a stale response after switching projects', async () => {
    let resolveFirst!: (value: { state: 'not_connected' }) => void
    const first = new Promise<{ state: 'not_connected' }>((resolve) => { resolveFirst = resolve })
    vi.mocked(getStorybookIntegration)
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce({ state: 'connected', storybookUrl: 'https://new.example.com' })
    const rendered = render(<StorybookIntegrationSettings {...props} />)

    rendered.rerender(<StorybookIntegrationSettings {...props} projectKey="new" />)
    expect(await screen.findByText('Storybook connected')).toBeInTheDocument()
    await act(async () => resolveFirst({ state: 'not_connected' }))
    expect(screen.queryByText('No Storybook connected')).toBeNull()
  })

  it('ignores a stale load failure after switching projects', async () => {
    let rejectFirst!: (reason: unknown) => void
    const first = new Promise<never>((_resolve, reject) => { rejectFirst = reject })
    vi.mocked(getStorybookIntegration)
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce({ state: 'connected' })
    const rendered = render(<StorybookIntegrationSettings {...props} />)

    rendered.rerender(<StorybookIntegrationSettings {...props} projectKey="new" />)
    expect(await screen.findByText('Storybook connected')).toBeInTheDocument()
    await act(async () => rejectFirst(new Error('Stale load error')))
    expect(screen.queryByText('Stale load error')).toBeNull()
  })

  it('ignores a stale pairing success after switching projects', async () => {
    let resolvePairing!: (value: { state: 'waiting'; command: string }) => void
    const pairing = new Promise<{ state: 'waiting'; command: string }>((resolve) => { resolvePairing = resolve })
    vi.mocked(createStorybookPairing).mockReturnValue(pairing)
    const rendered = render(<StorybookIntegrationSettings {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Storybook' }))
    vi.mocked(getStorybookIntegration).mockResolvedValueOnce({ state: 'connected' })
    rendered.rerender(<StorybookIntegrationSettings {...props} projectKey="new" />)
    expect(await screen.findByText('Storybook connected')).toBeInTheDocument()
    await act(async () => resolvePairing({ state: 'waiting', command: 'npx stale' }))
    expect(screen.queryByText('npx stale')).toBeNull()
  })

  it('ignores a stale pairing failure after switching projects', async () => {
    let rejectPairing!: (reason: unknown) => void
    const pairing = new Promise<never>((_resolve, reject) => { rejectPairing = reject })
    vi.mocked(createStorybookPairing).mockReturnValue(pairing)
    const rendered = render(<StorybookIntegrationSettings {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Storybook' }))
    vi.mocked(getStorybookIntegration).mockResolvedValueOnce({ state: 'connected' })
    rendered.rerender(<StorybookIntegrationSettings {...props} projectKey="new" />)
    expect(await screen.findByText('Storybook connected')).toBeInTheDocument()
    await act(async () => rejectPairing(new Error('Stale pairing error')))
    expect(screen.queryByText('Stale pairing error')).toBeNull()
  })

  it('renders setup mode and keeps management actions owner-only', async () => {
    const { container } = render(<StorybookIntegrationSettings {...props} appearance="setup" canManage={false} />)
    expect(await screen.findByText('Storybook is managed by the project owner')).toBeInTheDocument()
    expect(screen.getByText('Only the project owner can manage this connection.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Connect Storybook' })).toBeNull()
    expect(getStorybookIntegration).not.toHaveBeenCalled()
    expect(container.firstElementChild).toHaveClass('rounded-xl')
  })

  it('supports the local demo workflow without a backend', async () => {
    mockConfig.enabled = true
    const projectKey = 'unusual project'
    render(<StorybookIntegrationSettings {...props} projectKey={projectKey} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Storybook' }))
    const expected = `npx @thedesignproject/crrt-storybook connect --code ${'demo'.padEnd(43, 'A')}`
    expect(await screen.findByText(expected)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }))
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledExactlyOnceWith(expected))
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }))
    expect(await screen.findByRole('link', { name: /Open Storybook/ })).toHaveAttribute('href', 'http://localhost:6008/')
    expect(getStorybookIntegration).not.toHaveBeenCalled()
  })
})
