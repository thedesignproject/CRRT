const STRIPE_BILLING_ORIGINS = new Set(['https://checkout.stripe.com', 'https://billing.stripe.com'])
const INVALID_DESTINATION = 'Billing returned an invalid destination'

export function requireStripeBillingUrl(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Billing did not return a destination')

  let destination: URL
  try {
    destination = new URL(value)
  } catch {
    throw new Error(INVALID_DESTINATION)
  }

  if (destination.protocol !== 'https:' || !STRIPE_BILLING_ORIGINS.has(destination.origin)
    || destination.username || destination.password) {
    throw new Error(INVALID_DESTINATION)
  }

  return destination.href
}
