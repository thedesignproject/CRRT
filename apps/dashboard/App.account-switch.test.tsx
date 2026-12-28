import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real App, hooks, components and API client; only the network and the auth client are stand-ins.
const auth = vi.hoisted(() => ({ session: null as unknown, listeners: new Set<(event: string, session: unknown) => void>() }))
vi.mock('./lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel }
  return { supabase: {
    channel: () => channel, removeChannel: () => {},
    auth: {
      getSession: async () => ({ data: { session: auth.session } }),
      onAuthStateChange: (listener: (event: string, session: unknown) => void) => {
        auth.listeners.add(listener)
        return { data: { subscription: { unsubscribe: () => auth.listeners.delete(listener) } } }
      },
      signOut: async () => {},
    },
  } }
})
import { App } from './App'

interface Call { method: string; path: string; token: string; body: Record<string, unknown> | null; answer: (body: unknown, status?: number) => Promise<void> }
let calls: Call[]
let hold: (call: Call) => boolean
/** Overrides the server's answer for some calls, with an optional status. */
let special: (call: Call) => { body: unknown; status?: number } | undefined
let server: { name: string; domains: string[]; instructions: string; invites: Array<{ email: string; role: string }>; role: string }
const effects: string[] = []

const isAda = (token: string) => token.startsWith('ada')
const feedback = {
  id: 'c1', projectId: 'shared', pageUrl: 'https://site.test/', selector: 'body', x: 1, y: 1, body: 'Ada comment', visibility: 'shared',
  reviewStatus: 'accepted', implementationStatus: 'unassigned', claimedByAgentId: null, imageUrl: null, authorName: 'Ada',
  createdAt: '2026-10-30T12:00:00Z', updatedAt: '2026-10-30T12:00:00Z', externalWork: [],
}

function reply({ method, path, token, body }: Call): unknown {
  const ada = isAda(token)
  const project = {
    publicKey: 'shared', slug: 'shared', name: ada ? server.name : 'Bob view', allowedOrigins: ada ? [...server.domains] : [],
    createdAt: '2026-10-30T12:00:00Z', updatedAt: '2026-10-30T12:00:00Z',
  }
  if (path === '/v1/projects') return [{ ...project, role: ada ? 'owner' : 'member', capabilities: ['feedback:read', 'feedback:manage', 'agent:operate', ...(ada ? ['project:manage'] : [])] }]
  if (path === '/v1/projects/shared') {
    if (body?.name) server.name = body.name as string
    if (body?.allowedOrigins) server.domains = body.allowedOrigins as string[]
    return { ...project, name: server.name, allowedOrigins: [...server.domains] }
  }
  if (path.endsWith('/members/team')) { server.role = body!.role as string; return {} }
  if (path.endsWith('/members')) return [
    { userId: 'ada', email: 'ada@example.test', role: 'owner' }, { userId: 'bob', email: 'bob@example.test', role: 'member' },
    { userId: 'team', email: 'team@example.test', role: server.role },
  ]
  if (path.endsWith('/shared/invites')) {
    if (method === 'POST') server.invites.push(body as typeof server.invites[number])
    return [...server.invites]
  }
  if (path.endsWith('/repo-config')) {
    if (method === 'PATCH') server.instructions = body!.agentInstructions as string
    return { agentInstructions: server.instructions, githubConnectionStatus: 'disconnected', repoUrl: null }
  }
  if (path.includes('/comments')) return ada ? [feedback] : []
  if (path.includes('/integrations/linear')) return { connected: false, destinations: [], authorizeUrl: 'https://linear.app/oauth?state=ada' }
  if (path.includes('/integrations/jira')) return { connected: false, destinations: [], authorizeUrl: 'https://auth.atlassian.com/authorize?state=ada' }
  if (path === '/v1/billing' && method === 'POST') return { url: 'https://checkout.stripe.com/ada' }
  if (path.startsWith('/v1/billing')) return { enabled: false }
  if (path.includes('/prompt')) return { prompt: 'Ada prompt' }
  if (path === '/v1/feedback-shares') return { shareId: 's1', slug: 's1', token: 'share', tokenUrl: 'https://site.test/s1', commentCount: 1 }
  if (path.includes('/delivery') || path.includes('/dispatch')) return { listeners: [], dispatches: [] }
  if (path.includes('/next-steps')) return { steps: [] }
  if (path.startsWith('/v1/agent-runs')) return { runs: [] }
  if (path.includes('/events')) return { events: [], nextCursor: 0 }
  if (path.startsWith('/v1/agent/shares')) return { share: { id: 's1' }, project: { publicKey: 'shared' }, presence: [], comments: [] }
  if (path.includes('/storybook/connections')) return { state: 'not_connected', connections: [] }
  return []
}

const session = (id: string, token = id) => ({ access_token: token, user: { id, email: `${id}@example.test` } })
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
async function emit(event: string, next: unknown) {
  await act(async () => { auth.session = next; for (const listener of [...auth.listeners]) listener(event, next) })
  await settle()
}
const refreshToken = () => emit('TOKEN_REFRESHED', session('ada', 'ada-refreshed'))
const changes = {
  'Bob replaces Ada': () => emit('SIGNED_IN', session('bob')),
  'Ada signs out and Bob signs in': async () => { await emit('SIGNED_OUT', null); await emit('SIGNED_IN', session('bob')) },
}

beforeEach(() => {
  calls = []
  hold = () => false
  special = () => undefined
  effects.length = 0
  server = { name: 'Ada project', domains: [], instructions: 'saved instructions', invites: [], role: 'member' }
  auth.listeners.clear()
  auth.session = session('ada')
  window.history.replaceState({}, '', '/')
  vi.spyOn(window.location, 'assign').mockImplementation((url) => { effects.push(`navigate ${url}`) })
  vi.spyOn(window, 'open').mockImplementation((url) => { effects.push(`open ${url}`); return { closed: false } as Window })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { effects.push(`clipboard ${text}`) } } })
  vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) => new Promise<Response>((resolve) => {
    const url = new URL(input, 'https://local.test')
    const respond = (body: unknown, status = 200) => resolve(new Response(JSON.stringify(body), { status }))
    const call: Call = {
      method: init.method ?? 'GET', path: url.pathname.replace(/^\/api/, ''), token: new Headers(init.headers).get('authorization')?.replace('Bearer ', '') ?? '',
      body: init.body ? JSON.parse(String(init.body)) : null,
      answer: async (body, status) => { respond(body, status); await settle(); await settle() },
    }
    calls.push(call)
    if (hold(call)) return
    const answer = special(call) ?? { body: reply(call) }
    respond(answer.body, answer.status)
  }))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const click = (name: string | RegExp) => fireEvent.click(screen.getAllByRole('button', { name })[0])
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const ready = (name: string | RegExp) => waitFor(() => expect(screen.getAllByRole('button', { name })[0]).toBeEnabled())
async function open() { render(<App />); await ready('Settings'); await ready(/Next steps/) }
async function openSettings() { click('Settings'); await screen.findByLabelText('Agent instructions'); await ready('Connect Linear'); await ready('Connect Jira'); await settle() }
/** Runs an action whose request stays unanswered, and returns that request. */
async function holdWhile(matches: (call: Call) => boolean, action: () => unknown) {
  hold = matches
  await action()
  await waitFor(() => expect(calls.some(matches)).toBe(true))
  hold = () => false
  return calls.find(matches)!
}
const save = (path: string, method: string) => (call: Call) => call.path === path && call.method === method

describe.each(Object.entries(changes))('when %s', (_name, change) => {
  async function expectNothingLate(request: Call, answer: unknown) {
    await change()
    const seen = calls.length
    await request.answer(answer)
    expect(effects).toEqual([])
    expect(calls.slice(seen).filter((call) => isAda(call.token))).toEqual([])
    expect(document.body.textContent).not.toMatch(/Ada/)
  }

  it('does not open the checkout Ada started', async () => {
    const respond = globalThis.fetch
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => input.endsWith('/v1/feedback-shares')
      ? Promise.resolve(new Response(JSON.stringify({ error: 'Upgrade', code: 'upgrade_required' }), { status: 402 })) : respond(input, init))
    await open()
    click(/Next steps/)
    await screen.findByRole('button', { name: 'Upgrade plan' })
    const checkout = await holdWhile(save('/v1/billing', 'POST'), () => click('Upgrade plan'))
    await expectNothingLate(checkout, { url: 'https://checkout.stripe.com/ada' })
  })

  it('does not copy the prompt Ada asked for', async () => {
    await open()
    click(/Next steps/)
    await settle(); await settle()
    const prompt = await holdWhile((call) => call.path.includes('/prompt'), () => click(/copy/i))
    await expectNothingLate(prompt, { prompt: 'Ada prompt' })
  })

  it('does not continue a bulk handoff', async () => {
    await open()
    fireEvent.click(screen.getByRole('tab', { name: /^All/ }))
    click('Select')
    fireEvent.click(document.querySelector('input[aria-label^="Select feedback"]')!)
    const share = await holdWhile(save('/v1/feedback-shares', 'POST'), () => click('Copy as prompt'))
    await expectNothingLate(share, { shareId: 's1', slug: 's1', token: 'share', tokenUrl: '', commentCount: 1 })
  })

  it.each([
    ['Linear', 'https://linear.app/oauth?state=ada'],
    ['Jira', 'https://auth.atlassian.com/authorize?state=ada'],
  ])('does not open the %s authorization Ada started', async (provider, authorizeUrl) => {
    await open()
    await openSettings()
    calls = []
    const connect = await holdWhile((call) => call.path.includes(`/integrations/${provider.toLowerCase()}`), () => click(`Connect ${provider}`))
    await expectNothingLate(connect, { connected: false, destinations: [], authorizeUrl })
  })

  it('does not reload anything after a save Ada started', async () => {
    await open()
    await openSettings()
    type('Add allowed domain', 'one.example')
    const domains = await holdWhile(save('/v1/projects/shared', 'PATCH'), () => click('Add'))
    await expectNothingLate(domains, { publicKey: 'shared', name: 'Ada project', allowedOrigins: ['one.example'] })
  })
})

describe('when Ada gets a new token', () => {
  it('keeps drafts, focus and admin sections while Settings reloads', async () => {
    await open()
    await openSettings()
    type('Agent instructions', 'unsaved draft')
    type('Company email domain', '@half')
    const field = screen.getByLabelText('Invite by email')
    field.focus()
    type('Invite by email', 'new@exam')
    const reload = await holdWhile((call) => call.path.endsWith('/members') && call.token === 'ada-refreshed', refreshToken)
    const unchanged = () => {
      expect(screen.getByLabelText('Invite by email')).toBe(field)
      expect(field).toHaveFocus()
      expect(field).toHaveValue('new@exam')
      expect(screen.getByLabelText('Agent instructions')).toHaveValue('unsaved draft')
      expect(screen.getByLabelText('Company email domain')).toHaveValue('@half')
      expect(screen.getByText('team@example.test')).toBeInTheDocument()
      expect(screen.queryByText(/read-only access/)).not.toBeInTheDocument()
    }
    unchanged()
    await reload.answer(reply(reload))
    unchanged()
  })

  it('shows new instructions from the server when nothing is unsaved', async () => {
    await open()
    await openSettings()
    server.instructions = 'changed elsewhere'
    await refreshToken()
    await waitFor(() => expect(screen.getByLabelText('Agent instructions')).toHaveValue('changed elsewhere'))
  })

  it('keeps an unsaved draft even when the server text changed', async () => {
    await open()
    await openSettings()
    type('Agent instructions', 'unsaved draft')
    server.instructions = 'changed elsewhere'
    await refreshToken()
    await waitFor(() => expect(calls.some((call) => call.path.endsWith('/repo-config') && call.token === 'ada-refreshed')).toBe(true))
    await settle(); await settle()
    expect(screen.getByLabelText('Agent instructions')).toHaveValue('unsaved draft')
  })

  it('lists an invite and a role change that finish afterwards', async () => {
    await open()
    await openSettings()
    type('Invite by email', 'late@example.test')
    const invite = await holdWhile(save('/v1/projects/shared/invites', 'POST'), () => click('Invite'))
    const role = await holdWhile(save('/v1/projects/shared/members/team', 'PATCH'), () => type('Role for team@example.test', 'admin'))
    await refreshToken()
    await invite.answer(reply(invite))
    await role.answer(reply(role))
    expect(screen.getByText('late@example.test')).toBeInTheDocument()
    expect(screen.getByLabelText('Role for team@example.test')).toHaveValue('admin')
  })
})

/** Every request for a path since `from`, by token. */
const tokens = (path: string, from = 0) => calls.slice(from).filter((call) => call.path.endsWith(path) && call.method === 'GET').map((call) => call.token)
const unavailable = { body: { error: 'Unavailable' }, status: 503 }

describe('when Ada gets a new token after something failed or changed', () => {
  const panels = ['/integrations/linear', '/integrations/jira', '/email-domains', '/repo-config']

  it('reads every panel again, clears its error and shows what changed', async () => {
    await open()
    special = (call) => panels.some((path) => call.path.endsWith(path)) ? { body: { error: 'Expired' }, status: 401 } : undefined
    click('Settings')
    await screen.findByText('Could not load the Linear connection.')
    await screen.findByText('Could not load the Jira connection.')
    await settle()
    expect(screen.getAllByRole('alert').length).toBeGreaterThanOrEqual(panels.length)

    const tracker = (workspace: string) => ({ body: { connected: true, workspace, destinations: [], selectedDestinationId: null } })
    special = (call) => call.path.endsWith('/integrations/linear') ? tracker('Linear team')
      : call.path.endsWith('/integrations/jira') ? tracker('Jira site')
        : call.path.endsWith('/email-domains') ? { body: [{ domain: 'company.test' }] }
          : call.path.endsWith('/repo-config') ? { body: { agentInstructions: 'saved instructions', githubConnectionStatus: 'connected', githubOwner: 'owner', githubRepo: 'repo', repoUrl: 'https://github.com/owner/repo' } }
            : undefined
    const from = calls.length
    await refreshToken()
    for (const text of ['Linear team', 'Jira site', '@company.test', 'owner/repo']) expect(await screen.findByText(text)).toBeInTheDocument()
    expect(screen.queryAllByRole('alert')).toEqual([])
    for (const path of panels) expect(new Set(tokens(path, from))).toEqual(new Set(['ada-refreshed']))
  })

  it('keeps an open GitHub picker while its panel reads again', async () => {
    await open()
    await openSettings()
    special = (call) => call.path.includes('/github/') ? { body: { installUrl: 'https://github.com/apps/crrt/installations/new', installations: [] } } : undefined
    click('Connect GitHub')
    const option = await screen.findByRole('button', { name: 'Install the CRRT GitHub App' })
    option.focus()
    await refreshToken()
    expect(option).toBeInTheDocument()
    expect(option).toHaveFocus()
  })

  const attempt = (overrides = {}) => ({ id: 'attempt', expires_at: new Date(Date.now() + 600_000).toISOString(), claimed_at: null, revoked_at: null, ...overrides })
  /** Opens the Storybook panel and generates a command that lasts for `lifetime` ms. */
  async function requestCommand(lifetime = 600_000) {
    await open()
    await openSettings()
    click('+ Connect Storybook')
    await ready('Connect Storybook')
    const expiresAt = new Date(Date.now() + lifetime).toISOString()
    const pairing = await holdWhile(save('/v1/storybook/pairings', 'POST'), () => click('Connect Storybook'))
    return { expiresAt, answer: () => pairing.answer({ code: 'once-only', expiresAt, connectionId: 'attempt' }) }
  }
  const connections = (...list: unknown[]) => { special = (call) => call.path.includes('/storybook/connections') ? { body: { connections: list } } : undefined }

  it.each(['before', 'after'])('shows a Storybook that connected %s its command expired', async (when) => {
    const command = await requestCommand(when === 'after' ? 60 : undefined)
    await command.answer()
    expect(screen.getByText(/once-only/)).toBeInTheDocument()
    if (when === 'after') await screen.findByText('Connection command expired')
    connections(attempt({ claimed_at: new Date().toISOString(), expires_at: command.expiresAt }))
    await refreshToken()
    expect(await screen.findByText('Storybook connected')).toBeInTheDocument()
    expect(screen.getByText('Storybook', { selector: 'p' })).toHaveTextContent('Storybook Connected')
  })

  it('shows a Storybook that connected after its panel was closed', async () => {
    const command = await requestCommand()
    await command.answer()
    click('Close')
    connections(attempt({ claimed_at: new Date().toISOString() }))
    await refreshToken()
    expect(await screen.findByRole('button', { name: 'Manage Storybook' })).toBeInTheDocument()
  })

  it('keeps an unclaimed command, and brings it back after a failed check', async () => {
    const command = await requestCommand()
    await command.answer()
    connections(attempt())
    await refreshToken()
    expect(screen.getByText(/once-only/)).toBeInTheDocument()

    special = (call) => call.path.includes('/storybook/connections') ? { body: { error: 'Unauthorized' }, status: 401 } : undefined
    click('Check connection')
    await screen.findByText('Sign in again')
    connections(attempt())
    await emit('TOKEN_REFRESHED', session('ada', 'ada-again'))
    expect(await screen.findByText(/once-only/)).toBeInTheDocument()
    expect(screen.queryByText('Sign in again')).not.toBeInTheDocument()
  })

  it('shows a Storybook command requested just before', async () => {
    const command = await requestCommand()
    await refreshToken()
    await command.answer()
    expect(screen.getByText(/once-only/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check connection' })).toBeEnabled()
  })

  it.each(['/shared/invites', '/repo-config'])('keeps what Settings shows when only %s fails, until access is gone', async (path) => {
    server.invites = [{ email: 'pending@example.test', role: 'member' }]
    await open()
    await openSettings()
    const editor = screen.getByLabelText('Agent instructions')
    editor.focus()
    special = (call) => call.path.endsWith(path) ? unavailable : undefined
    await refreshToken()
    expect(await screen.findByText(/may be out of date/)).toBeInTheDocument()
    expect(screen.getByText('pending@example.test')).toBeInTheDocument()
    expect(screen.getByLabelText('Agent instructions')).toBe(editor)
    expect(editor).toHaveValue('saved instructions')
    expect(editor).toBeEnabled()
    expect(editor).toHaveFocus()

    special = (call) => call.path.endsWith('/members') ? { body: { error: 'Forbidden' }, status: 403 } : undefined
    await emit('TOKEN_REFRESHED', session('ada', 'ada-again'))
    await waitFor(() => expect(screen.queryByLabelText('Agent instructions')).not.toBeInTheDocument())
    expect(screen.queryByText('pending@example.test')).not.toBeInTheDocument()
  })

  it('keeps an unsaved project name when the saved name changed', async () => {
    await open()
    await openSettings()
    type('Name', 'unsaved name')
    server.name = 'Changed elsewhere'
    await refreshToken()
    await waitFor(() => expect(screen.getAllByText('Changed elsewhere').length).toBeGreaterThan(0))
    expect(screen.getByLabelText('Name')).toHaveValue('unsaved name')
  })

  it('tries a failed extension sign-in again, once', async () => {
    const redirectUri = `https://${'a'.repeat(32)}.chromiumapp.org/crrt-auth`
    const state = 'a'.repeat(43)
    window.history.replaceState({}, '', `/extension-auth?${new URLSearchParams({ state, code_challenge: 'p'.repeat(43), redirect_uri: redirectUri, intent: 'signin' })}`)
    vi.spyOn(window.location, 'replace').mockImplementation((url) => { effects.push(`replace ${url}`) })
    const isHandoff = (call: Call) => call.method === 'POST' && call.path.includes('/extension/')
    special = (call) => isHandoff(call) ? unavailable : undefined
    render(<App />)
    await screen.findByText('Could not connect CRRT')
    const redirectUrl = `${redirectUri}?code=${'c'.repeat(43)}&state=${state}`
    special = (call) => isHandoff(call) ? { body: { redirectUrl } } : undefined
    await refreshToken()
    await emit('TOKEN_REFRESHED', session('ada', 'ada-again'))
    expect(calls.filter(isHandoff).map((call) => call.token)).toEqual(['ada', 'ada-refreshed'])
    expect(effects).toEqual([`replace ${redirectUrl}`])
  })
})

it('uses the first project list when a second read, started by window focus, fails', async () => {
  const first = await holdWhile(save('/v1/projects', 'GET'), () => { render(<App />) })
  special = (call) => call.path === '/v1/projects' ? unavailable : undefined
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await settle()
  expect(tokens('/v1/projects')).toHaveLength(2)
  await first.answer(reply(first))
  await waitFor(() => expect(screen.getAllByText('Ada project').length).toBeGreaterThan(0))
})

describe('when Settings closes before a save finishes', () => {
  const back = () => click('Back to feedback')

  it.each(['after', 'before'])('keeps the first domain when a second is added %s it finishes', async (order) => {
    await open()
    await openSettings()
    type('Add allowed domain', 'one.example')
    const first = await holdWhile(save('/v1/projects/shared', 'PATCH'), () => click('Add'))
    back()
    if (order === 'before') {
      await openSettings()
      expect(screen.getByLabelText('Add allowed domain')).toBeDisabled()
    }
    await first.answer(reply(first))
    if (order === 'after') await openSettings()

    expect(screen.getByText('one.example')).toBeInTheDocument()
    type('Add allowed domain', 'two.example')
    click('Add')
    await waitFor(() => expect(server.domains).toEqual(['one.example', 'two.example']))
  })

  it('still knows the first domain when the list cannot be reloaded', async () => {
    await open()
    await openSettings()
    type('Add allowed domain', 'one.example')
    const first = await holdWhile(save('/v1/projects/shared', 'PATCH'), () => click('Add'))
    back()
    calls = []
    const list = await holdWhile(save('/v1/projects', 'GET'), () => first.answer(reply(first)))
    await list.answer({ error: 'offline' }, 500)
    await openSettings()
    type('Add allowed domain', 'two.example')
    click('Add')
    await waitFor(() => expect(server.domains).toEqual(['one.example', 'two.example']))
  })

  it('renames the project in the list', async () => {
    await open()
    await openSettings()
    type('Name', 'Renamed project')
    const rename = await holdWhile(save('/v1/projects/shared', 'PATCH'), () => click('Save'))
    back()
    await rename.answer(reply(rename))
    expect(screen.getAllByText('Renamed project').length).toBeGreaterThan(0)
  })

  it('shows the saved instructions after reopening, over an older read', async () => {
    await open()
    await openSettings()
    type('Agent instructions', 'new instructions')
    const saveButton = screen.getByLabelText('Agent instructions').closest('section')!.querySelector('button')!
    const instructions = await holdWhile(save('/v1/projects/shared/repo-config', 'PATCH'), () => fireEvent.click(saveButton))
    back()
    await openSettings()
    expect(screen.getByLabelText('Agent instructions')).toHaveValue('saved instructions')
    await instructions.answer(reply(instructions))
    expect(screen.getByLabelText('Agent instructions')).toHaveValue('new instructions')
  })

  it.each([
    ['instructions', 'Agent instructions', '/v1/projects/shared/repo-config', () => server.instructions],
    ['name', 'Name', '/v1/projects/shared', () => server.name],
  ])('ends on the newest %s when an older save answers last', async (_field, label, path, saved) => {
    await open()
    await openSettings()
    /** Saves a value on the server, but keeps back its answer. */
    async function start(value: string) {
      type(label, value)
      const from = calls.length
      hold = save(path, 'PATCH')
      fireEvent.click(screen.getByLabelText(label).closest('section')!.querySelector('button')!)
      await settle()
      const request = calls.slice(from).find(hold)!
      hold = () => false
      const answer = reply(request)
      return () => request.answer(answer)
    }
    const answerFirst = await start('first')
    back()
    await openSettings()
    const answerSecond = await start('second')
    await answerSecond()
    expect(screen.getByLabelText(label)).toHaveValue('second')
    // Even if the list or settings cannot be read again, the older answer must not win.
    special = (call) => call.method === 'GET' ? unavailable : undefined
    await answerFirst()
    expect(screen.getByLabelText(label)).toHaveValue('second')
    special = () => undefined
    // The server has the last word.
    await refreshToken()
    await waitFor(() => expect(screen.getByLabelText(label)).toHaveValue(saved()))
  })

  it('keeps a new unsaved name when an older rename finishes', async () => {
    await open()
    await openSettings()
    type('Name', 'first save')
    const rename = await holdWhile(save('/v1/projects/shared', 'PATCH'), () => click('Save'))
    back()
    await openSettings()
    type('Name', 'second unsaved')
    await rename.answer(reply(rename))
    expect(screen.getAllByText('first save').length).toBeGreaterThan(0)
    expect(screen.getByLabelText('Name')).toHaveValue('second unsaved')
  })
})
