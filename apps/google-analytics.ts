import { cleanUrl } from './clean-url'

const MEASUREMENT_ID = 'G-JQN2RFQPL3'
// Where gtag.js sends addresses: event hits, and for a sample of visits its own diagnostics.
const COLLECT = /^https:\/\/(?:(?:(?:[\w-]+\.)?(?:google-analytics|analytics\.google)\.com|www\.google\.com|stats\.g\.doubleclick\.net)\/g\/(?:s\/)?collect|www\.googletagmanager\.com\/(?:a|td|gtag\/js))(?:\?|$)/
// Campaign tags and Google's ad click details: the only query values Google may read.
const ATTRIBUTION = /^(?:utm_(?:source|medium|campaign|term|content|id|source_platform|creative_format|marketing_tactic)|gclid|gclsrc|gbraid|wbraid|dclid|gad_source|gad_campaignid)$/
// A campaign value with any of these could be, or contain, a URL and its token.
const URL_PART = /[/\\?#=@]|%[\da-f]{2}/i
// Values copied from the query, page text, file paths or form input instead of a URL field.
const PRIVATE_FIELD = /^(?:em|ep\.(?:search_term|q_.*|link_text|form_submit_text|file_name))$/
// Fields that always hold an address, so any scheme (tel:, data:) counts as one.
const URL_FIELD = /^(?:d[lr]|ep\.(?:link_url|form_destination|video_url))$/

const isAttribution = (key: string, item: string) => ATTRIBUTION.test(key) && !URL_PART.test(item)

// Hits are query strings; batched events add one more per line in the body.
function cleanHit(hit: string) {
  return hit.replace(/([?&\n]|^)([^=&?\r\n]+)=([^&\r\n]*)/g, (_match, start, name, raw) => {
    let value = ''
    try {
      // Diagnostics leave the scheme off the page address.
      const text = decodeURIComponent(raw)
      const decoded = text.startsWith(`${location.hostname}/`) ? `https://${text}` : text
      const address = URL_FIELD.test(name) ? /^(?:[a-z][a-z\d+.-]*:|\/)/i : /^(?:[a-z][a-z\d+.-]*:\/\/|mailto:|\/)/i
      if (!PRIVATE_FIELD.test(name)) value = address.test(decoded) ? encodeURIComponent(cleanUrl(decoded, isAttribution)) : raw
    } catch { /* Drop a value that cannot be checked. */ }
    return `${start}${name}=${value}`
  })
}

// The tag reads the raw address for navigation, link, form and search events, which
// overrides any configured page_location, so clean its hits as they are sent.
function cleanOutgoingHits() {
  const nativeFetch = window.fetch.bind(window)
  const nativeBeacon = navigator.sendBeacon.bind(navigator)
  const elements = [HTMLImageElement.prototype, HTMLScriptElement.prototype].map(prototype => {
    const src = Object.getOwnPropertyDescriptor(prototype, 'src')
    const set = src?.set
    if (!set) throw new Error('Requests cannot be cleaned')
    return { prototype, src, set }
  })

  for (const { prototype, src, set } of elements) {
    Object.defineProperty(prototype, 'src', {
      ...src,
      set(value) { set.call(this, COLLECT.test(String(value)) ? cleanHit(String(value)) : value) },
    })
  }
  // Bodies the tag does not use cannot be read here, so they are never sent.
  const cleanBody = (body: unknown) => typeof body === 'string' ? cleanHit(body) : undefined
  window.fetch = (input, init) => {
    if (input instanceof Request) return COLLECT.test(input.url) ? Promise.reject(new TypeError('Blocked an uncleaned hit')) : nativeFetch(input, init)
    return COLLECT.test(String(input)) ? nativeFetch(cleanHit(String(input)), { ...init, body: cleanBody(init?.body) }) : nativeFetch(input, init)
  }
  navigator.sendBeacon = (url, body) => COLLECT.test(String(url))
    ? nativeBeacon(cleanHit(String(url)), cleanBody(body))
    : nativeBeacon(url, body)
}

function start() {
  cleanOutgoingHits()
  const dataLayer: unknown[] = (window as Window & { dataLayer?: unknown[] }).dataLayer = []
  // gtag.js only accepts the arguments object itself, not an array.
  const gtag: (...args: unknown[]) => void = function () { dataLayer.push(arguments) }
  gtag('js', new Date())
  gtag('config', MEASUREMENT_ID, { allow_google_signals: false })
  const script = document.createElement('script')
  script.async = true
  script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`
  document.head.append(script)
}

// Same scope as Speed Insights: real production traffic only.
if (import.meta.env.PROD && !import.meta.env.SSR && location.hostname === 'crrt.ai') {
  // If cleaning cannot be set up, the tag never loads and the app still starts.
  try { start() } catch { /* Analytics is optional. */ }
}
