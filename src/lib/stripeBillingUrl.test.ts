import { expect, it } from 'vitest'
import { requireStripeBillingUrl } from './stripeBillingUrl'

it.each([
  ['HTTPS://CHECKOUT.STRIPE.COM:443/c/session?plan=pro#continue', 'https://checkout.stripe.com/c/session?plan=pro#continue'],
  ['https://billing.stripe.com/p/session', 'https://billing.stripe.com/p/session'],
])('returns the canonical Stripe destination for %s', (input, expected) => {
  expect(requireStripeBillingUrl(input)).toBe(expected)
})

it.each([
  '/relative',
  'javascript:',
  'blob:https://checkout.stripe.com/id',
  'http://checkout.stripe.com/session',
  'https://checkout.stripe.com.test/session',
  'https://checkout.stripe.com:8443/session',
  'https://user@checkout.stripe.com/session',
  'https://:password@checkout.stripe.com/session',
])('rejects an invalid billing URL %s', (value) => {
  expect(() => requireStripeBillingUrl(value)).toThrow('Billing returned an invalid destination')
})

it.each([undefined, null, { url: 'https://checkout.stripe.com/session' }])('rejects a non-string destination %s', (value) => {
  expect(() => requireStripeBillingUrl(value)).toThrow('Billing did not return a destination')
})
