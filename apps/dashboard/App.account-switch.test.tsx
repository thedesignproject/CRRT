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
    if (!hold(call)) respond(reply(call))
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
})
