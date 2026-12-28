import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The real dashboard, billing endpoint and checkout service. Only identity,
// data loading, the account store and Stripe are stand-ins.
const fixtures = vi.hoisted(() => ({
  session: null as null | { access_token: string },
  userId: 'user-1',
  superadmin: false,
  signOut: vi.fn(),
  activity: {} as { projectKey: string; latestCommentId?: string },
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
vi.mock('./components/NotificationBell', () => ({ NotificationBell: (props: { onOpenCommentActivity: (payload: object) => void }) =>
  <button onClick={() => props.onOpenCommentActivity(fixtures.activity)}>Open activity</button> }))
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
/** The same for a feedback export and a feedback update. */
let holdWork: Promise<Response> | null = null
let assign: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState({}, '', '/')
  Object.assign(fixtures, { session: { access_token: 'session-token' }, userId: 'user-1', superadmin: false, openPrice: 'price_studio' })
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
  holdWork = null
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
    if (url.pathname.endsWith('/admin/me')) return fixtures.superadmin ? Response.json({ isSuperAdmin: true }) : Response.json({ error: 'Unavailable' }, { status: 503 })
    if (url.pathname.endsWith('/members')) return Response.json([{ projectKey: 'project-1', userId: fixtures.userId, email: 'ada@example.com', role: 'owner', createdAt: '' }])
    if (url.pathname.endsWith('/invites')) return Response.json([])
    if (url.pathname.endsWith('/repo-config')) return Response.json({ agentInstructions: 'saved instructions' })
    if (holdWork && (url.pathname.endsWith('/export') || init.method === 'PATCH')) return holdWork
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

/** Presses Sign out and returns a way to finish the request; Supabase reports a failure without throwing. */
async function pressSignOut(view: ReturnType<typeof render>) {
  let finish!: () => void
  fixtures.signOut.mockReturnValue(new Promise<void>((resolve) => { finish = resolve }))
  await click('Account menu')
  await click('Sign out')
  expect(fixtures.signOut).toHaveBeenCalledOnce()
  return async (result: 'successful' | 'failed') => {
    if (result === 'successful') fixtures.session = null
    await act(async () => { finish() })
    view.rerender(<App />)
    if (result === 'successful') await screen.findByText('sign in first')
  }
}
const lateReply = () => Response.json({ url: 'https://checkout.stripe.com/c/late' })

it.each(flows.flatMap(([flow, start]) => (['successful', 'failed'] as const).flatMap((result) =>
  (['before', 'after'] as const).map((moment) => ({ flow, start, result, moment })))),
)('never opens a late $flow checkout that arrives $moment a $result sign-out', async ({ start, result, moment }) => {
  let settle!: (response: Response) => void
  hold = new Promise((resolve) => { settle = resolve })
  const view = render(<App />)
  await start()
  await waitFor(() => expect(billingPosts).toHaveLength(1))
  const finish = await pressSignOut(view)
  if (moment === 'before') await act(async () => { settle(lateReply()) })
  await finish(result)
  if (moment === 'after') await act(async () => { settle(lateReply()) })
  expect(assign).not.toHaveBeenCalled()
})

it.each(flows)('starts a new %s checkout after a failed sign-out, even while the old one is pending', async (flow, start) => {
  let settle!: (response: Response) => void
  hold = new Promise((resolve) => { settle = resolve })
  const view = render(<App />)
  await start()
  await waitFor(() => expect(billingPosts).toHaveLength(1))
  await (await pressSignOut(view))('failed')
  hold = null
  await click(flow === 'Agent' ? 'Upgrade plan' : 'Upgrade to Pro')
  await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('https://checkout.stripe.com/c/new'))
  await act(async () => { settle(lateReply()) })
  expect(assign).toHaveBeenCalledOnce()
})

it.each(['Next steps', 'Agent runs', 'Settings', 'Inbox'])('stays on %s when sign-out fails', async (page) => {
  const view = render(<App />)
  await click(new RegExp(`^${page}`))
  const finish = await pressSignOut(view)
  expect(screen.getByRole('heading', { name: new RegExp(`^${page}`) })).toBeInTheDocument()
  await finish('failed')
  expect(screen.getByRole('heading', { name: new RegExp(`^${page}`) })).toBeInTheDocument()
})

it('keeps unsaved Settings and a running export through a failed sign-out', async () => {
  let settle!: (response: Response) => void
  holdWork = new Promise((resolve) => { settle = resolve })
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:export')
  const downloads: string[] = []
  const anchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download) })
  try {
    const view = render(<App />)
    await click('Settings')
    const instructions = await screen.findByDisplayValue('saved instructions')
    fireEvent.change(instructions, { target: { value: 'draft instructions' } })
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'draft name' } })
    await click('Export project feedback')
    const finish = await pressSignOut(view)
    await act(async () => { settle(Response.json([])) })
    await waitFor(() => expect(downloads).toEqual(['crrt-feedback.json']))
    await finish('failed')
    expect(screen.getByLabelText('Name')).toHaveValue('draft name')
    expect(instructions).toBeInTheDocument()
    expect(instructions).toHaveValue('draft instructions')
  } finally {
    createObjectURL.mockRestore()
    anchor.mockRestore()
  }
})

it.each([
  ['the feedback page', async () => {}],
  ['feedback shown after Super admin access is lost', async (view: ReturnType<typeof render>) => {
    await click('Account menu')
    await click(/^Super admin/)
    fixtures.superadmin = false
    fixtures.session = { access_token: 'refreshed-token' }
    view.rerender(<App />)
  }],
])('lets a running bulk action on %s finish through a failed sign-out', async (_page, open) => {
  fixtures.superadmin = true
  let settle!: (response: Response) => void
  holdWork = new Promise((resolve) => { settle = resolve })
  const view = render(<App />)
  await open(view)
  await click(/^All/, 'tab')
  await click('Select')
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select feedback: comment-1' }))
  await click('Mark done')
  expect(screen.getByRole('button', { name: 'Working…' })).toBeDisabled()
  await (await pressSignOut(view))('failed')
  await act(async () => { settle(Response.json({ ...comments[0], implementationStatus: 'done' })) })
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Working…' })).toBeNull())
  expect(screen.getByText('1 marked done.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Undo mark done' })).toBeEnabled()
})

const planMessage = 'Agent needs a paid plan'
it.each([
  ['the bell', async () => { fixtures.activity = { projectKey: 'project-2' }; await click('Open activity') }],
  ['a comment link in the bell', async () => { fixtures.activity = { projectKey: 'project-2', latestCommentId: 'comment-2' }; await click('Open activity') }],
  ['the sidebar', async () => { await click(/^project-2/) }],
])('removes the plan message after opening another project from %s', async (_route, open) => {
  render(<App />)
  await copyOneAsPrompt()
  expect(await screen.findByText(planMessage, { exact: false })).toBeInTheDocument()
  await open()
  expect(screen.queryByText(planMessage, { exact: false })).toBeNull()
  expect(screen.queryByRole('link', { name: /Choose a plan/ })).toBeNull()
})

it('keeps the plan message for the same project', async () => {
  const view = render(<App />)
  await copyOneAsPrompt()
  await screen.findByText(planMessage, { exact: false })
  fixtures.session = { access_token: 'refreshed-token' }
  view.rerender(<App />)
  await act(async () => {})
  fixtures.activity = { projectKey: 'project-1', latestCommentId: 'comment-2' }
  await click('Open activity')
  expect(screen.getByRole('link', { name: 'Choose a plan (opens in a new tab)' })).toBeInTheDocument()
  await click(/^All/, 'tab')
  expect(selected()).toEqual(['Select feedback: comment-1'])
})
