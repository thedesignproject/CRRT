import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { documentRoute } from './dashboard/documents/DocumentRoute'

// Only the real route matching matters here, not the screens it renders.
vi.mock('./dashboard/components/LoginPage', () => ({ LoginPage: () => null }))
vi.mock('./dashboard/documents/DocumentReader', () => ({ DocumentReader: () => null }))

const COLLECT = 'https://www.google-analytics.com/g/collect'
const KEY = '0b7e4c1e-0000-4000-8000-00000000abcd'
const fetchSpy = vi.fn()
const beaconSpy = vi.fn()
const srcSpy = vi.fn()
class FakeImage { set src(value: string) { srcSpy(value) } }
let append: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy)
  vi.stubGlobal('navigator', { sendBeacon: beaconSpy })
  vi.stubGlobal('HTMLImageElement', class {})
  Object.defineProperty(HTMLImageElement.prototype, 'src', Object.getOwnPropertyDescriptor(FakeImage.prototype, 'src')!)
  vi.stubGlobal('dataLayer', undefined)
  append = vi.spyOn(document.head, 'append').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
  vi.clearAllMocks()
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
    expect(append.mock.calls[0][0]).toMatchObject({ async: true, src: 'https://www.googletagmanager.com/gtag/js?id=G-JQN2RFQPL3' })
    const dataLayer = (window as unknown as { dataLayer: IArguments[] }).dataLayer
    expect(dataLayer.map(entry => Object.prototype.toString.call(entry))).toEqual(['[object Arguments]', '[object Arguments]'])
    expect([...dataLayer[0]]).toEqual(['js', expect.any(Date)])
    expect([...dataLayer[1]]).toEqual(['config', 'G-JQN2RFQPL3', { allow_google_signals: false }])
  })

  it.each([
    ['a recording token in the fragment', 'https://crrt.ai/dashboard/recording#share-token', 'https://crrt.ai/dashboard/recording'],
    ['a session in the fragment', 'https://crrt.ai/#access_token=secret&refresh_token=secret', 'https://crrt.ai/'],
    ['credentials in the query', 'https://crrt.ai/dashboard/reset-password?code=secret&email=a%40b.co', 'https://crrt.ai/dashboard/reset-password'],
    ['a legacy share key', 'https://crrt.ai/d/secret', 'https://crrt.ai/d/:key'],
    ['nothing sensitive', 'https://crrt.ai/docs/install', 'https://crrt.ai/docs/install'],
    ['campaign tags beside a credential', 'https://crrt.ai/?utm_source=x&gclid=abc&code=secret&utm_secret=no#t', 'https://crrt.ai/?utm_source=x&gclid=abc'],
  ])('cleans page and referrer addresses with %s', async (_case, url, clean) => {
    await load()
    // Later navigations put the previous address in the referrer.
    expect(sent({ en: 'page_view', dl: url, dr: url })).toEqual({ v: '2', tid: 'G-JQN2RFQPL3', en: 'page_view', dl: clean, dr: clean })
  })

  it.each([`/doc/${KEY}`, `/DOC/${KEY}`, `/Doc/${KEY.toUpperCase()}`, `/doc/${KEY}/login`, `/dOc/${KEY}/LOGIN`])(
    'hides the key in %s, an address the dashboard opens as a document', async path => {
      expect(documentRoute(path, '/api')).not.toBeNull()
      await load()
      const url = `https://crrt.ai/dashboard${path}`
      const { dl } = sent({ en: 'page_view', dl: url })
      const { dr } = sent({ en: 'page_view', dl: 'https://crrt.ai/dashboard/', dr: url })
      expect(dl).toBe(url.replace(/[\da-f-]{36}/i, ':key'))
      expect(dr).toBe(dl)
    })

  it.each([
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_source_platform',
    'utm_creative_format', 'utm_marketing_tactic', 'gclid', 'gbraid', 'wbraid', 'dclid',
  ])('keeps an ordinary %s value and drops one that contains a URL', async key => {
    await load()
    const received = (value: string) => new URL(sent({ dl: `https://crrt.ai/?${new URLSearchParams({ [key]: value })}` }).dl).search
    for (const value of ['spring_launch-2026', 'Visual feedback, 50% off', 'news.example.com']) {
      expect(new URLSearchParams(received(value)).get(key)).toBe(value)
    }
    for (const value of [
      'https://crrt.ai/dashboard/recording#secret', 'see crrt.ai/d/secret', '/dashboard/doc/secret',
      'https%3A%2F%2Fcrrt.ai%2F%23secret', 'access_token=secret', 'mailto:secret@example.com',
    ]) expect(received(value)).toBe('')
  })

  it('cleans link, form and search events', async () => {
    await load()
    expect(sent({
      en: 'click', dt: 'CRRT: ready?', 'ep.link_url': 'https://customer.example/invite/secret?sig=secret', 'ep.link_domain': 'customer.example',
      'ep.form_destination': 'https://crrt.ai/dashboard/login?invite=secret#secret', 'ep.page_path': '/dashboard/?invite=secret',
      'ep.search_term': 'secret', 'ep.q_code': 'secret', 'ep.link_text': 'secret', 'ep.form_submit_text': 'secret', 'ep.file_name': '/secret.webm', em: 'tv.1~em.secret',
    })).toEqual({
      v: '2', tid: 'G-JQN2RFQPL3', en: 'click', dt: 'CRRT: ready?', 'ep.link_url': 'https://customer.example', 'ep.link_domain': 'customer.example',
      'ep.form_destination': 'https://crrt.ai/dashboard/login', 'ep.page_path': 'https://crrt.ai/dashboard/',
      'ep.search_term': '', 'ep.q_code': '', 'ep.link_text': '', 'ep.form_submit_text': '', 'ep.file_name': '', em: '',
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

  it('drops values and bodies it cannot read, and blocks Request objects', async () => {
    await load()
    void window.fetch(`${COLLECT}?dl=https%3A%2F%2Fcrrt.ai%2F%3Fcode%3Dsecret%E0%A4%A&dr=https%3A%2F%2F%5Bsecret&en=page_view`, { body: new Blob(['secret']) })
    expect(fetchSpy.mock.lastCall).toEqual([`${COLLECT}?dl=&dr=&en=page_view`, { body: undefined }])
    fetchSpy.mockClear()
    await expect(window.fetch(new Request(`${COLLECT}?dl=secret`))).rejects.toThrow(TypeError)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it.each([
    'https://region1.google-analytics.com/g/collect', 'https://www.google-analytics.com/g/s/collect', 'https://analytics.google.com/g/collect',
    'https://region1.analytics.google.com/g/collect', 'https://www.google.com/g/collect', 'https://stats.g.doubleclick.net/g/collect',
  ])('cleans fetches, beacons and image pixels sent to %s', async endpoint => {
    await load()
    const raw = 'dl=https%3A%2F%2Fcrrt.ai%2F%23secret'
    void window.fetch(`${endpoint}?${raw}`)
    navigator.sendBeacon(`${endpoint}?${raw}`, raw)
    new HTMLImageElement().src = `${endpoint}?${raw}`
    const clean = 'dl=https%3A%2F%2Fcrrt.ai%2F'
    expect(fetchSpy.mock.lastCall![0]).toBe(`${endpoint}?${clean}`)
    expect(beaconSpy).toHaveBeenCalledWith(`${endpoint}?${clean}`, clean)
    expect(srcSpy).toHaveBeenCalledWith(`${endpoint}?${clean}`)
  })

  it.each([
    'https://google.example.org/g/collect', 'https://www.google-analytics.com.example.org/g/collect', 'https://notgoogle-analytics.com/g/collect',
    'https://docs.google.com/g/collect', 'https://www.google.com/recaptcha/api', 'https://www.google-analytics.com/g/collector', 'https://crrt.ai/api/v1/record',
  ])('passes requests to %s through exactly as given', async base => {
    await load()
    const url = `${base}?dl=https%3A%2F%2Fcrrt.ai%2F%23needed&em=needed`
    const form = new FormData()
    form.set('file', new Blob(['data']))
    for (const body of ['ep.link_text=needed', new Blob(['data']), form]) {
      const init = { method: 'POST', body }
      void window.fetch(url, init)
      expect(fetchSpy.mock.lastCall![0]).toBe(url)
      expect(fetchSpy.mock.lastCall![1]).toBe(init)
      navigator.sendBeacon(url, body)
      expect(beaconSpy.mock.lastCall![0]).toBe(url)
      expect(beaconSpy.mock.lastCall![1]).toBe(body)
    }
    for (const input of [new Request(url, { method: 'POST', body: 'data' }), new URL(url)]) {
      void window.fetch(input)
      expect(fetchSpy.mock.lastCall![0]).toBe(input)
    }
    new HTMLImageElement().src = url
    expect(srcSpy).toHaveBeenCalledWith(url)
  })

  it.each([
    ['beacons', () => vi.stubGlobal('navigator', {})],
    ['the image src property', () => Reflect.deleteProperty(HTMLImageElement.prototype, 'src')],
    ['the image src setter', () => Object.defineProperty(HTMLImageElement.prototype, 'src', { set: undefined })],
  ])('patches nothing and never loads the tag without %s', async (_case, remove) => {
    remove()
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')
    await expect(load()).resolves.toBeUndefined()
    expect(append).not.toHaveBeenCalled()
    expect(window.fetch).toBe(fetchSpy)
    expect(Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')).toEqual(src)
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
