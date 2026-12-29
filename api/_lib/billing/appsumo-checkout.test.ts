// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('../supabase.js', () => ({ getServiceSupabase: vi.fn() }))
vi.mock('./config.js', () => ({ billingConfig: vi.fn(), stripeClient: vi.fn() }))
import type Stripe from 'stripe'
import { getServiceSupabase } from '../supabase.js'
import { redeemAppsumoCode } from './appsumo.js'
import { billingConfig, stripeClient } from './config.js'
import { billingSummary, checkout as startCheckout, trialAvailable } from './service.js'
import type { BillingCycle, CloudPlan } from './plans.js'
import { BillingBusyError } from './store.js'

// Real redemption, checkout, summary and lease code over an in-memory account
// table and a Stripe stub that keeps idempotency keys, expiry and payment.
const user = { userId: 'buyer', email: 'buyer@example.com' }
type Row = Record<string, unknown> & { user_id: string }
type Session = { id: string; status: string; url: string; subscription?: string; line_items: { has_more: boolean; data: Array<{ price: { id: string }; quantity: number }> } | null }
let rows: Map<string, Row>
let codes: Map<string, string | null>
let sessions: Session[]
let replies: Map<string, Session>
let subscriptions: Array<Record<string, unknown>>
let failRelease = false
let delivered: string[]
let failures: number
const rpc = vi.fn()
const seconds = () => Math.floor(Date.now() / 1000)
const row = () => rows.get(user.userId)!
const open = () => sessions.filter(session => session.status === 'open')

const amounts: Record<string, [number, string]> = { price_pro: [1800, 'month'], price_studio: [5400, 'month'], price_pro_year: [19200, 'year'], price_studio_year: [49200, 'year'] }
const api = {
  create: vi.fn(), retrieve: vi.fn(), expire: vi.fn(),
  list: vi.fn(async () => ({ data: sessions.slice(-1) })),
}
const cancel = vi.fn(), refund = vi.fn()

function pay(id: string) {
  const session = sessions.find(item => item.id === id)!
  if (session.status !== 'open') throw new Error('This Checkout Session is no longer active')
  session.status = 'complete'; session.subscription = 'sub_paid'
  subscriptions.unshift({ id: 'sub_paid', status: 'active', trial_start: null, cancel_at_period_end: false, items: { data: [{ price: session.line_items!.data[0].price, current_period_start: seconds(), current_period_end: seconds() + 2_592_000 }] } })
}
function table() {
  let write: Record<string, unknown> | null = null
  const filters: Array<(item: Row) => boolean> = []
  const run = async () => {
    if (failRelease && write && write.lock_token === null) return { data: null, error: { message: 'offline' } }
    const found = [...rows.values()].find(item => filters.every(filter => filter(item)))
    if (found && write) Object.assign(found, write)
    return { data: found ? { ...found } : null, error: null }
  }
  const query = {
    select: () => query,
    eq: (key: string, value: unknown) => { filters.push(item => item[key] === value); return query },
    or: () => { filters.push(item => !item.lock_expires_at || Date.parse(item.lock_expires_at as string) < Date.now()); return query },
    update: (values: Record<string, unknown>) => { write = values; return query },
    upsert: async ({ user_id }: { user_id: string }) => {
      if (!rows.has(user_id)) rows.set(user_id, emptyRow(user_id))
      return { error: null }
    },
    maybeSingle: run,
    then: (done: (value: unknown) => unknown, fail: (reason: unknown) => unknown) => run().then(done, fail),
  }
  return query
}
function emptyRow(user_id: string): Row {
  return {
    user_id, customer_id: null, subscription_id: null, subscription_status: null, price_id: null, plan: null, included_pro: null, trial_used: false,
    period_start: null, period_end: null, grace_until: null, cancel_at_period_end: false, checkout_attempt: 'attempt', checkout_session_id: null,
    checkout_payload: null, lock_token: null, lock_expires_at: null,
  }
}
async function createSession(payload: Stripe.Checkout.SessionCreateParams, options: { idempotencyKey: string }) {
  const reply = replies.get(options.idempotencyKey)
  if (reply) return { ...reply }
  if (payload.expires_at! < seconds() + 1800) throw new Error('expires_at must be at least 30 minutes away')
  const id = `cs_${sessions.length + 1}`
  const session: Session = { id, status: 'open', url: `https://checkout.stripe.com/${id}`, line_items: { has_more: false, data: [{ price: { id: payload.line_items![0].price! }, quantity: 1 }] } }
  sessions.push(session); replies.set(options.idempotencyKey, { ...session })
  return { ...session }
}
// Holds the next call of a stub until released, then lets it continue.
function pause(stub: ReturnType<typeof vi.fn>, next: (...args: never[]) => unknown) {
  let release!: () => void, reached!: () => void
  const gate = new Promise<void>(done => { release = done })
  const started = new Promise<void>(done => { reached = done })
  stub.mockImplementationOnce(async (...args: never[]) => { reached(); await gate; return next(...args) })
  return { release, started }
}
async function redeemInDatabase(_name: string, { p_user, p_code }: { p_user: string; p_code: string }) {
  if (p_code === 'LIMITED') return { data: 'rate_limited', error: null }
  if (codes.get(p_code) !== null) failures++
  if (!codes.has(p_code)) return { data: 'invalid_code', error: null }
  if (codes.get(p_code)) return { data: 'already_redeemed', error: null }
  codes.set(p_code, p_user)
  rows.set(p_user, Object.assign(rows.get(p_user) ?? emptyRow(p_user), { included_pro: 'appsumo' }))
  return { data: 'redeemed', error: null }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubEnv('CRRT_DEPLOYMENT_MODE', 'cloud')
  vi.stubEnv('STRIPE_PRO_PRICE_ID', 'price_pro'); vi.stubEnv('STRIPE_STUDIO_PRICE_ID', 'price_studio')
  vi.stubEnv('STRIPE_PRO_YEARLY_PRICE_ID', 'price_pro_year'); vi.stubEnv('STRIPE_STUDIO_YEARLY_PRICE_ID', 'price_studio_year')
  rows = new Map(); codes = new Map([['VALID', null], ['USED', 'someone-else']]); sessions = []; replies = new Map(); subscriptions = []; failRelease = false; delivered = []; failures = 0
  for (const stub of [rpc, api.create, api.retrieve, api.expire, cancel, refund]) stub.mockReset()
  rpc.mockImplementation(redeemInDatabase)
  api.create.mockImplementation(createSession)
  api.retrieve.mockImplementation(async (id: string) => ({ ...sessions.find(session => session.id === id)! }))
  api.expire.mockImplementation(async (id: string) => {
    const session = sessions.find(item => item.id === id)!
    if (session.status !== 'open') throw new Error('Only open sessions can be expired')
    session.status = 'expired'
    return { ...session }
  })
  vi.mocked(getServiceSupabase).mockReturnValue({ rpc, from: table } as never)
  vi.mocked(billingConfig).mockReturnValue({ secret: 'sk_test', price: 'price_pro', webhookSecret: 'whsec', returnUrl: 'https://preview.example/dashboard/' })
  vi.mocked(stripeClient).mockReturnValue({
    prices: { retrieve: async (id: string) => ({ active: true, currency: 'usd', unit_amount: amounts[id][0], recurring: { interval: amounts[id][1], interval_count: 1 } }) },
    customers: { create: async () => ({ id: 'cus' }) },
    subscriptions: { list: async () => ({ data: subscriptions, has_more: false }), cancel },
    refunds: { create: refund },
    checkout: { sessions: api },
    billingPortal: { sessions: { create: async () => ({ url: 'https://billing.stripe.com/p/test' }) } },
  } as never)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

// Every URL a person was given, so a redemption can be checked against all of them.
async function checkout(plan: CloudPlan, cycle: BillingCycle = 'monthly') {
  const result = await startCheckout(user, plan, cycle)
  delivered.push(result.url)
  return result
}
const payable = () => open().filter(session => delivered.includes(session.url) && !session.line_items?.data[0].price.id.includes('studio'))
async function redeem() {
  await expect(redeemAppsumoCode(user.userId, 'VALID')).resolves.toEqual({ redeemed: true })
  expect(payable()).toEqual([])
  expect(row().included_pro).toBe('appsumo')
}
const notClosed = { status: 503, message: 'Your open Checkout could not be closed, so your code was not used. Please try again.' }
async function refusedUnused() {
  await expect(redeemAppsumoCode(user.userId, 'VALID')).rejects.toMatchObject(notClosed)
  expect(rpc).not.toHaveBeenCalled(); expect(codes.get('VALID')).toBeNull(); expect(failures).toBe(0)
  expect(row()).toMatchObject({ included_pro: null, checkout_session_id: 'cs_1', lock_token: null })
}

it.each(['monthly', 'yearly'] as const)('closes an open %s Pro Checkout before claiming the code', async cycle => {
  await checkout('pro', cycle)
  rpc.mockImplementationOnce(async (...args: Parameters<typeof redeemInDatabase>) => { expect(open()).toHaveLength(0); return redeemInDatabase(...args) })
  await redeem()
  expect(() => pay('cs_1')).toThrow('no longer active')
  expect(row()).toMatchObject({ checkout_session_id: null, checkout_payload: null, lock_token: null })
  expect(await checkout('studio', cycle)).toEqual({ url: 'https://checkout.stripe.com/cs_2' })
})
it.each(['monthly', 'yearly'] as const)('keeps an open %s Studio Checkout usable, even while Stripe is down', async cycle => {
  const { url } = await checkout('studio', cycle)
  for (const stub of [api.retrieve, api.expire]) stub.mockRejectedValueOnce(new Error('offline'))
  await redeem()
  api.retrieve.mockReset().mockImplementation(async () => ({ ...sessions[0] }))
  expect(await checkout('studio', cycle)).toEqual({ url })
  expect(() => pay('cs_1')).not.toThrow()
})

it.each(['nope', 'USED', 'LIMITED'])('closes the open Pro Checkout for a refused code too, with today\'s answer: %s', async code => {
  await checkout('pro')
  const answer = await redeemAppsumoCode(user.userId, code).catch(error => error)
  expect(answer).toMatchObject({
    nope: { status: 400, message: 'That AppSumo code is not valid. Check it and try again.' },
    USED: { status: 409, message: 'That AppSumo code has already been redeemed.' },
    LIMITED: { status: 429, message: 'Too many attempts. Try again in an hour.' },
  }[code]!)
  expect(failures).toBe(code === 'LIMITED' ? 0 : 1); expect(open()).toHaveLength(0)
  // The person can simply start a new one.
  expect(await checkout('pro')).toEqual({ url: 'https://checkout.stripe.com/cs_2' })
})
it('leaves Studio alone when the code is refused', async () => {
  await checkout('studio')
  await expect(redeemAppsumoCode(user.userId, 'nope')).rejects.toMatchObject({ code: 'invalid_code' })
  expect(() => pay('cs_1')).not.toThrow()
})

it.each(['retrieve', 'expire'] as const)('leaves the code unused when Stripe fails to %s, and a retry works', async call => {
  await checkout('pro')
  api[call].mockRejectedValueOnce(new Error('Request aborted due to timeout'))
  await refusedUnused()
  expect(api[call].mock.calls[0].slice(-1)[0]).toEqual({ timeout: 5_000, maxNetworkRetries: 0 })
  await redeem()
})
it('leaves the code unused when neither the expiry nor the second read answers', async () => {
  await checkout('pro')
  api.expire.mockRejectedValueOnce(new Error('offline'))
  api.retrieve.mockImplementationOnce(async () => ({ ...sessions[0] })).mockRejectedValueOnce(new Error('offline'))
  await refusedUnused(); await redeem()
})
it('leaves the code unused when Stripe does not confirm the expiry', async () => {
  await checkout('pro')
  api.expire.mockResolvedValueOnce({ status: 'open' })
  await refusedUnused(); await redeem()
})
it('goes on when only the answer to the expiry was lost', async () => {
  await checkout('pro')
  api.expire.mockImplementationOnce(async () => { sessions[0].status = 'expired'; throw new Error('connection lost') })
  await redeem()
  expect(row().checkout_session_id).toBeNull()
})

it('leaves a payment that went through first alone and shows it next to included Pro', async () => {
  await checkout('pro'); pay('cs_1')
  await redeem()
  expect(await billingSummary(user.userId)).toMatchObject({ status: 'active', canManage: true, cancelAtPeriodEnd: false })
  expect(row()).toMatchObject({ included_pro: 'appsumo', plan: 'pro', subscription_id: 'sub_paid', checkout_session_id: 'cs_1' })
  for (const stub of [api.expire, cancel, refund]) expect(stub).not.toHaveBeenCalled()
})
it('claims the code and keeps the subscription when payment lands during the closing', async () => {
  await checkout('pro')
  api.expire.mockImplementationOnce(async () => { pay('cs_1'); throw new Error('Only open sessions can be expired') })
  await redeem()
  expect(await billingSummary(user.userId)).toMatchObject({ status: 'active' })
  expect(row()).toMatchObject({ subscription_id: 'sub_paid', checkout_session_id: 'cs_1' })
  expect(api.expire).toHaveBeenCalledOnce(); expect(cancel).not.toHaveBeenCalled(); expect(refund).not.toHaveBeenCalled()
})

it('asks to try again without using the code while a checkout is being created', async () => {
  const worker = pause(api.create, createSession)
  const first = checkout('pro')
  await worker.started
  await expect(redeemAppsumoCode(user.userId, 'VALID')).rejects.toBeInstanceOf(BillingBusyError)
  expect(rpc).not.toHaveBeenCalled(); expect(codes.get('VALID')).toBeNull()
  worker.release(); await first
  await redeem()
})
it('keeps a checkout out while a redemption is running, and refuses Pro after it', async () => {
  const claim = pause(rpc, redeemInDatabase)
  const redemption = redeem()
  await claim.started
  await expect(checkout('pro')).rejects.toBeInstanceOf(BillingBusyError)
  claim.release(); await redemption
  await expect(checkout('pro')).rejects.toThrow('already included')
  expect(sessions).toHaveLength(0)
})
it('never gives out the URL of a checkout that was paused during the redemption', async () => {
  const worker = pause(api.create, createSession)
  const late = checkout('pro').catch((error: Error) => error)
  await worker.started
  vi.setSystemTime(Date.now() + 121_000) // its lease has run out
  await redeem()
  expect(api.retrieve).not.toHaveBeenCalled(); expect(api.expire).not.toHaveBeenCalled()
  worker.release()
  expect(await late).toMatchObject({ message: 'Billing update failed' })
  // Nor does a later request: Pro is refused, and Studio recovers it without returning it.
  await expect(checkout('pro')).rejects.toThrow('already included')
  await expect(checkout('studio')).rejects.toThrow('Checkout recovered')
  await checkout('studio')
  expect(delivered).toEqual(['https://checkout.stripe.com/cs_2'])
  expect(open()).toMatchObject([{ id: 'cs_2', line_items: { data: [{ price: { id: 'price_studio' } }] } }])
})

it('asks Stripe near the fixed expiry, in case our clock runs ahead', async () => {
  await checkout('pro')
  const { expires_at } = row().checkout_payload as { expires_at: number }
  vi.setSystemTime((expires_at + 1) * 1000) // Stripe is three seconds behind, so the page still works
  await redeem()
  expect(() => pay('cs_1')).toThrow('no longer active')
})
it('does not need Stripe once the fixed expiry is five minutes past', async () => {
  await checkout('pro')
  sessions[0].status = 'expired'; vi.setSystemTime(Date.now() + 40 * 60_000 - 1000)
  api.retrieve.mockRejectedValue(new Error('offline'))
  await refusedUnused()
  vi.setSystemTime(Date.now() + 1000)
  await redeem()
})
const missing = () => Object.assign(new Error('No such checkout session'), { code: 'resource_missing' })
it('leaves the code unused when Stripe does not know a session that may still be open', async () => {
  await checkout('pro')
  api.retrieve.mockRejectedValue(missing())
  await refusedUnused()
  sessions[0].status = 'expired'; vi.setSystemTime(Date.now() + 40 * 60_000)
  await redeem()
})
it('goes on when Stripe does not know an old session without a stored request', async () => {
  await checkout('pro'); sessions = []; row().checkout_payload = null
  api.retrieve.mockRejectedValueOnce(missing())
  await redeem()
  expect(api.expire).not.toHaveBeenCalled()
})
it.each([['pro', 0], ['studio', 1]] as const)('asks Stripe about a saved %s session that has no stored request', async (plan, left) => {
  await checkout(plan); row().checkout_payload = null
  api.retrieve.mockRejectedValueOnce(new Error('offline'))
  await refusedUnused(); await redeem()
  expect(open()).toHaveLength(left)
})
it('leaves an old expired session without a stored request alone', async () => {
  await checkout('pro'); sessions[0].status = 'expired'; row().checkout_payload = null
  await redeem()
  expect(api.expire).not.toHaveBeenCalled()
})
it('closes a session whose plan neither side lists', async () => {
  await checkout('pro'); sessions[0].line_items = null
  row().checkout_payload = { expires_at: seconds() + 2000 }
  await redeem()
  expect(open()).toHaveLength(0)
})

it('reports success when only releasing the lease fails after the claim', async () => {
  failRelease = true
  await redeem()
})
it.each([
  ['invalid_code', 400, 'That AppSumo code is not valid. Check it and try again.'],
  ['already_redeemed', 409, 'That AppSumo code has already been redeemed.'],
  ['already_has_plan', 409, 'Your account already has an AppSumo lifetime plan.'],
  ['rate_limited', 429, 'Too many attempts. Try again in an hour.'],
])('keeps the %s answer when releasing the lease fails too', async (code, status, message) => {
  failRelease = true; rpc.mockResolvedValueOnce({ data: code, error: null })
  await expect(redeemAppsumoCode(user.userId, 'VALID')).rejects.toMatchObject({ code, status, message })
})
it('still says the code was not used when closing and releasing the lease both fail', async () => {
  await checkout('pro')
  failRelease = true; api.retrieve.mockRejectedValueOnce(new Error('offline'))
  await expect(redeemAppsumoCode(user.userId, 'VALID')).rejects.toMatchObject(notClosed)
  expect(rpc).not.toHaveBeenCalled()
})
it('does not invent an answer when the claim and releasing the lease both fail', async () => {
  failRelease = true; rpc.mockResolvedValueOnce({ data: null, error: { message: 'offline' } })
  await expect(redeemAppsumoCode(user.userId, 'VALID')).rejects.toThrow('Billing lock release failed')
})
it('keeps trial and billing answers the same after a refused code leaves an empty row', async () => {
  const before = await billingSummary(user.userId)
  await expect(redeemAppsumoCode(user.userId, 'nope')).rejects.toMatchObject({ code: 'invalid_code' })
  expect(row()).toEqual(emptyRow(user.userId))
  expect(await billingSummary(user.userId)).toEqual(before)
  expect(await trialAvailable(user.userId)).toBe(true)
})
it('redeems for someone with no billing account without calling Stripe', async () => {
  await redeem()
  expect(row().lock_token).toBeNull(); expect(stripeClient).not.toHaveBeenCalled()
})
