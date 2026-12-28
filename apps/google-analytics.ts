const MEASUREMENT_ID = 'G-JQN2RFQPL3'
// The endpoints gtag.js sends Analytics events to: regional, consent, retry and signals hosts.
const COLLECT = /^https:\/\/(?:(?:[\w-]+\.)?(?:google-analytics|analytics\.google)\.com|www\.google\.com|stats\.g\.doubleclick\.net)\/g\/(?:s\/)?collect(?:\?|$)/
// Campaign tags and Google's ad click ids: the only query values Google may read.
const ATTRIBUTION = /^(?:utm_(?:source|medium|campaign|term|content|id|source_platform|creative_format|marketing_tactic)|gclid|gbraid|wbraid|dclid)$/
// A campaign value with any of these could be, or contain, a URL and its token.
const URL_PART = /[/\\?#=@]|%[\da-f]{2}/i
// Values copied from the query, page text, file paths or form input instead of a URL field.
const PRIVATE_FIELD = /^(?:em|ep\.(?:search_term|q_.*|link_text|form_submit_text|file_name))$/

function cleanUrl(value: string) {
  const url = new URL(value, location.origin)
  // Other sites can carry secrets in the path too, so report only which site it was.
  if (url.origin !== location.origin) return url.origin
  const query = new URLSearchParams([...url.searchParams].filter(([key, item]) => ATTRIBUTION.test(key) && !URL_PART.test(item))).toString()
  // Document and share keys open their page without signing in; documentRoute ignores case.
  return url.origin + url.pathname.replace(/\/(doc|d)\/[^/]+/i, '/$1/:key') + (query && `?${query}`)
}

// Hits are query strings; batched events add one more per line in the body.
function cleanHit(hit: string) {
  return hit.replace(/([?&\n]|^)([^=&?\r\n]+)=([^&\r\n]*)/g, (_match, start, name, raw) => {
    let value = ''
    try {
      const decoded = decodeURIComponent(raw)
      if (!PRIVATE_FIELD.test(name)) value = /^(?:[a-z][a-z\d+.-]*:\/\/|mailto:|\/)/i.test(decoded) ? encodeURIComponent(cleanUrl(decoded)) : raw
    } catch { /* Drop a value that cannot be checked. */ }
    return `${start}${name}=${value}`
  })
}

// The tag reads the raw address for navigation, link, form and search events, which
// overrides any configured page_location, so clean its hits as they are sent.
function cleanOutgoingHits() {
  const nativeFetch = window.fetch.bind(window)
  const nativeBeacon = navigator.sendBeacon.bind(navigator)
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')
  const setSrc = src?.set
  if (!setSrc) throw new Error('Image requests cannot be cleaned')

  // Bodies the tag does not use cannot be read here, so they are never sent.
  const cleanBody = (body: unknown) => typeof body === 'string' ? cleanHit(body) : undefined
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    ...src,
    set(value) { setSrc.call(this, COLLECT.test(String(value)) ? cleanHit(String(value)) : value) },
  })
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
