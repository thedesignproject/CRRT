// A campaign value with any of these could be, or contain, a URL and its token.
export const URL_PART = /[/\\?#=@]|%[\da-f]{2}/i

/** Cleans an address for analytics. Throws when it cannot be read. */
export function cleanUrl(value: string, keepQuery: (key: string, item: string) => boolean = () => false) {
  // Android apps name themselves as the referrer; browsers disagree on this scheme's host.
  const app = /^android-app:\/\/[\w.]+(?=[/?#]|$)/i.exec(value)
  if (app) return app[0]
  const url = new URL(value, location.origin)
  // Other sites can carry secrets in the path too, so report only which site it was.
  // Addresses without a site have the origin "null"; blob: has its site's origin but no host.
  if (url.origin !== location.origin || !url.host) return url.origin === 'null' ? '' : url.origin
  const query = new URLSearchParams([...url.searchParams].filter(([key, item]) => keepQuery(key, item))).toString()
  // Document and share keys work without signing in, so hide whatever follows a doc, d or
  // recording-shares segment, however the path is written. The same keys mistyped after
  // documents or recording are hidden too; those pages themselves stay as they are.
  const path = decodeURIComponent(url.pathname.replace(/%(?:25)+/g, '%')).replace(/([\\/](?:doc|d|recording-shares|(?:documents|recording)(?![\\/]*(?:[?#]|$))))[^\w-].*/is, '$1/:key')
    // An encoded ? or # only shows up after decoding.
    .split(/[?#]/, 1)[0]
  return url.origin + path + (query && `?${query}`)
}

/** The same without any query, but a path stays a path and an unreadable address becomes empty. */
export function cleanAddress(value: string) {
  // Two leading slashes name another site.
  const base = /^\/(?![\\/])/.test(value) ? location.origin : ''
  try { return cleanUrl(base + value).slice(base.length) } catch { return '' }
}
