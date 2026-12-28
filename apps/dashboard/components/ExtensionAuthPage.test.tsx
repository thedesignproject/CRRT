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
    render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken={null} userId={null} />)
    expect(screen.getByTestId('login')).toHaveTextContent('"initialMode":"signup"')
    expect(screen.getByTestId('login')).toHaveTextContent('/dashboard/extension-auth')
  })

  it('rejects malformed launch parameters before authentication', () => {
    window.history.replaceState({}, '', '/dashboard/extension-auth?state=bad')
    render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken={null} userId={null} />)
    expect(screen.getByRole('heading', { name: 'This sign-in link is invalid' })).toBeInTheDocument()
    expect(createExtensionAuthHandoff).not.toHaveBeenCalled()
  })

  it('does not request a handoff for malformed authenticated launches', () => {
    window.history.replaceState({}, '', '/dashboard/extension-auth?state=bad')
    render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" userId="user" />)
    expect(screen.getByRole('heading', { name: 'This sign-in link is invalid' })).toBeInTheDocument()
    expect(createExtensionAuthHandoff).not.toHaveBeenCalled()
  })

  it('creates one handoff under strict rendering and returns to Chrome', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    createExtensionAuthHandoff.mockResolvedValue({ redirectUrl: `${redirectUri}?code=${'c'.repeat(43)}&state=${'a'.repeat(43)}` })
    render(<StrictMode><ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" userId="user" /></StrictMode>)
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
    const { rerender } = render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" userId="a" />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith(returnUrl('c')))

    rerender(<ExtensionAuthPage apiBase="/api" accessToken="account-b" userId="b" />)

    await waitFor(() => expect(replace).toHaveBeenLastCalledWith(returnUrl('d')))
    expect(createExtensionAuthHandoff).toHaveBeenCalledTimes(2)
    expect(createExtensionAuthHandoff).toHaveBeenLastCalledWith('/api', 'account-b', expect.objectContaining({ state: 'a'.repeat(43) }))
  })

  it.each([
    { name: 'account', apiBase: '/api', token: 'account-b', userId: 'b', query: search(), callback: redirectUri, state: 'a' },
    { name: 'API base', apiBase: '/other', token: 'account-a', userId: 'a', query: search(), callback: redirectUri, state: 'a' },
    { name: 'challenge', apiBase: '/api', token: 'account-a', userId: 'a', query: search('a', 'signin', { code_challenge: 'q'.repeat(43) }), callback: redirectUri, state: 'a' },
    { name: 'redirect URI', apiBase: '/api', token: 'account-a', userId: 'a', query: search('a', 'signin', { redirect_uri: `https://${'b'.repeat(32)}.chromiumapp.org/crrt-auth` }), callback: `https://${'b'.repeat(32)}.chromiumapp.org/crrt-auth`, state: 'a' },
    { name: 'state', apiBase: '/api', token: 'account-a', userId: 'a', query: search('b'), callback: redirectUri, state: 'b' },
  ])('ignores an older pending response after the $name changes', async ({ apiBase, token, userId, query, callback, state }) => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    const first = deferredHandoff()
    const second = deferredHandoff()
    createExtensionAuthHandoff.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { rerender } = render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" userId="a" />)

    window.history.replaceState({}, '', `/dashboard/extension-auth${query}`)
    rerender(<ExtensionAuthPage apiBase={apiBase} accessToken={token} userId={userId} />)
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

  it('keeps the open handoff, and its answer, when the same person gets a new token', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    const pending = deferredHandoff()
    createExtensionAuthHandoff.mockReturnValueOnce(pending.promise).mockRejectedValue(new Error('second handoff'))
    const { rerender } = render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" userId="a" />)
    rerender(<ExtensionAuthPage apiBase="/api" accessToken="account-a-refreshed" userId="a" />)
    await act(async () => { pending.resolve({ redirectUrl: returnUrl('c') }); await pending.promise })
    rerender(<ExtensionAuthPage apiBase="/api" accessToken="account-a-again" userId="a" />)

    expect(createExtensionAuthHandoff).toHaveBeenCalledOnce()
    expect(replace).toHaveBeenCalledExactlyOnceWith(returnUrl('c'))
    expect(screen.queryByText('second handoff')).not.toBeInTheDocument()
  })

  it.each(['before', 'after'])('tries a failed handoff again when the token was renewed %s it failed, and only once per token', async (order) => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    let fail!: (cause: Error) => void
    createExtensionAuthHandoff
      .mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
      .mockRejectedValueOnce(new Error('Still unavailable'))
      .mockResolvedValueOnce({ redirectUrl: returnUrl('c') })
    const page = (token: string) => <ExtensionAuthPage apiBase="/api" accessToken={token} userId="a" />
    const { rerender } = render(page('first'))
    if (order === 'before') rerender(page('second'))
    await act(async () => fail(new Error('Unavailable')))
    if (order === 'after') {
      expect(screen.getByText('Unavailable')).toBeInTheDocument()
      rerender(page('second'))
    }
    expect(await screen.findByText('Still unavailable')).toBeInTheDocument()
    expect(createExtensionAuthHandoff.mock.calls.map(([, token]) => token)).toEqual(['first', 'second'])

    rerender(page('third'))
    await waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith(returnUrl('c')))
    rerender(page('fourth'))
    await act(async () => {})
    expect(replace).toHaveBeenCalledOnce()
    expect(createExtensionAuthHandoff).toHaveBeenCalledTimes(3)
  })

  it('starts over for the next person after a sign-out', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    const first = deferredHandoff()
    const second = deferredHandoff()
    createExtensionAuthHandoff.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { rerender } = render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" userId="a" />)
    rerender(<ExtensionAuthPage apiBase="/api" accessToken={null} userId={null} />)
    rerender(<ExtensionAuthPage apiBase="/api" accessToken="account-b" userId="b" />)
    await act(async () => { second.resolve({ redirectUrl: returnUrl('d') }); await second.promise })
    await act(async () => { first.resolve({ redirectUrl: returnUrl('c') }); await first.promise })
    expect(replace).toHaveBeenCalledExactlyOnceWith(returnUrl('d'))
  })

  it('does not navigate if the launch query has changed before the page rerenders', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    const pending = deferredHandoff()
    createExtensionAuthHandoff.mockReturnValue(pending.promise)
    render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" userId="a" />)
    window.history.replaceState({}, '', `/dashboard/extension-auth${search('b')}`)

    await act(async () => { pending.resolve({ redirectUrl: returnUrl('c') }); await pending.promise })
    expect(replace).not.toHaveBeenCalled()
  })

  it('starts a fresh handoff on sign-in and clears an old scope error', async () => {
    createExtensionAuthHandoff.mockRejectedValueOnce(new Error('Previous request failed'))
    const next = deferredHandoff()
    createExtensionAuthHandoff.mockReturnValueOnce(next.promise)
    const { rerender } = render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" userId="a" />)
    expect(await screen.findByText('Previous request failed')).toBeInTheDocument()
    rerender(<ExtensionAuthPage apiBase="/api" accessToken={null} userId={null} />)
    expect(screen.getByTestId('login')).toBeInTheDocument()
    rerender(<ExtensionAuthPage apiBase="/api" accessToken="account-a" userId="a" />)
    expect(screen.queryByText('Previous request failed')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Connecting')).toBeInTheDocument()
    expect(createExtensionAuthHandoff).toHaveBeenCalledTimes(2)
  })

  it('starts a new request after remount even with identical launch data and account', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    createExtensionAuthHandoff
      .mockResolvedValueOnce({ redirectUrl: returnUrl('c') })
      .mockResolvedValueOnce({ redirectUrl: returnUrl('d') })
    const first = render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" userId="a" />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith(returnUrl('c')))
    first.unmount()

    render(<ExtensionAuthPage apiBase="/api" accessToken="account-a" userId="a" />)
    await waitFor(() => expect(replace).toHaveBeenLastCalledWith(returnUrl('d')))
    expect(createExtensionAuthHandoff).toHaveBeenCalledTimes(2)
  })

  it('shows specific and fallback handoff failures', async () => {
    window.history.replaceState({}, '', `/dashboard/extension-auth${search('d')}`)
    createExtensionAuthHandoff.mockRejectedValueOnce(new Error('Extension is not allowed'))
    let view = render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" userId="user" />)
    expect(await screen.findByText('Extension is not allowed')).toBeInTheDocument()
    view.unmount()

    window.history.replaceState({}, '', `/dashboard/extension-auth${search('e')}`)
    createExtensionAuthHandoff.mockRejectedValueOnce('offline')
    view = render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" userId="user" />)
    expect(await screen.findByText('Could not connect the extension')).toBeInTheDocument()
    view.unmount()
  })

  it('rejects an invalid server callback and ignores failures after unmount', async () => {
    window.history.replaceState({}, '', `/dashboard/extension-auth${search('f')}`)
    createExtensionAuthHandoff.mockResolvedValueOnce({ redirectUrl: 'https://evil.example/callback' })
    let view = render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" userId="user" />)
    expect(await screen.findByText('CRRT returned an invalid extension callback')).toBeInTheDocument()
    view.unmount()

    window.history.replaceState({}, '', `/dashboard/extension-auth${search('g')}`)
    let reject!: (cause: unknown) => void
    createExtensionAuthHandoff.mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
    view = render(<ExtensionAuthPage apiBase="https://crrt.ai/api" accessToken="access" userId="user" />)
    view.unmount()
    reject(new Error('late failure'))
    await Promise.resolve()
    expect(screen.queryByText('late failure')).not.toBeInTheDocument()
  })
})
