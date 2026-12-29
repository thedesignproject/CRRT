import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('../../_lib/billing/cloud-summary.js',()=>({cloudBillingSummary:vi.fn()}))
vi.mock('../../_lib/auth.js', () => ({ requireUser: vi.fn() }))
vi.mock('../../_lib/billing/config.js', () => ({ stripeEnabled: vi.fn(), billingConfig: vi.fn() }))
vi.mock('../../_lib/billing/service.js', () => ({ billingSummary: vi.fn(), checkout: vi.fn(), portal: vi.fn(), trialAvailable: vi.fn(), planRequired: vi.fn() }))
import { cloudBillingSummary } from '../../_lib/billing/cloud-summary.js'
import { requireUser } from '../../_lib/auth.js'
import { stripeEnabled, billingConfig } from '../../_lib/billing/config.js'
import { billingSummary, checkout, planRequired, portal, trialAvailable } from '../../_lib/billing/service.js'
import { BillingBusyError } from '../../_lib/billing/store.js'
import handler from './index.js'
import { createCheckoutState, readCheckoutState } from '../../_lib/billing/checkout-state.js'
import { beginBillingCheckout } from '../../../apps/dashboard/api.js'
const user = { userId: 'authenticated-user', email: 'owner@example.com' }
function res() {
  return { statusCode: 200, body: null as unknown, setHeader: vi.fn(), status(code: number) { this.statusCode = code; return this }, json(value: unknown) { this.body = value; return this }, end() { return this } }
}
async function call(method: string, body?: unknown, headers: Record<string, string | undefined> = { authorization: 'Bearer session' }, query: Record<string, unknown> = {}) {
  const response = res(); await handler({ method, body, headers, query } as never, response as never); return response
}
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})
beforeEach(() => {
  vi.stubEnv('CRRT_DEPLOYMENT_MODE','community')
  vi.resetAllMocks(); vi.mocked(stripeEnabled).mockReturnValue(true); vi.mocked(requireUser).mockResolvedValue(user)
})
it('serves preflight and rejects unsupported methods', async () => {
  expect((await call('OPTIONS')).statusCode).toBe(204); expect((await call('DELETE')).statusCode).toBe(405)
})
it('is inert when disabled, without touching auth, configuration, or billing', async () => {
  vi.mocked(stripeEnabled).mockReturnValue(false)
  expect((await call('GET')).body).toEqual({ enabled: false })
  expect((await call('POST', { action: 'checkout' })).statusCode).toBe(404)
  expect(requireUser).not.toHaveBeenCalled(); expect(billingConfig).not.toHaveBeenCalled(); expect(checkout).not.toHaveBeenCalled()
})
it.each([{}, { authorization: 'Basic secret' }, { 'x-share-token': 'share' }])('requires a bearer session', async (headers) => {
  expect((await call('GET', undefined, headers)).statusCode).toBe(401)
})
it('respects failed session validation', async () => {
  vi.mocked(requireUser).mockImplementation(async (_, response) => { response.status(401).json({ error: 'Unauthorized' }); return null })
  expect((await call('GET')).statusCode).toBe(401); expect(billingSummary).not.toHaveBeenCalled()
})
it('returns the authenticated account summary with no caching', async () => {
  vi.mocked(billingSummary).mockResolvedValue({ enabled: true } as never)
  const response = await call('GET'); expect(response.body).toEqual({ enabled: true })
  expect(billingSummary).toHaveBeenCalledWith(user.userId); expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')
})
it('ignores client-supplied prices and customer/account ids', async () => {
  vi.mocked(checkout).mockResolvedValue({ url: 'checkout' }); vi.mocked(portal).mockResolvedValue({ url: 'portal' })
  expect((await call('POST', { action: 'checkout', userId: 'victim', customerId: 'cus_victim', priceId: 'cheap' })).body).toEqual({ url: 'checkout' })
  expect(checkout).toHaveBeenCalledWith(user)
  expect((await call('POST', { action: 'portal', userId: 'victim' })).body).toEqual({ url: 'portal' })
  expect(portal).toHaveBeenCalledWith(user.userId)
})
it('handles missing billing accounts and invalid actions', async () => {
  vi.mocked(portal).mockResolvedValue(null)
  expect((await call('POST', { action: 'portal' })).statusCode).toBe(409)
  expect((await call('POST')).statusCode).toBe(400)
  expect((await call('POST', { action: 'delete' })).statusCode).toBe(400)
})
it('reports contention separately from configuration/provider failures without leaking details', async () => {
  vi.mocked(checkout).mockRejectedValueOnce(new BillingBusyError('Updating'))
  expect((await call('POST', { action: 'checkout' })).statusCode).toBe(409)
  vi.mocked(billingConfig).mockImplementation(() => { throw new Error('secret details') })
  const response = await call('GET'); expect(response.statusCode).toBe(503); expect(response.body).toEqual({ error: 'Billing is temporarily unavailable' })
})

it('checks navigation availability and the trial hint without touching configuration or Stripe', async () => {
  vi.mocked(trialAvailable).mockResolvedValue(true)
  vi.mocked(planRequired).mockResolvedValue(true)
  const response = res()
  await handler({ method: 'GET', headers: { authorization: 'Bearer session' }, query: { availability: '1' } } as never, response as never)
  expect(response.body).toEqual({ enabled: true, trialAvailable: true, planRequired: true })
  expect(trialAvailable).toHaveBeenCalledWith('authenticated-user')
  expect(planRequired).toHaveBeenCalledWith('authenticated-user')
  expect(billingConfig).not.toHaveBeenCalled()
  expect(billingSummary).not.toHaveBeenCalled()
})

it('uses Cloud summary and restricts checkout to trusted plan identifiers',async()=>{
  vi.stubEnv('CRRT_DEPLOYMENT_MODE','cloud')
  vi.mocked(cloudBillingSummary).mockResolvedValue({plans:[]} as never)
  expect((await call('GET')).body).toEqual({plans:[]})
  expect(cloudBillingSummary).toHaveBeenCalledWith(user.userId)
  expect((await call('POST',{action:'checkout',plan:'cheap'})).statusCode).toBe(400)
  vi.mocked(checkout).mockResolvedValue({url:'checkout'})
  expect((await call('POST',{action:'checkout',plan:'studio',priceId:'cheap'})).body).toEqual({url:'checkout'})
  expect(checkout).toHaveBeenCalledWith(user,'studio','monthly')
})

function cloudConfig() {
  vi.stubEnv('CRRT_DEPLOYMENT_MODE', 'cloud')
  vi.stubEnv('BILLING_STATE_SECRET', 'test-billing-state-secret-at-least-32-characters')
  vi.stubEnv('STRIPE_PRO_PRICE_ID', 'price_pro'); vi.stubEnv('STRIPE_STUDIO_PRICE_ID', 'price_studio')
  vi.stubEnv('STRIPE_PRO_YEARLY_PRICE_ID', 'price_pro_year'); vi.stubEnv('STRIPE_STUDIO_YEARLY_PRICE_ID', 'price_studio_year')
  vi.mocked(billingConfig).mockReturnValue({ secret: 'sk_test', price: 'price_pro', webhookSecret: 'whsec', returnUrl: 'https://app.example/dashboard/billing' })
}
it.each(['monthly', 'yearly'] as const)('hands signed-out %s selections to the configured dashboard without billing side effects', async cycle => {
  cloudConfig()
  const response = await call('GET', undefined, {}, { start: 'studio', cycle, redirect: 'https://evil.test', userId: 'victim' })
  expect(response.statusCode).toBe(303)
  const destination = new URL(response.setHeader.mock.calls.find(([key]) => key === 'Location')![1] as string)
  expect(destination.origin+destination.pathname).toBe('https://app.example/dashboard/billing')
  expect(readCheckoutState(destination.searchParams.get('billingState'))).toEqual({ plan: 'studio', cycle })
  expect(requireUser).not.toHaveBeenCalled(); expect(checkout).not.toHaveBeenCalled()
  expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')
})
it.each([{ start: 'cheap' }, { start: ['pro','studio'] }, { start: 'pro', cycle: 'weekly' }])('rejects an invalid public selection: %j', async query => {
  cloudConfig()
  expect((await call('GET', undefined, {}, query)).statusCode).toBe(400)
})
it('does not expose configuration errors from signed handoff', async () => {
  cloudConfig(); vi.stubEnv('BILLING_STATE_SECRET', '')
  expect((await call('GET', undefined, {}, { start: 'pro' })).body).toEqual({ error: 'Billing is temporarily unavailable' })
})
it('uses the verified cycle and authenticated account for a signed continuation', async () => {
  cloudConfig(); vi.mocked(checkout).mockResolvedValue({ url: 'checkout' })
  const state = createCheckoutState('studio', 'yearly')
  expect((await call('POST', { action: 'checkout_state', state, plan: 'pro', cycle: 'monthly', userId: 'victim' })).body).toEqual({ url: 'checkout' })
  expect(checkout).toHaveBeenCalledWith(user, 'studio', 'yearly')
  expect((await call('POST', { action: 'checkout_state', state }, {})).statusCode).toBe(401)
})
it('rejects invalid or expired continuations without starting checkout', async () => {
  cloudConfig()
  expect((await call('POST', { action: 'checkout_state', state: 'garbage' })).statusCode).toBe(400)
  expect((await call('POST', { action: 'checkout_state', state: createCheckoutState('pro', 'yearly', 1) })).statusCode).toBe(400)
  expect(checkout).not.toHaveBeenCalled()
})
it('passes only validated plan and cycle into direct checkout', async () => {
  cloudConfig()
  await call('POST', { action: 'checkout', plan: 'pro', cycle: 'yearly', priceId: 'untrusted' })
  expect(checkout).toHaveBeenCalledWith(user, 'pro', 'yearly')
  vi.mocked(checkout).mockClear()
  expect((await call('POST', { action: 'checkout', plan: 'pro', cycle: 'weekly' })).statusCode).toBe(400)
  expect(checkout).not.toHaveBeenCalled()
})

// The dashboard's real request body against this handler's real plan check.
function dashboardUpgrade() {
  vi.stubGlobal('fetch', async (_url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    const { statusCode, body } = await call(init.method, JSON.parse(init.body), { authorization: init.headers.Authorization })
    return new Response(JSON.stringify(body), { status: statusCode })
  })
  return beginBillingCheckout('/api', 'session')
}
it('accepts the dashboard upgrade button as monthly Pro on Cloud', async () => {
  cloudConfig(); vi.mocked(checkout).mockResolvedValue({ url: 'checkout' })
  await expect(dashboardUpgrade()).resolves.toEqual({ url: 'checkout' })
  expect(checkout).toHaveBeenCalledWith(user, 'pro', 'monthly')
})
it('answers the dashboard upgrade button the same as before when Cloud is off', async () => {
  vi.mocked(stripeEnabled).mockReturnValue(false)
  await expect(dashboardUpgrade()).rejects.toMatchObject({ status: 404, message: 'Billing is unavailable' })
  vi.mocked(stripeEnabled).mockReturnValue(true); vi.mocked(checkout).mockResolvedValue({ url: 'checkout' })
  await expect(dashboardUpgrade()).resolves.toEqual({ url: 'checkout' })
  expect(checkout).toHaveBeenCalledExactlyOnceWith(user)
})

it('redeems AppSumo codes for the session user only and maps failures', async () => {
  const appsumo = await import('../../_lib/billing/appsumo.js')
  const redeem = vi.spyOn(appsumo, 'redeemAppsumoCode')
  redeem.mockResolvedValueOnce({ redeemed: true })
  const ok = await call('POST', { action: 'redeem_appsumo', code: 'AS-1', userId: 'victim' })
  expect(ok.statusCode).toBe(200); expect(ok.body).toEqual({ redeemed: true })
  expect(redeem).toHaveBeenCalledWith(user.userId, 'AS-1'); expect(billingConfig).not.toHaveBeenCalled()
  redeem.mockRejectedValueOnce(new appsumo.AppsumoRedemptionError(409, 'already_redeemed', 'That AppSumo code has already been redeemed.'))
  expect(await call('POST', { action: 'redeem_appsumo', code: 'AS-1' })).toMatchObject({ statusCode: 409, body: { error: 'That AppSumo code has already been redeemed.' } })
  redeem.mockRejectedValueOnce(new BillingBusyError('Billing is updating. Please try again.'))
  expect(await call('POST', { action: 'redeem_appsumo', code: 'AS-1' })).toMatchObject({ statusCode: 409, body: { error: 'Billing is updating. Please try again.' } })
  redeem.mockRejectedValueOnce(new Error('boom'))
  expect((await call('POST', { action: 'redeem_appsumo', code: 'AS-1' })).statusCode).toBe(503)
  expect((await call('POST', { action: 'redeem_appsumo', code: 'AS-1' }, {})).statusCode).toBe(401)
  redeem.mockRestore()
})
