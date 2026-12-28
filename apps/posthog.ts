import type posthog from 'posthog-js'
import { cleanAddress } from './clean-url'

type SDK = typeof posthog
let client: SDK | undefined
const pending: Array<(sdk: SDK) => void> = []

const apiKey = import.meta.env.VITE_POSTHOG_KEY
const apiHost = import.meta.env.VITE_POSTHOG_HOST
const isBrowser = !import.meta.env.SSR && import.meta.env.MODE === 'production'

export let isPostHogConfigured = Boolean(isBrowser && apiKey && apiHost)

const ADDRESS_FIELD = /url|referrer|href|pathname/i
// Addresses inside other text: error messages, stack frames, campaign values, heatmap keys.
const ADDRESS_IN_TEXT = /[a-z][a-z\d+.-]{0,30}:\/\/[^\s"`<>]*|(^|[\s"'`(])(\/[^\s"`<>]*)/gi
const cleanText = (text: string) => text.replace(ADDRESS_IN_TEXT, (match, before = '', path = match) => before + cleanAddress(path))

// Include nested autocapture hrefs and initial/referrer properties as well as pageviews.
function redactUrls(value: unknown, field = ''): unknown {
  if (typeof value === 'string') {
    // Single words such as $direct are the SDK's own values, not addresses.
    return ADDRESS_FIELD.test(field) && !/^[\w$-]*$/.test(value) ? cleanAddress(value) : cleanText(value)
  }
  if (Array.isArray(value)) return value.map(item => redactUrls(item, field))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== '$elements_chain' && key !== '$el_text').map(([key, item]) => [
    // Heatmaps use the page address as the key.
    cleanText(key),
    redactUrls(item, key),
  ]))
}

// Do not download analytics in unconfigured builds or block application startup.
export const postHogReady = isPostHogConfigured
  ? import('posthog-js').then(({ default: sdk }) => {
    sdk.init(apiKey, {
      capture_pageview: 'history_change',
      // Product actions are tracked explicitly; never collect feedback DOM content.
      autocapture: false,
      api_host: apiHost,
      // These send page addresses without passing through before_send, and PostHog's
      // project settings can switch them on. The app uses none of them.
      advanced_disable_feature_flags: true,
      disable_session_recording: true,
      disable_conversations: true,
      logs: { beforeSend: () => null },
      before_send: (event) => {
        if (event?.event === '$autocapture') return null
        if (event) {
          // Identify attribution lives beside properties, not inside it.
          for (const key of ['properties', '$set', '$set_once'] as const) {
            if (event[key]) event[key] = redactUrls(event[key]) as typeof event.properties
          }
        }
        return event
      },
      capture_exceptions: {
        capture_unhandled_errors: true,
        capture_unhandled_rejections: true,
        capture_console_errors: false,
      },
    })
    client = sdk
    for (const action of pending.splice(0)) action(sdk)
  }).catch(() => {
    isPostHogConfigured = false
    pending.length = 0
  })
  : Promise.resolve()

// Analytics is optional and must not interrupt a successful product action.
function safely<T extends unknown[]>(action: (sdk: SDK, ...args: T) => unknown) {
  return (...args: T): void => {
    if (!isPostHogConfigured) return
    const run = (sdk: SDK) => {
      try { action(sdk, ...args) } catch { /* Keep analytics failures out of product flows. */ }
    }
    if (client) run(client)
    else pending.push(run)
  }
}

export default {
  capture: safely((sdk, ...args: Parameters<SDK['capture']>) => sdk.capture(...args)),
  identify: safely((sdk, ...args: Parameters<SDK['identify']>) => sdk.identify(...args)),
  reset: safely((sdk) => sdk.reset()),
}
