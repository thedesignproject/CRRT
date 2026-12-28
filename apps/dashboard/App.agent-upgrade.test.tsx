import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The real dashboard, billing endpoint and checkout service. Only identity,
// data loading, the account store and Stripe are stand-ins.
const fixtures = vi.hoisted(() => ({
  session: null as null | { access_token: string },
  userId: 'user-1',
  signOut: vi.fn(),
  account: {} as Record<string, unknown>,
  openPrice: '',
  expire: vi.fn(),
  create: vi.fn(),
}))
const project = (publicKey: string) => ({ publicKey, slug: publicKey, name: publicKey, role: 'owner', allowedOrigins: [], createdAt: '', updatedAt: '' })
const comments = vi.hoisted(() => ['comment-1', 'comment-2'].map((id) => ({
  id, projectId: 'project-1', pageUrl: 'https://example.com/a', selector: 'body', x: 10, y: 20, body: id, reviewStatus: 'accepted',
  implementationStatus: 'unassigned', claimedByAgentId: null, imageUrl: null, authorName: 'Ada', targetType: 'element_point',
  anchor: null, visibility: 'shared', createdAt: '2026-01-01', updatedAt: '2026-01-01',
})))
const projects = [project('project-1'), project('project-2')]
const refresh = vi.fn()

vi.mock('../posthog', () => ({ default: { capture: vi.fn(), logger: { info: vi.fn() } } }))
vi.mock('./lib/supabase', () => ({ supabase: {} }))
vi.mock('./components/NotificationBell', () => ({ NotificationBell: () => null }))
vi.mock('./components/LoginPage', () => ({ LoginPage: () => <div>sign in first</div> }))
vi.mock('./hooks/useAuth', () => ({
  useAuth: () => ({ session: fixtures.session, user: fixtures.session && { id: fixtures.userId, email: 'ada@example.com' }, loading: false, signOut: fixtures.signOut }),
}))
vi.mock('./hooks/useProjects', () => ({ useProjects: () => ({ projects, loading: false, error: null, refresh }) }))
vi.mock('./hooks/useComments', () => ({
  useComments: (_base: string, _token: string, projectId: string) => ({ comments, commentsProjectId: projectId, loading: false, error: null, refresh, refreshInBackground: refresh }),
}))
vi.mock('../../api/_lib/auth.js', () => ({ requireUser: async () => ({ userId: 'user-1', email: 'ada@example.com' }) }))
vi.mock('../../api/_lib/billing/entitlements.js', () => ({ ownerEntitlements: async () => ({ canWrite: false }) }))
vi.mock('../../api/_lib/billing/store.js', async (original) => ({
  ...await original<object>(),
  getAccount: async () => fixtures.account,
  withAccount: async (_id: string, run: (account: object, save: (values: object) => Promise<void>) => unknown) =>
    run(fixtures.account, async (values) => { Object.assign(fixtures.account, values) }),
}))
vi.mock('../../api/_lib/billing/config.js', async (original) => ({
  ...await original<object>(),
  stripeClient: () => ({
    prices: { retrieve: async (id: string) => ({ id, active: true, currency: 'usd', unit_amount: 1800, recurring: { interval: 'month', interval_count: 1 } }) },
    subscriptions: { list: async () => ({ data: [] }) },
    checkout: { sessions: {
      retrieve: async () => ({ id: 'open', status: 'open', url: 'https://checkout.stripe.com/c/open', line_items: { data: [{ price: { id: fixtures.openPrice }, quantity: 1 }] } }),
      expire: fixtures.expire,
      create: fixtures.create,
    } },
  }),
}))
import billing from '../../api/v1/billing/index.js'
import { App } from './App'
import { route } from './lib/routes'

const billingPosts: unknown[] = []
/** Set to hold a checkout reply until the test releases it. */
let hold: Promise<Response> | null = null
let assign: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState({}, '', '/')
  Object.assign(fixtures, { session: { access_token: 'session-token' }, userId: 'user-1', openPrice: 'price_studio' })
  fixtures.account = { customer_id: 'cus', trial_used: true, checkout_attempt: 'attempt', checkout_session_id: 'open' }
  fixtures.signOut.mockReset()
  fixtures.expire.mockReset().mockResolvedValue({ status: 'expired' })
  fixtures.create.mockReset().mockResolvedValue({ id: 'new', status: 'open', url: 'https://checkout.stripe.com/c/new' })
  for (const [key, value] of Object.entries({
    CRRT_DEPLOYMENT_MODE: 'cloud', STRIPE_ENABLED: 'true', STRIPE_MODE: 'test', STRIPE_SECRET_KEY: 'sk_test_local', STRIPE_WEBHOOK_SECRET: 'local',
    STRIPE_RETURN_URL: 'http://localhost/dashboard/billing', STRIPE_PRO_PRICE_ID: 'price_pro', STRIPE_STUDIO_PRICE_ID: 'price_studio',
    STRIPE_PRO_YEARLY_PRICE_ID: 'price_pro_year', STRIPE_STUDIO_YEARLY_PRICE_ID: 'price_studio_year',
  })) vi.stubEnv(key, value)
  billingPosts.length = 0
  hold = null
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
    const url = new URL(input, 'http://localhost')
    if (url.pathname.endsWith('/v1/billing')) {
      const body = init.body && JSON.parse(init.body)
      if (body) billingPosts.push(body)
      if (body && hold) return hold
      let status = 200, reply: unknown
      const res = { setHeader() {}, status(code: number) { status = code; return res }, json(value: unknown) { reply = value; return res } }
      await billing({ method: init.method ?? 'GET', headers: { authorization: init.headers?.Authorization }, query: Object.fromEntries(url.searchParams), body } as never, res as never)
      return Response.json(reply, { status })
    }
    if (/feedback-shares|storybook/.test(url.pathname)) return Response.json({ error: 'Upgrade the project plan to use Agent', code: 'upgrade_required' }, { status: 402 })
    if (url.pathname.endsWith('/members')) return Response.json([{ projectKey: 'project-1', userId: fixtures.userId, email: 'ada@example.com', role: 'owner', createdAt: '' }])
    if (url.pathname.endsWith('/invites')) return Response.json([])
    return Response.json({ error: 'Not found' }, { status: 404 })
  }))
  assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
})
afterEach(() => { assign.mockRestore(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

const click = async (name: string | RegExp, role = 'button') => fireEvent.click(await screen.findByRole(role, { name }))
const selected = () => screen.getAllByRole<HTMLInputElement>('checkbox', { name: /^Select feedback: / }).filter((box) => box.checked).map((box) => box.getAttribute('aria-label'))

async function copyOneAsPrompt() {
  await click(/^All/, 'tab')
  await click('Select')
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select feedback: comment-1' }))
  await click('Copy as prompt')
}

it.each([['yearly Pro', 'price_pro_year'], ['Studio', 'price_studio']])('leaves an open %s checkout and the selection alone when Copy as prompt needs a plan', async (_label, price) => {
  fixtures.openPrice = price
  render(<App />)
  await copyOneAsPrompt()

  expect(await screen.findByRole('alert')).toHaveTextContent('Agent needs a paid plan. Your selection is still here.')
  const choose = screen.getByRole('link', { name: 'Choose a plan (opens in a new tab)' })
  expect(choose).toHaveAttribute('href', route('/billing'))
  expect(choose).toHaveAttribute('target', '_blank')
  expect(choose).toHaveAttribute('rel', 'noopener noreferrer')
  expect(selected()).toEqual(['Select feedback: comment-1'])
  expect(screen.getByRole('button', { name: 'Copy as prompt' })).toBeEnabled()
  expect(billingPosts).toEqual([])
  expect(fixtures.expire).not.toHaveBeenCalled()
  expect(fixtures.create).not.toHaveBeenCalled()
  expect(assign).not.toHaveBeenCalled()
})

it('offers no plan link when billing is turned off', async () => {
  vi.stubEnv('STRIPE_ENABLED', 'false')
  fixtures.userId = 'billing-off'
  render(<App />)
  await copyOneAsPrompt()
  expect(await screen.findByRole('alert')).toHaveTextContent('Agent needs a paid plan, but billing isn’t available right now. Your selection is still here.')
  expect(screen.queryByRole('link', { name: /Choose a plan/ })).toBeNull()
  expect(selected()).toEqual(['Select feedback: comment-1'])
})

async function startAgentUpgrade() {
  await click(/^Next steps/)
  await click('Upgrade plan')
}
async function startStorybookUpgrade() {
  await click('Settings')
  await click(/Connect Storybook/)
  await click('Upgrade to Pro')
}
const flows = [['Agent', startAgentUpgrade], ['Storybook', startStorybookUpgrade]] as const

it.each(flows)('still opens monthly Pro from the explicit %s upgrade', async (_flow, start) => {
  render(<App />)
  await start()
  await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('https://checkout.stripe.com/c/new'))
  expect(billingPosts).toEqual([{ action: 'checkout', plan: 'pro' }])
  expect(fixtures.create.mock.lastCall![0].line_items).toEqual([{ price: 'price_pro', quantity: 1 }])
})

it.each([
  ['a refused destination', () => Response.json({ url: 'javascript:' }), 'Billing returned an invalid destination'],
  ['a failure', () => Response.json({ error: 'Checkout unavailable' }, { status: 503 }), 'Checkout unavailable'],
])('shows %s on the page where Agent upgrade was pressed, and clears it on leaving', async (_label, reply, message) => {
  hold = Promise.resolve(reply())
  render(<App />)
  await startAgentUpgrade()
  expect(await screen.findByText(message)).toHaveAttribute('role', 'alert')
  expect(assign).not.toHaveBeenCalled()
  await click(/^project-1/)
  expect(screen.queryByText(message)).toBeNull()
})

it('reports an Agent upgrade failure without a message', async () => {
  hold = Promise.reject('offline')
  hold.catch(() => {})
  render(<App />)
  await startAgentUpgrade()
  expect(await screen.findByText('Could not open plan upgrade.')).toHaveAttribute('role', 'alert')
})

const departures = {
  'sign-out is requested': async () => { await click('Account menu'); await click('Sign out') },
  'sign-out': async (view: ReturnType<typeof render>) => { fixtures.session = null; view.rerender(<App />); await screen.findByText('sign in first') },
  'an account change': async (view: ReturnType<typeof render>) => { fixtures.session = { access_token: 'other' }; fixtures.userId = 'user-2'; view.rerender(<App />); await act(async () => {}) },
  'a project change': async () => { await click(/project-2/) },
  'leaving the page': async () => { await click('Inbox') },
  unmount: async (view: ReturnType<typeof render>) => { view.unmount() },
}
it.each(flows.flatMap(([flow, start]) => Object.entries(departures).flatMap(([departure, leave]) =>
  (['success', 'error'] as const).map((reply) => ({ flow, departure, reply, start, leave })))),
)('ignores a late $flow checkout $reply after $departure', async ({ start, leave, reply }) => {
  let settle!: (response: Response) => void
  hold = new Promise((resolve) => { settle = resolve })
  const view = render(<App />)
  await start()
  await waitFor(() => expect(billingPosts).toHaveLength(1))
  await leave(view)
  await act(async () => { settle(reply === 'success' ? Response.json({ url: 'https://checkout.stripe.com/c/late' }) : Response.json({ error: 'Late failure' }, { status: 503 })) })
  expect(assign).not.toHaveBeenCalled()
  expect(screen.queryByText('Late failure')).toBeNull()
})

it('stays on other pages while signing out', async () => {
  render(<App />)
  await click('Inbox')
  await click('Account menu')
  await click('Sign out')
  expect(fixtures.signOut).toHaveBeenCalledOnce()
  expect(screen.getByRole('heading', { name: /^Inbox/ })).toBeInTheDocument()
})
