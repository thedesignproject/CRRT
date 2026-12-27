import { StrictMode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const createExtensionAuthHandoff = vi.hoisted(() => vi.fn())
vi.mock('../api', () => ({ createExtensionAuthHandoff }))
vi.mock('./LoginPage', () => ({ LoginPage: (props: unknown) => <div data-testid="login">{JSON.stringify(props)}</div> }))

import { ExtensionAuthPage } from './ExtensionAuthPage'

const redirectUri = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/crrt-auth'
function search(char = 'a', intent = 'signin', overrides: Record<string, string> = {}) {
  return `?${new URLSearchParams({ state: char.repeat(43), code_challenge: 'p'.repeat(43), redirect_uri: redirectUri, intent, ...overrides })}`
}

function returnUrl(code: string, state = 'a', callback = redirectUri) {
  return `${callback}?code=${code.repeat(43)}&state=${state.repeat(43)}`
}

function deferredHandoff() {
  let resolve!: (result: { redirectUrl: string }) => void
  const promise = new Promise<{ redirectUrl: string }>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  createExtensionAuthHandoff.mockReset()
  window.history.replaceState({}, '', `/dashboard/extension-auth${search()}`)
})

describe('ExtensionAuthPage', () => {
  it('keeps the hosted flow on the same route while the user signs up', () => {
    window.history.replaceState({}, '', `/dashboard/extension-auth${search('b', 'signup')}`)
    render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken={null} />)
    expect(screen.getByTestId('login')).toHaveTextContent('"initialMode":"signup"')
    expect(screen.getByTestId('login')).toHaveTextContent('/dashboard/extension-auth')
  })

  it('rejects malformed launch parameters before authentication', () => {
    window.history.replaceState({}, '', '/dashboard/extension-auth?state=bad')
    render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken={null} />)
    expect(screen.getByRole('heading', { name: 'This sign-in link is invalid' })).toBeInTheDocument()
    expect(createExtensionAuthHandoff).not.toHaveBeenCalled()
  })

  it('does not request a handoff for malformed authenticated launches', () => {
    window.history.replaceState({}, '', '/dashboard/extension-auth?state=bad')
    render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" />)
    expect(screen.getByRole('heading', { name: 'This sign-in link is invalid' })).toBeInTheDocument()
    expect(createExtensionAuthHandoff).not.toHaveBeenCalled()
  })

  it('creates one handoff under strict rendering and returns to Chrome', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    createExtensionAuthHandoff.mockResolvedValue({ redirectUrl: `${redirectUri}?code=${'c'.repeat(43)}&state=${'a'.repeat(43)}` })
    render(<StrictMode><ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" /></StrictMode>)
    expect(screen.getByLabelText('Connecting')).toBeInTheDocument()
    await waitFor(() => expect(replace).toHaveBeenCalledOnce())
    expect(createExtensionAuthHandoff).toHaveBeenCalledOnce()
    expect(createExtensionAuthHandoff).toHaveBeenCalledWith('https://crrt.ai/api', 'access', expect.objectContaining({ redirectUri }))
  })

  it('requests a new handoff for the next account after the first handoff settles', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    createExtensionAuthHandoff
      .mockResolvedValueOnce({ redirectUrl: returnUrl('c') })
      .mockResolvedValueOnce({ redirectUrl: returnUrl('d') })
    const { rerender } = render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith(returnUrl('c')))

    rerender(<ExtensionAuthPage apiBase="/api" accessToken="account-b" />)

    await waitFor(() => expect(replace).toHaveBeenLastCalledWith(returnUrl('d')))
    expect(createExtensionAuthHandoff).toHaveBeenCalledTimes(2)
    expect(createExtensionAuthHandoff).toHaveBeenLastCalledWith('/api', 'account-b', expect.objectContaining({ state: 'a'.repeat(43) }))
  })

  it.each([
    { name: 'account', apiBase: '/api', token: 'account-b', query: search(), callback: redirectUri, state: 'a' },
    { name: 'API base', apiBase: '/other', token: 'account-a', query: search(), callback: redirectUri, state: 'a' },
    { name: 'challenge', apiBase: '/api', token: 'account-a', query: search('a', 'signin', { code_challenge: 'q'.repeat(43) }), callback: redirectUri, state: 'a' },
    { name: 'redirect URI', apiBase: '/api', token: 'account-a', query: search('a', 'signin', { redirect_uri: `https://${'b'.repeat(32)}.chromiumapp.org/crrt-auth` }), callback: `https://${'b'.repeat(32)}.chromiumapp.org/crrt-auth`, state: 'a' },
    { name: 'state', apiBase: '/api', token: 'account-a', query: search('b'), callback: redirectUri, state: 'b' },
  ])('ignores an older pending response after the $name changes', async ({ apiBase, token, query, callback, state }) => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    const first = deferredHandoff()
    const second = deferredHandoff()
    createExtensionAuthHandoff.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { rerender } = render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" />)

    window.history.replaceState({}, '', `/dashboard/extension-auth${query}`)
    rerender(<ExtensionAuthPage apiBase={apiBase} accessToken={token} />)
    expect(createExtensionAuthHandoff).toHaveBeenCalledTimes(2)
    expect(createExtensionAuthHandoff).toHaveBeenLastCalledWith(apiBase, token, {
      state: state.repeat(43),
      codeChallenge: new URLSearchParams(query).get('code_challenge'),
      redirectUri: callback,
    })

    await act(async () => { first.resolve({ redirectUrl: returnUrl('c') }); await first.promise })
    expect(replace).not.toHaveBeenCalled()
    await act(async () => { second.resolve({ redirectUrl: returnUrl('d', state, callback) }); await second.promise })
    expect(replace).toHaveBeenCalledExactlyOnceWith(returnUrl('d', state, callback))
  })

  it('does not navigate if the launch query has changed before the page rerenders', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    const pending = deferredHandoff()
    createExtensionAuthHandoff.mockReturnValue(pending.promise)
    render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" />)
    window.history.replaceState({}, '', `/dashboard/extension-auth${search('b')}`)

    await act(async () => { pending.resolve({ redirectUrl: returnUrl('c') }); await pending.promise })
    expect(replace).not.toHaveBeenCalled()
  })

  it('starts a fresh handoff on sign-in and clears an old scope error', async () => {
    createExtensionAuthHandoff.mockRejectedValueOnce(new Error('Previous request failed'))
    const next = deferredHandoff()
    createExtensionAuthHandoff.mockReturnValueOnce(next.promise)
    const { rerender } = render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" />)
    expect(await screen.findByText('Previous request failed')).toBeInTheDocument()
    rerender(<ExtensionAuthPage apiBase="/api" accessToken={null} />)
    expect(screen.getByTestId('login')).toBeInTheDocument()
    rerender(<ExtensionAuthPage apiBase="/api" accessToken="account-a" />)
    expect(screen.queryByText('Previous request failed')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Connecting')).toBeInTheDocument()
    expect(createExtensionAuthHandoff).toHaveBeenCalledTimes(2)
  })

  it('starts a new request after remount even with identical launch data and account', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    createExtensionAuthHandoff
      .mockResolvedValueOnce({ redirectUrl: returnUrl('c') })
      .mockResolvedValueOnce({ redirectUrl: returnUrl('d') })
    const first = render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith(returnUrl('c')))
    first.unmount()

    render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" />)
    await waitFor(() => expect(replace).toHaveBeenLastCalledWith(returnUrl('d')))
    expect(createExtensionAuthHandoff).toHaveBeenCalledTimes(2)
  })

  it('shows specific and fallback handoff failures', async () => {
    window.history.replaceState({}, '', `/dashboard/extension-auth${search('d')}`)
    createExtensionAuthHandoff.mockRejectedValueOnce(new Error('Extension is not allowed'))
    let view = render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" />)
    expect(await screen.findByText('Extension is not allowed')).toBeInTheDocument()
    view.unmount()

    window.history.replaceState({}, '', `/dashboard/extension-auth${search('e')}`)
    createExtensionAuthHandoff.mockRejectedValueOnce('offline')
    view = render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" />)
    expect(await screen.findByText('Could not connect the extension')).toBeInTheDocument()
    view.unmount()
  })

  it('rejects an invalid server callback and ignores failures after unmount', async () => {
    window.history.replaceState({}, '', `/dashboard/extension-auth${search('f')}`)
    createExtensionAuthHandoff.mockResolvedValueOnce({ redirectUrl: 'https://evil.example/callback' })
    let view = render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" />)
    expect(await screen.findByText('CRRT returned an invalid extension callback')).toBeInTheDocument()
    view.unmount()

    window.history.replaceState({}, '', `/dashboard/extension-auth${search('g')}`)
    let reject!: (cause: unknown) => void
    createExtensionAuthHandoff.mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
    view = render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" />)
    view.unmount()
    reject(new Error('late failure'))
    await Promise.resolve()
    expect(screen.queryByText('late failure')).not.toBeInTheDocument()
  })
})
