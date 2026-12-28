import { getServiceSupabase } from '../supabase.js'
import { closeProCheckout } from './service.js'
import { withAccount } from './store.js'

type AppsumoOutcome = 'redeemed' | 'invalid_code' | 'already_redeemed' | 'already_has_plan' | 'rate_limited'

export class AppsumoRedemptionError extends Error {
  constructor(public readonly status: 400 | 409 | 429 | 503, public readonly code: Exclude<AppsumoOutcome, 'redeemed'> | 'unavailable', message: string) { super(message) }
}

const ERRORS: Record<Exclude<AppsumoOutcome, 'redeemed'>, [400 | 409 | 429, string]> = {
  invalid_code: [400, 'That AppSumo code is not valid. Check it and try again.'],
  already_redeemed: [409, 'That AppSumo code has already been redeemed.'],
  already_has_plan: [409, 'Your account already has an AppSumo lifetime plan.'],
  rate_limited: [429, 'Too many attempts. Try again in an hour.'],
}

// Codes are matched exactly as AppSumo issued them: only surrounding
// whitespace from copy and paste is removed, and case is preserved.
export function normalizeAppsumoCode(value: unknown) {
  if (typeof value !== 'string') return null
  const code = value.trim()
  return code.length >= 1 && code.length <= 128 ? code : null
}

// The database claims the code and grants the plan in one transaction, and
// counts failed attempts per user for the rate limit. An open Pro Checkout is
// closed first, whatever the code is: closing only for valid codes would reveal
// them without using up an attempt. The account lease keeps checkout out meanwhile.
export async function redeemAppsumoCode(userId: string, input: unknown) {
  const code = normalizeAppsumoCode(input)
  if (!code) throw new AppsumoRedemptionError(400, 'invalid_code', ERRORS.invalid_code[1])
  let redeemed = false
  try {
    await withAccount(userId, async (account, save) => {
      await closeProCheckout(account, save).catch(() => {
        throw new AppsumoRedemptionError(503, 'unavailable', 'Your open Checkout could not be closed, so your code was not used. Please try again.')
      })
      // A thrown RPC error reaches the handler, which answers 503.
      const { data, error } = await getServiceSupabase().rpc('redeem_appsumo_code', { p_user: userId, p_code: code })
      if (error || data !== 'redeemed') {
        const outcome = data as Exclude<AppsumoOutcome, 'redeemed'>
        if (error || !Object.prototype.hasOwnProperty.call(ERRORS, outcome)) throw new AppsumoRedemptionError(503, 'unavailable', 'AppSumo redemption is temporarily unavailable.')
        throw new AppsumoRedemptionError(ERRORS[outcome][0], outcome, ERRORS[outcome][1])
      }
      redeemed = true
    })
  } catch (error) {
    // Once the code is claimed, a failed lease release is not a failed redemption.
    if (!redeemed) throw error
  }
  return { redeemed: true as const }
}
