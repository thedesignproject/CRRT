import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitHubRepositorySettings } from './GitHubRepositorySettings'

const API = 'https://api.example.com'
const props = { apiBase: API, accessToken: 'session-token', projectKey: 'portfolio' }

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function repoConfig(status: 'disconnected' | 'reconnect_required' | 'connected') {
  const hasRepo = status !== 'disconnected'
  return {
    projectKey: 'portfolio',
    repoUrl: hasRepo ? 'https://github.com/PyPranav/Portfolio-Mac' : null,
    githubOwner: hasRepo ? 'PyPranav' : null,
    githubRepo: hasRepo ? 'Portfolio-Mac' : null,
    githubConnectionStatus: status,
  }
}

const grant = { provider: 'github', code: 'code', state: 'state' }

function finished(overrides: Record<string, unknown> = {}) {
  return {
    installationToken: 'signed-installation-proof',
    repositories: [
      { owner: 'PyPranav', name: 'Portfolio-Mac', repoUrl: 'https://github.com/PyPranav/Portfolio-Mac' },
      { owner: 'PyPranav', name: 'Tower_of_Hanoi', repoUrl: 'https://github.com/PyPranav/Tower_of_Hanoi' },
    ],
    githubAccountLogin: 'PyPranav',
    ...overrides,
  }
}

function receive(source: Window, origin = window.location.origin) {
  return act(async () => {
    window.dispatchEvent(new MessageEvent('message', { origin, source, data: { type: 'crrt:connect', ...grant } }))
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('<GitHubRepositorySettings />', () => {
  it('shows a connected repository and confirms before disconnecting', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(repoConfig('connected')))
      .mockResolvedValueOnce(json(repoConfig('disconnected')))
    vi.stubGlobal('fetch', fetchMock)

    render(<GitHubRepositorySettings {...props} />)
    expect(await screen.findByText('PyPranav/Portfolio-Mac')).toBeInTheDocument()
    expect(screen.getByText('Connected and ready for GitHub issues.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(screen.getByText(/stop creating issues/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText(/stop creating issues/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect repository' }))
    await screen.findByRole('button', { name: 'Connect GitHub' })
    expect(screen.getByText('No repository connected')).toBeInTheDocument()
    expect(screen.getByText(/repository that will receive feedback issues/)).toBeInTheDocument()

    const [, request] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(request.method).toBe('PATCH')
    expect(request.headers).toMatchObject({ Authorization: 'Bearer session-token' })
    expect(JSON.parse(String(request.body))).toEqual({ repoUrl: null })
  })

  it('reuses an installation, finishes only its own popup result, and connects the selected repo', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/repo-config') && init?.method === 'PATCH') return json(repoConfig('connected'))
      if (url.endsWith('/repo-config')) return json(null)
      if (url.endsWith('/v1/integrations/complete')) return json(finished())
      return json({
        installUrl: 'https://github.com/apps/crrt/installations/new?state=fresh',
        installations: [{
          id: 'safe-reference',
          githubAccountLogin: 'acme',
          githubAccountType: 'Organization',
          lastVerifiedAt: '2026-07-20T00:00:00.000Z',
          authorizeUrl: 'https://github.com/login/oauth/authorize?state=reuse',
        }],
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const popup = { closed: false, close: vi.fn() } as unknown as Window
    const open = vi.spyOn(window, 'open').mockReturnValue(popup)

    render(<GitHubRepositorySettings {...props} apiBase="http://127.0.0.1:3001/api" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Connect GitHub' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Use organization @acme' }))
    expect(open).toHaveBeenCalledWith(
      'https://github.com/login/oauth/authorize?state=reuse',
      'crrt-github-connect',
    )

    await receive(popup, 'http://127.0.0.1:3001')
    await receive(window)
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/complete'))).toBe(false)

    await receive(popup)
    expect(popup.close).toHaveBeenCalledOnce()
    const completion = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/complete'))!
    expect(completion[1]).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer session-token' } })
    expect(JSON.parse(String(completion[1]?.body))).toEqual({ ...grant, confirmed: true })
    const select = await screen.findByLabelText('Repository · @PyPranav')
    fireEvent.change(select, { target: { value: 'https://github.com/PyPranav/Tower_of_Hanoi' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect repository' }))

    await screen.findByText('Connected and ready for GitHub issues.')
    const patchCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')!
    expect(JSON.parse(String(patchCall[1]?.body))).toEqual({
      repoUrl: 'https://github.com/PyPranav/Tower_of_Hanoi',
      installationToken: 'signed-installation-proof',
    })
  })

  it('handles reconnect, blocked popups, and each way a connection can fail', async () => {
    const results = [
      json({ error: 'A different CRRT account started this connection.' }, 403),
      json(finished({ repositories: [{ owner: 'x', name: 'y', repoUrl: 'javascript:alert(1)' }] })),
      json(finished({ installationToken: undefined })),
      json(finished({ repositories: [], githubAccountLogin: undefined })),
    ]
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/repo-config')) return json(repoConfig('reconnect_required'))
      if (String(input).endsWith('/complete')) return results.shift()!
      return json({ installUrl: 'https://github.com/apps/crrt/installations/new?state=fresh', installations: [] })
    }))
    const popup = { closed: false, close: vi.fn() } as unknown as Window
    const open = vi.spyOn(window, 'open').mockReturnValueOnce(null).mockReturnValue(popup)

    render(<GitHubRepositorySettings {...props} />)
    expect(await screen.findByText('Reconnect required')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect GitHub' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Install the CRRT GitHub App' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Allow pop-ups')

    for (const message of [
      'A different CRRT account started this connection.',
      'GitHub authorization could not be completed',
      'GitHub authorization could not be completed',
      'no accessible repositories',
    ]) {
      fireEvent.click(screen.getByRole('button', { name: 'Install the CRRT GitHub App' }))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      await receive(popup)
      expect(screen.getByRole('alert')).toHaveTextContent(message)
      expect(screen.queryByLabelText(/Repository/)).not.toBeInTheDocument()
    }
    expect(open).toHaveBeenCalledTimes(5)
  })

  it('lets people try again after closing the popup early', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/repo-config')
      ? json(null)
      : json({ installUrl: 'https://github.com/apps/crrt/installations/new?state=fresh', installations: [] })))
    const popup = { closed: false, close: vi.fn() } as unknown as { closed: boolean }
    vi.spyOn(window, 'open').mockReturnValue(popup as Window)
    render(<GitHubRepositorySettings {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Connect GitHub' }))
    const install = await screen.findByRole('button', { name: 'Install the CRRT GitHub App' })
    fireEvent.click(install)
    expect(install).toBeDisabled()
    popup.closed = true
    await waitFor(() => expect(install).toBeEnabled(), { timeout: 2_000 })
  })

  it('offers retry after a configuration load failure', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('database unavailable', { status: 500 }))
      .mockResolvedValueOnce(json(null))
    vi.stubGlobal('fetch', fetchMock)

    render(<GitHubRepositorySettings {...props} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('database unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByRole('button', { name: 'Connect GitHub' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
