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
/** Overrides the server's answer for some calls. */
let special: (call: Call) => { body: unknown; status?: number } | undefined
const effects: string[] = []

const isAda = (token: string) => token.startsWith('ada')
const feedback = {
  id: 'c1', projectId: 'shared', pageUrl: 'https://site.test/', selector: 'body', x: 1, y: 1, body: 'Ada comment', visibility: 'shared',
  reviewStatus: 'accepted', implementationStatus: 'unassigned', claimedByAgentId: null, imageUrl: null, authorName: 'Ada',
  createdAt: '2026-10-30T12:00:00Z', updatedAt: '2026-10-30T12:00:00Z', externalWork: [],
}

function reply({ method, path, token }: Call): unknown {
  const ada = isAda(token)
  const project = {
    publicKey: 'shared', slug: 'shared', name: ada ? 'Ada project' : 'Bob view', allowedOrigins: [],
    createdAt: '2026-10-30T12:00:00Z', updatedAt: '2026-10-30T12:00:00Z',
  }
  if (path === '/v1/projects') return [{ ...project, role: ada ? 'owner' : 'admin', capabilities: ['feedback:read', 'feedback:manage', 'agent:operate', 'project:manage'] }]
  if (path.endsWith('/members')) return [{ userId: 'ada', email: 'ada@example.test', role: 'owner' }, { userId: 'bob', email: 'bob@example.test', role: 'admin' }]
  if (path.endsWith('/repo-config')) return { agentInstructions: ada ? 'Ada instructions' : 'Bob instructions', githubConnectionStatus: 'disconnected', repoUrl: null }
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
    const { body, status } = special(call) ?? { body: reply(call) }
    respond(body, status)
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
    special = (call) => call.path === '/v1/feedback-shares' ? { body: { error: 'Upgrade', code: 'upgrade_required' }, status: 402 } : undefined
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

  it('does not finish loading the Settings Ada opened', async () => {
    await open()
    const members = await holdWhile((call) => call.path.endsWith('/members'), () => click('Settings'))
    await expectNothingLate(members, reply(members))
  })

  it.each([
    ['a domain', 'Add allowed domain', 'one.example', 'Add', save('/v1/projects/shared', 'PATCH')],
    ['an invite', 'Invite by email', 'new@example.test', 'Invite', save('/v1/projects/shared/invites', 'POST')],
  ])('does not reload anything after Ada saved %s', async (_what, label, value, button, request) => {
    await open()
    await openSettings()
    type(label, value)
    const saving = await holdWhile(request, () => click(button))
    await expectNothingLate(saving, { publicKey: 'shared', name: 'Ada project', allowedOrigins: [] })
  })

  it.each(['linear', 'jira'])('does not reload %s after Ada disconnected it', async (provider) => {
    special = ({ path, method }) => path.endsWith(`/integrations/${provider}`) && method === 'GET'
      ? { body: { connected: true, workspace: 'Ada workspace', destinations: [], selectedDestinationId: null } } : undefined
    await open()
    click('Settings')
    await screen.findByText('Ada workspace')
    const disconnect = await holdWhile((call) => call.method === 'DELETE', () => click('Disconnect'))
    await expectNothingLate(disconnect, {})
  })

  it('starts Bob with a fresh dashboard', async () => {
    await open()
    await openSettings()
    type('Agent instructions', 'Ada draft')
    type('Invite by email', 'ada-invite@example.test')
    await change()
    expect(document.body.textContent).not.toMatch(/Ada/)
    expect(screen.queryByLabelText('Agent instructions')).not.toBeInTheDocument()
    await ready('Settings')
    await openSettings()
    await waitFor(() => expect(screen.getByLabelText('Agent instructions')).toHaveValue('Bob instructions'))
    expect(screen.getByLabelText('Invite by email')).toHaveValue('')
  })
})

it.each(['Linear', 'Jira'])('does not open the %s authorization once Settings is closed', async (provider) => {
  await open()
  await openSettings()
  calls = []
  const connect = await holdWhile((call) => call.path.includes(`/integrations/${provider.toLowerCase()}`), () => click(`Connect ${provider}`))
  click('Back to feedback')
  await connect.answer(reply(connect))
  expect(effects).toEqual([])
})

describe('extension sign-in', () => {
  const redirectUri = `https://${'a'.repeat(32)}.chromiumapp.org/crrt-auth`
  let state: string
  let links = 0
  const isHandoff = (call: Call) => call.method === 'POST' && call.path.includes('/extension/')
  const handoffs = () => calls.filter(isHandoff)
  const codeFor = (person: string) => `${redirectUri}?code=${person[0]!.repeat(43)}&state=${state}`
  const failed = { body: { error: 'Unavailable' }, status: 503 }

  beforeEach(() => {
    state = String.fromCharCode(97 + links++).repeat(43)
    window.history.replaceState({}, '', `/extension-auth?${new URLSearchParams({ state, code_challenge: 'p'.repeat(43), redirect_uri: redirectUri, intent: 'signin' })}`)
    vi.spyOn(window.location, 'replace').mockImplementation((url) => { effects.push(`replace ${url}`) })
    special = (call) => isHandoff(call) ? { body: { redirectUrl: codeFor(call.token) } } : undefined
  })

  it.each(Object.entries(changes))('delivers only the code for Bob when %s', async (_name, change) => {
    const ada = await holdWhile(isHandoff, () => { render(<App />) })
    hold = isHandoff
    await change()
    const bob = handoffs()[1]!
    await ada.answer({ redirectUrl: codeFor('ada') })
    expect(effects).toEqual([])
    await bob.answer({ redirectUrl: codeFor('bob') })
    expect(effects).toEqual([`replace ${codeFor('bob')}`])
    expect(handoffs().map((call) => call.token)).toEqual(['ada', 'bob'])
  })

  it.each(Object.entries(changes))('does not show Bob a failure from before %s', async (_name, change) => {
    special = (call) => isHandoff(call) ? failed : undefined
    render(<App />)
    await screen.findByText('Could not connect CRRT')
    hold = isHandoff
    await change()
    expect(screen.queryByText('Could not connect CRRT')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Connecting')).toBeInTheDocument()
  })

  it('asks for one code, and returns to Chrome once, when Ada gets new tokens', async () => {
    const pending = await holdWhile(isHandoff, () => { render(<App />) })
    await refreshToken()
    await pending.answer({ redirectUrl: codeFor('ada') })
    await emit('TOKEN_REFRESHED', session('ada', 'ada-again'))
    expect(handoffs()).toHaveLength(1)
    expect(effects).toEqual([`replace ${codeFor('ada')}`])
  })

  it('tries a failed sign-in again with a new token', async () => {
    const answers = special
    special = (call) => isHandoff(call) ? failed : undefined
    render(<App />)
    await screen.findByText('Could not connect CRRT')
    special = answers
    await refreshToken()
    expect(handoffs().map((call) => call.token)).toEqual(['ada', 'ada-refreshed'])
    expect(effects).toEqual([`replace ${codeFor('ada')}`])
  })
})
