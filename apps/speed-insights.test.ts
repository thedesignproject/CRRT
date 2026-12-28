import { afterEach, expect, it, vi } from 'vitest'
import { injectSpeedInsights } from '@vercel/speed-insights'

vi.mock('@vercel/speed-insights', () => ({ injectSpeedInsights: vi.fn() }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
  vi.clearAllMocks()
})

async function load(prod = true, ssr = false, hostname = 'crrt.ai') {
  vi.stubEnv('PROD', prod)
  vi.stubEnv('SSR', ssr)
  vi.stubGlobal('location', ssr ? undefined : { hostname, origin: `https://${hostname}` })
  await import('./speed-insights')
}

it('starts production collection once per application entry', async () => {
  await load()
  await import('./speed-insights')
  expect(injectSpeedInsights).toHaveBeenCalledOnce()
  expect(injectSpeedInsights).toHaveBeenCalledWith(expect.objectContaining({ framework: 'react' }))
})

it.each([
  [false, false, 'crrt.ai'],
  [true, true, 'crrt.ai'],
  [true, false, 'localhost'],
  [true, false, '127.0.0.1'],
  [true, false, 'crrt-preview.vercel.app'],
] as const)('does not collect for prod=%s ssr=%s host=%s', async (prod, ssr, hostname) => {
  await load(prod, ssr, hostname)
  expect(injectSpeedInsights).not.toHaveBeenCalled()
})

it.each([
  ['https://crrt.ai/dashboard/login?invite=secret#access_token=private', 'https://crrt.ai/dashboard/login'],
  ['https://crrt.ai/resources#section', 'https://crrt.ai/resources'],
  ['https://crrt.ai/resources', 'https://crrt.ai/resources'],
])('redacts sensitive URL data from %s without mutating the event', async (url, safeUrl) => {
  await load()
  const beforeSend = vi.mocked(injectSpeedInsights).mock.calls[0][0]!.beforeSend!
  const event = { type: 'vital' as const, url, route: '/dashboard/login' }
  expect(beforeSend(event)).toEqual({ ...event, url: safeUrl })
  expect(event.url).toBe(url)
})

const KEY = '0b7e4c1e-0000-4000-8000-00000000abcd'

it.each([
  [`/dashboard/doc/${KEY}`, '/dashboard/doc/:key'],
  [`/dashboard/doc/${KEY}/login?code=secret`, '/dashboard/doc/:key'],
  [`/d/${KEY}`, '/d/:key'],
  [`/dashboard/doc%252F${KEY}`, '/dashboard/doc/:key'],
  ['/api/v1/recording-shares/secret', '/api/v1/recording-shares/:key'],
  ['/api/v1/recording-shares%252Fsecret', '/api/v1/recording-shares/:key'],
  ['/dashboard/recording%3Fcode%3Dsecret', '/dashboard/recording'],
  ['/dashboard/recording%23secret', '/dashboard/recording'],
  ['/dashboard/recording%253Fcode%253Dsecret', '/dashboard/recording'],
  ['/docs/install%2523secret', '/docs/install'],
])('cleans the page address and route %s', async (path, clean) => {
  await load()
  const beforeSend = vi.mocked(injectSpeedInsights).mock.calls[0][0]!.beforeSend!
  expect(beforeSend({ type: 'vital', url: `https://crrt.ai${path}`, route: path })).toEqual({ type: 'vital', url: `https://crrt.ai${clean}`, route: clean })
  // Some collectors report a path on its own.
  expect(beforeSend({ type: 'vital', url: path })).toEqual({ type: 'vital', url: clean })
})

it('reports only the site for other sites and for addresses it cannot read', async () => {
  await load()
  const beforeSend = vi.mocked(injectSpeedInsights).mock.calls[0][0]!.beforeSend!
  const cleaned = (url: string, route?: string) => beforeSend({ type: 'vital', url, route })
  expect(cleaned('https://customer.example/invite/secret')).toEqual({ type: 'vital', url: 'https://customer.example' })
  for (const url of ['https://crrt.ai/dashboard/recording%23secret%zz', 'https://[secret']) {
    expect(cleaned(url, '/d/%zz')).toEqual({ type: 'vital', url: 'https://crrt.ai', route: '' })
  }
})
