import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const COLLECT = 'https://www.google-analytics.com/g/collect'
const nativeFetch = window.fetch
const nativeSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
const fetchSpy = vi.fn()
const beaconSpy = vi.fn()
const srcSpy = vi.fn()
let append: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  window.fetch = fetchSpy
  Object.defineProperty(navigator, 'sendBeacon', { value: beaconSpy, configurable: true, writable: true })
  Object.defineProperty(HTMLImageElement.prototype, 'src', { configurable: true, get: () => '', set: srcSpy })
  append = vi.spyOn(document.head, 'append').mockImplementation(() => {})
})

afterEach(() => {
  window.fetch = nativeFetch
  Object.defineProperty(HTMLImageElement.prototype, 'src', nativeSrc)
  Reflect.deleteProperty(navigator, 'sendBeacon')
  Reflect.deleteProperty(window, 'dataLayer')
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
  for (const spy of [fetchSpy, beaconSpy, srcSpy]) spy.mockClear()
})

async function load(prod = true, ssr = false, hostname = 'crrt.ai') {
  vi.stubEnv('PROD', prod)
  vi.stubEnv('SSR', ssr)
  vi.stubGlobal('location', ssr ? undefined : { hostname, origin: `https://${hostname}` })
  await import('./google-analytics')
}

const hit = (fields: Record<string, string>) => `${COLLECT}?v=2&tid=G-JQN2RFQPL3&${new URLSearchParams(fields)}`
/** Sends one hit the way the tag does and returns the fields Google would receive. */
function sent(fields: Record<string, string>) {
  void window.fetch(hit(fields), { method: 'POST' })
  return Object.fromEntries(new URL(fetchSpy.mock.lastCall![0]).searchParams)
}

describe('Google Analytics', () => {
  it('cleans hits before it loads the tag, then configures the property', async () => {
    let fetchWhenLoaded: unknown
    append.mockImplementation(() => { fetchWhenLoaded = window.fetch })
    await load()
    expect(fetchWhenLoaded).not.toBe(fetchSpy)
    expect(append).toHaveBeenCalledOnce()
    expect(append.mock.calls[0][0]).toMatchObject({ async: true })
    const dataLayer = (window as unknown as { dataLayer: IArguments[] }).dataLayer
    expect(dataLayer.map(entry => Object.prototype.toString.call(entry))).toEqual(['[object Arguments]', '[object Arguments]'])
    expect([...dataLayer[0]]).toEqual(['js', expect.any(Date)])
    expect([...dataLayer[1]]).toEqual(['config', 'G-JQN2RFQPL3', { allow_google_signals: false }])
  })

  it.each([
    ['a recording token in the fragment', 'https://crrt.ai/dashboard/recording#share-token', 'https://crrt.ai/dashboard/recording'],
    ['a session in the fragment', 'https://crrt.ai/#access_token=secret&refresh_token=secret', 'https://crrt.ai/'],
    ['credentials in the query', 'https://crrt.ai/dashboard/reset-password?code=secret&email=a%40b.co', 'https://crrt.ai/dashboard/reset-password'],
    ['a document share key', 'https://crrt.ai/dashboard/doc/0b7e4c1e-0000-4000-8000-000000000000/login', 'https://crrt.ai/dashboard/doc/:key/login'],
    ['a legacy share key', 'https://crrt.ai/d/secret', 'https://crrt.ai/d/:key'],
    ['nothing sensitive', 'https://crrt.ai/docs/install', 'https://crrt.ai/docs/install'],
    ['campaign tags beside a credential', 'https://crrt.ai/?utm_source=x&gclid=abc&code=secret&utm_secret=no#t', 'https://crrt.ai/?utm_source=x&gclid=abc'],
  ])('cleans page and referrer addresses with %s', async (_case, url, clean) => {
    await load()
    // Later navigations put the previous address in the referrer.
    expect(sent({ en: 'page_view', dl: url, dr: url })).toEqual({ v: '2', tid: 'G-JQN2RFQPL3', en: 'page_view', dl: clean, dr: clean })
  })

  it('cleans link, form and search events', async () => {
    await load()
    expect(sent({
      en: 'click', dt: 'CRRT: ready?', 'ep.link_url': 'https://customer.example/invite/secret?sig=secret', 'ep.link_domain': 'customer.example',
      'ep.form_destination': 'https://crrt.ai/dashboard/login?invite=secret#secret', 'ep.page_path': '/dashboard/?invite=secret',
      'ep.search_term': 'secret', 'ep.q_code': 'secret', 'ep.link_text': 'secret', 'ep.file_name': '/secret.webm', em: 'tv.1~em.secret',
    })).toEqual({
      v: '2', tid: 'G-JQN2RFQPL3', en: 'click', dt: 'CRRT: ready?', 'ep.link_url': 'https://customer.example', 'ep.link_domain': 'customer.example',
      'ep.form_destination': 'https://crrt.ai/dashboard/login', 'ep.page_path': 'https://crrt.ai/dashboard/',
      'ep.search_term': '', 'ep.q_code': '', 'ep.link_text': '', 'ep.file_name': '', em: '',
    })
  })

  it('cleans every batched event and keeps the request options', async () => {
    await load()
    const link = encodeURIComponent('https://crrt.ai/file?sig=secret')
    void window.fetch(hit({}), { method: 'POST', keepalive: true, body: `en=click&ep.link_url=${link}\r\nen=scroll&epn.percent_scrolled=90\r\nep.link_url=${link}` })
    const clean = encodeURIComponent('https://crrt.ai/file')
    expect(fetchSpy.mock.lastCall![1]).toEqual({
      method: 'POST', keepalive: true, body: `en=click&ep.link_url=${clean}\r\nen=scroll&epn.percent_scrolled=90\r\nep.link_url=${clean}`,
    })
  })

  it('drops values and bodies it cannot read', async () => {
    await load()
    void window.fetch(`${COLLECT}?dl=https%3A%2F%2Fcrrt.ai%2F%3Fcode%3Dsecret%E0%A4%A&dr=https%3A%2F%2F%5Bsecret&en=page_view`, { body: new Blob(['secret']) })
    expect(fetchSpy.mock.lastCall).toEqual([`${COLLECT}?dl=&dr=&en=page_view`, { body: undefined }])
  })

  it.each(['https://www.google.com/g/collect', 'https://region1.analytics.google.com/g/collect', 'https://stats.g.doubleclick.net/g/collect', 'https://www.google.co.in/ads/ga-audiences'])(
    'cleans beacons and image pixels sent to %s', async endpoint => {
      await load()
      const raw = 'dl=https%3A%2F%2Fcrrt.ai%2F%23secret'
      navigator.sendBeacon(`${endpoint}?${raw}`, raw)
      new Image().src = `${endpoint}?${raw}`
      const clean = 'dl=https%3A%2F%2Fcrrt.ai%2F'
      expect(beaconSpy).toHaveBeenCalledWith(`${endpoint}?${clean}`, clean)
      expect(srcSpy).toHaveBeenCalledWith(`${endpoint}?${clean}`)
    })

  it('leaves every other request untouched', async () => {
    await load()
    const url = 'https://crrt.ai/api/v1/record?token=needed&from=google.com/'
    const init = { method: 'POST', body: new Blob(['data']) }
    void window.fetch(url, init)
    navigator.sendBeacon(url, 'token=needed')
    new Image().src = url
    expect(fetchSpy).toHaveBeenCalledWith(url, init)
    expect(beaconSpy).toHaveBeenCalledWith(url, 'token=needed')
    expect(srcSpy).toHaveBeenCalledWith(url)
  })

  it('never loads the tag when cleaning cannot be set up', async () => {
    Object.defineProperty(navigator, 'sendBeacon', { value: undefined, configurable: true })
    await expect(load()).resolves.toBeUndefined()
    expect(append).not.toHaveBeenCalled()
  })

  it.each([
    [false, false, 'crrt.ai'],
    [true, true, 'crrt.ai'],
    [true, false, 'localhost'],
    [true, false, 'crrt-preview.vercel.app'],
  ] as const)('does not load for prod=%s ssr=%s host=%s', async (prod, ssr, hostname) => {
    await load(prod, ssr, hostname)
    expect(append).not.toHaveBeenCalled()
    expect(window.fetch).toBe(fetchSpy)
  })
})
