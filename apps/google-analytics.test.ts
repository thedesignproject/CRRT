import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { documentRoute } from './dashboard/documents/DocumentRoute'
import { publicPages } from './landing/lib/publicPages'
import source from './google-analytics?raw'

// Only the real route matching matters here, not the screens it renders.
vi.mock('./dashboard/components/LoginPage', () => ({ LoginPage: () => null }))
vi.mock('./dashboard/documents/DocumentReader', () => ({ DocumentReader: () => null }))

const COLLECT = 'https://www.google-analytics.com/g/collect'
const KEY = '0b7e4c1e-0000-4000-8000-00000000abcd'
const fetchSpy = vi.fn()
const beaconSpy = vi.fn()
const srcSpy = vi.fn()
class FakeElement {
  get src() { return 'native src' }
  set src(value: string) { srcSpy.call(this, value) }
}
let append: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy)
  vi.stubGlobal('navigator', { sendBeacon: beaconSpy })
  for (const name of ['HTMLImageElement', 'HTMLScriptElement'] as const) {
    vi.stubGlobal(name, class {})
    Object.defineProperty(globalThis[name].prototype, 'src', Object.getOwnPropertyDescriptor(FakeElement.prototype, 'src')!)
  }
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
      expect(dl).toMatch(/^https:\/\/crrt\.ai\/dashboard\/doc\/:key$/i)
      expect(dr).toBe(dl)
    })

  it.each([
    `/doc//${KEY}`, `//doc/${KEY}`, `//doc///${KEY}//login`, `/%64oc/${KEY}`, `/%2564oc/${KEY}`, `/doc%2F${KEY}`, `/doc%252F${KEY}`,
    `/doc%5C${KEY}`, `/doc%20/${KEY}`, `/doc;v=1/${KEY}`, `/doc/x/${KEY}`, `/doc/${KEY}/a/b`, `/d//${KEY}`, `/D/${KEY}/x`,
  ])('hides the key in %s, a mistyped or encoded address', async path => {
    await load()
    const { dl, dr } = sent({ dl: `https://crrt.ai/dashboard${path}`, dr: `https://crrt.ai/dashboard${path}` })
    expect(dl).toMatch(/^https:\/\/crrt\.ai\/dashboard\/+(?:doc|d)\/:key$/i)
    expect(dr).toBe(dl)
  })

  it.each(['%23', '%2523', '%252523', '%3F', '%3f', '%253F', '%253f', '%25253f', '%23%3F', '%3F%23'])(
    'cuts the path at an encoded %s in every address it cleans', async mark => {
      await load()
      const tail = `${mark}code%3Dsecret/secret${mark}secret`
      const url = `https://crrt.ai/dashboard/recording${tail}?utm_source=kept&code=secret#secret`
      const clean = 'https://crrt.ai/dashboard/recording?utm_source=kept'
      const fields = { dl: url, dr: url, 'ep.link_url': url, 'ep.form_destination': url, 'ep.page_path': url.slice('https://crrt.ai'.length) }
      expect(sent(fields)).toMatchObject({ dl: clean, dr: clean, 'ep.link_url': clean, 'ep.form_destination': clean, 'ep.page_path': clean })
      expect(sent({ dl: url.slice('https://'.length) }).dl).toBe(clean)
      void window.fetch(COLLECT, { body: `en=click&${new URLSearchParams({ 'ep.link_url': url })}` })
      expect(fetchSpy.mock.lastCall![1].body).toBe(`en=click&ep.link_url=${encodeURIComponent(clean)}`)
      expect(sent({ dl: `https://crrt.ai/dashboard/doc${mark}${KEY}` }).dl).toBe('https://crrt.ai/dashboard/doc/:key')
    })

  it.each([
    'android-app://com.google.android.gm', 'android-app://com.google.android.gm/', 'android-app://com.google.android.gm/https/crrt.ai/secret',
    'android-app://com.google.android.gm/?id=secret', 'android-app://com.google.android.gm?id=secret#secret',
  ])('names only the app in the referrer %s', async referrer => {
    await load()
    expect(sent({ dl: 'https://crrt.ai/', dr: referrer })).toMatchObject({ dl: 'https://crrt.ai/', dr: 'android-app://com.google.android.gm' })
  })

  it('names the app even where the browser cannot read a host from its address', async () => {
    await load()
    vi.stubGlobal('URL', class extends URL { get host() { return '' } get origin() { return 'null' } })
    expect(sent({ dr: 'android-app://com.google.android.gm/secret' }).dr).toBe('android-app://com.google.android.gm')
    expect(sent({ dr: 'other-app://secret/secret' }).dr).toBe('')
  })

  it.each([
    'mailto:secret@example.com?body=secret', 'tel:+15550100.pdf', 'sms:+15550100.pdf', 'matrix:u/secret.pdf', 'data:text/plain,secret.pdf',
    'javascript:secret.pdf', 'about:secret', 'file:///secret.pdf', 'other-app://secret/secret.pdf', 'android-app://secret@host/', 'android-app:///secret',
  ])('sends nothing for %s, which has no site', async address => {
    await load()
    const fields = { dl: address, dr: address, 'ep.link_url': address, 'ep.form_destination': address, 'ep.video_url': address }
    expect(sent(fields)).toMatchObject({ dl: '', dr: '', 'ep.link_url': '', 'ep.form_destination': '', 'ep.video_url': '' })
  })

  it('reduces blob addresses to their site and keeps text that only looks like an address', async () => {
    await load()
    expect(sent({ 'ep.link_url': `blob:https://crrt.ai/${KEY}` })['ep.link_url']).toBe('https://crrt.ai')
    expect(sent({ 'ep.link_url': `blob:https://customer.example/${KEY}` })['ep.link_url']).toBe('https://customer.example')
    const text = { dt: 'Data: an introduction', 'ep.link_classes': 'hover:underline md:flex', 'ep.link_id': 'tel:support' }
    expect(sent(text)).toMatchObject(text)
  })

  it.each(['documents', 'recording'])('hides what follows /dashboard/%s, however it is written', async route => {
    await load()
    const encoded = `%${route.charCodeAt(0).toString(16)}${route.slice(1)}`
    for (const path of [
      `/${route}/${KEY}`, `/${route.toUpperCase()}/${KEY}`, `//${route}//${KEY}`, `/${encoded}/${KEY}`, `/${encoded.replace('%', '%25')}/${KEY}`,
      `/${route}%2F${KEY}`, `/${route}%252F${KEY}`, `/${route}%5C${KEY}`, `/${route};v=1/${KEY}`, `/${route}/${KEY}/login`, `/${route}/x/${KEY}?id=secret#secret`,
    ]) {
      const { dl, dr } = sent({ dl: `https://crrt.ai/dashboard${path}`, dr: `https://crrt.ai/dashboard${path}` })
      expect(dl, path).toMatch(new RegExp(`^https://crrt\\.ai/dashboard/+${route}/:key$`, 'i'))
      expect(dr).toBe(dl)
    }
  })

  it('drops an address whose encoded path is malformed', async () => {
    await load()
    for (const tail of ['%23secret%zz', '%3Fsecret%', '%2%33secret', '%25%32%33secret']) {
      expect(sent({ dl: `https://crrt.ai/dashboard/recording${tail}` }).dl).toBe('')
    }
  })

  it('leaves every other route readable', async () => {
    await load()
    const paths = [...publicPages.map(page => page.path), '/docs/install', '/dashboard/', '/dashboard/documents', '/dashboard/documents/', '/dashboard/recording', '/dashboard/recording/', '/dashboard/document-unlock', `/audit/${KEY}`, `/dashboard/audits/${KEY}`, '/d', '/dashboard/doc']
    for (const path of paths) expect(sent({ dl: `https://crrt.ai${path}` }).dl).toBe(`https://crrt.ai${path}`)
  })

  const received = (query: Record<string, string>) => Object.fromEntries(new URL(sent({ dl: `https://crrt.ai/?${new URLSearchParams(query)}` }).dl).searchParams)

  it.each([
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_source_platform', 'utm_creative_format',
    'utm_marketing_tactic', 'gclid', 'gclsrc', 'gbraid', 'wbraid', 'dclid', 'gad_source', 'gad_campaignid',
  ])('keeps an ordinary %s value and drops one that contains a URL', async key => {
    await load()
    for (const value of ['spring_launch-2026', 'Visual feedback, 50% off', 'news.example.com', 'aw.ds', '98765675']) {
      expect(received({ [key]: value })).toEqual({ [key]: value })
    }
    expect(received({ [key]: 'https://crrt.ai/dashboard/recording#secret' })).toEqual({})
  })

  it('allows exactly the listed campaign parameters', () => {
    expect(source.match(/^const ATTRIBUTION = (.*)$/m)![1]).toBe(
      '/^(?:utm_(?:source|medium|campaign|term|content|id|source_platform|creative_format|marketing_tactic)|gclid|gclsrc|gbraid|wbraid|dclid|gad_source|gad_campaignid)$/',
    )
  })

  it.each(['a/b', 'a\\b', 'a?b', 'a#b', 'a=b', 'a@b', 'a%2Fb', 'a%2fb', 'a%3ab'])('drops the campaign value %s', async value => {
    await load()
    expect(received({ utm_content: value, utm_source: 'kept' })).toEqual({ utm_source: 'kept' })
  })

  it.each([
    'code', 'token', 'access_token', 'refresh_token', 'id_token', 'token_hash', 'state', 'email', 'invite', 'id', 'ticket', 'continue',
    'q', 's', 'search', 'query', 'keyword', '_gl', 'gtm_debug', 'gtm_latency', 'utm_token', 'fbclid', 'msclkid', 'GCLID', 'xgclid', 'gclidx',
  ])('drops the %s query value', async key => {
    await load()
    expect(received({ [key]: 'secret', gclid: 'kept' })).toEqual({ gclid: 'kept' })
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

  it("cleans the tag's sampled diagnostics, which send the address without a scheme", async () => {
    await load()
    const raw = `id=G-JQN2RFQPL3&dl=${encodeURIComponent(`crrt.ai/dashboard/doc/${KEY}`)}`
    const clean = `id=G-JQN2RFQPL3&dl=${encodeURIComponent('https://crrt.ai/dashboard/doc/:key')}`
    const root = 'https://www.googletagmanager.com'
    void window.fetch(`${root}/td?${raw}`)
    expect(fetchSpy.mock.lastCall![0]).toBe(`${root}/td?${clean}`)
    new HTMLImageElement().src = `${root}/a?${raw}`
    expect(srcSpy).toHaveBeenLastCalledWith(`${root}/a?${clean}`)
    new HTMLScriptElement().src = `${root}/gtag/js?${raw}&is_td=1`
    expect(srcSpy).toHaveBeenLastCalledWith(`${root}/gtag/js?${clean}&is_td=1`)
    expect(sent({ dl: 'crrt.ai', dt: 'crrt.air' })).toMatchObject({ dl: 'crrt.ai', dt: 'crrt.air' })
  })

  it.each([
    'https://google.example.org/g/collect', 'https://www.google-analytics.com.example.org/g/collect', 'https://notgoogle-analytics.com/g/collect',
    'https://docs.google.com/g/collect', 'https://www.google.com/recaptcha/api', 'https://www.google-analytics.com/g/collector', 'https://www.googletagmanager.com/gtm.js', 'https://crrt.ai/api/v1/record',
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
      const init = { method: 'PUT' }
      void window.fetch(input, init)
      expect(fetchSpy.mock.lastCall![0]).toBe(input)
      expect(fetchSpy.mock.lastCall![1]).toBe(init)
    }
    for (const element of [new HTMLImageElement(), new HTMLScriptElement()]) {
      element.src = url
      expect(srcSpy).toHaveBeenLastCalledWith(url)
      expect(srcSpy.mock.contexts.at(-1)).toBe(element)
      expect(element.src).toBe('native src')
    }
  })

  it.each([
    ['beacons', () => vi.stubGlobal('navigator', {})],
    ['writable beacons', () => vi.stubGlobal('navigator', Object.freeze({ sendBeacon: beaconSpy }))],
    ['the image src property', () => Reflect.deleteProperty(HTMLImageElement.prototype, 'src')],
    ['the image src setter', () => Object.defineProperty(HTMLImageElement.prototype, 'src', { set: undefined })],
    ['the script src setter', () => Object.defineProperty(HTMLScriptElement.prototype, 'src', { set: undefined })],
  ])('never loads the tag without %s, and lets the app start', async (_case, remove) => {
    remove()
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
