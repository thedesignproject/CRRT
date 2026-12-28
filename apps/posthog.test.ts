import { afterEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn(), identify: vi.fn(), reset: vi.fn(), logger: { info: vi.fn() } }))
const init = sdk.init

const KEY = '0b7e4c1e-0000-4000-8000-00000000abcd'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
  vi.clearAllMocks()
})

async function load(mode = 'production', ssr = false, key = 'test-public-key', host = 'https://us.i.posthog.com') {
  vi.doMock('posthog-js', () => ({ default: sdk }))
  vi.stubEnv('MODE', mode)
  vi.stubEnv('SSR', ssr)
  vi.stubEnv('VITE_POSTHOG_KEY', key)
  vi.stubEnv('VITE_POSTHOG_HOST', host)
  vi.stubGlobal('location', { origin: 'https://crrt.ai' })
  const module = await import('./posthog')
  await module.postHogReady
  return module
}

describe('PostHog browser initialization', () => {
  it('redacts top-level identify attribution while preserving the event envelope', async () => {
    await load()
    const beforeSend = init.mock.calls[0][1].before_send
    const timestamp = new Date('2026-11-03T00:00:00Z')
    const event = {
      event: '$identify', uuid: 'event-id', timestamp,
      properties: { distinct_id: 'user-1', $current_url: 'https://crrt.ai/dashboard?invite=project#secret' },
      $set: { email: 'user@example.com', $referrer: 'https://crrt.ai/?email=guest@example.com' },
      $set_once: {
        $initial_current_url: 'https://crrt.ai/dashboard/login?invite=project&email=guest%40example.com#secret',
        $current_url: 'https://crrt.ai/dashboard?invite=project#secret',
      },
    }
    expect(beforeSend(event)).toEqual({
      event: '$identify', uuid: 'event-id', timestamp,
      properties: { distinct_id: 'user-1', $current_url: 'https://crrt.ai/dashboard' },
      $set: { email: 'user@example.com', $referrer: 'https://crrt.ai/' },
      $set_once: {
        $initial_current_url: 'https://crrt.ai/dashboard/login',
        $current_url: 'https://crrt.ai/dashboard',
      },
    })
    expect(event.timestamp).toBe(timestamp)
  })
  it('redacts query strings and fragments from page, referrer, identity and nested link URLs', async () => {
    await load()
    const beforeSend = init.mock.calls[0][1].before_send
    const event = { properties: {
      $current_url: 'https://crrt.ai/dashboard/login?invite=project&email=guest@example.com#secret',
      $referrer: 'https://crrt.ai/?email=guest@example.com',
      $set_once: { $initial_current_url: 'https://crrt.ai/#access_token=secret' },
      $elements: [{ attr__href: '/dashboard/?invite=project#secret' }],
      $elements_chain: 'a[href="https://storage.example/screenshot?token=secret"]',
      $el_text: 'Private feedback body',
      $pathname: '/dashboard/login',
      count: 1,
      empty: null,
      url_count: 2,
    } }
    expect(beforeSend(event)).toEqual({ properties: {
      $current_url: 'https://crrt.ai/dashboard/login',
      $referrer: 'https://crrt.ai/',
      $set_once: { $initial_current_url: 'https://crrt.ai/' },
      $elements: [{ attr__href: '/dashboard/' }],
      $pathname: '/dashboard/login', count: 1, empty: null, url_count: 2,
    } })
    expect(beforeSend(null)).toBeNull()
    expect(beforeSend({ event: '$autocapture', properties: { $el_text: 'Private feedback' } })).toBeNull()
  })
  /** Sends an event the way the SDK does and returns the properties PostHog would receive. */
  async function sent(properties: Record<string, unknown>) {
    await load()
    return init.mock.calls[0][1].before_send({ event: '$pageview', properties }).properties
  }

  it.each([
    [`/dashboard/doc/${KEY}`, '/dashboard/doc/:key'],
    [`/dashboard/DOC/${KEY}/login?code=secret`, '/dashboard/DOC/:key'],
    [`/d/${KEY}`, '/d/:key'],
    [`/dashboard/doc%2F${KEY}`, '/dashboard/doc/:key'],
    [`/dashboard/doc%252F${KEY}`, '/dashboard/doc/:key'],
    ['/dashboard/recording%3Fcode%3Dsecret', '/dashboard/recording'],
    ['/dashboard/recording%23secret', '/dashboard/recording'],
    ['/dashboard/recording%253Fcode%253Dsecret', '/dashboard/recording'],
    ['/dashboard/recording%252523secret', '/dashboard/recording'],
    ['/docs/install%3Fcode%3Dsecret', '/docs/install'],
  ])('cleans %s in every address field', async (path, clean) => {
    const url = `https://crrt.ai${path}`
    const cleanUrl = `https://crrt.ai${clean}`
    const urls = (value: string) => ({
      $current_url: value, $referrer: value, $session_entry_url: value, $session_entry_referrer: value, $external_click_url: value,
      $web_vitals_LCP_event: { $current_url: value, navigationURL: value, attribution: { url: value } },
      $exception_list: [{ stacktrace: { frames: [{ filename: value, lineno: 1 }] } }],
      $heatmap_data: { [value]: [{ x: 1, y: 2 }] },
    })
    const paths = (value: string) => ({ $pathname: value, $session_entry_pathname: value, $prev_pageview_pathname: value, $elements: [{ attr__href: value }] })
    const initial = (value: string, pathname: string) => ({ $initial_current_url: value, $initial_referrer: value, $initial_pathname: pathname, $pathname: pathname })
    await load()
    expect(init.mock.calls[0][1].before_send({
      event: '$pageleave', properties: { ...urls(url), ...paths(path) }, $set: initial(url, path), $set_once: initial(url, path),
    })).toEqual({
      event: '$pageleave', properties: { ...urls(cleanUrl), ...paths(clean) }, $set: initial(cleanUrl, clean), $set_once: initial(cleanUrl, clean),
    })
  })

  it('keeps ordinary pages and other values readable next to a cleaned address', async () => {
    const ordinary = {
      $current_url: 'https://crrt.ai/dashboard/documents', $pathname: '/docs/install', $prev_pageview_pathname: '/', $session_entry_pathname: `/dashboard/audits/${KEY}`,
      $initial_referrer: '$direct', $referring_domain: 'news.example.com', $session_entry_url: '', $raw_user_agent: 'Mozilla/5.0 (X11) Chrome/140.0', $timezone: 'America/New_York',
      utm_source: 'spring_launch-2026', title: 'Feedback and/or review',
    }
    expect(await sent({ ...ordinary, $referrer: `https://crrt.ai/d/${KEY}` })).toEqual({ ...ordinary, $referrer: 'https://crrt.ai/d/:key' })
  })

  it('reports only which other site an address belongs to', async () => {
    expect(await sent({
      $referrer: 'https://customer.example/invite/secret?sig=secret', $session_entry_referrer: 'android-app://com.example.mail/secret',
      attr__href: '//customer.example/invite/secret', $external_click_url: 'mailto:guest@example.com',
    })).toEqual({
      $referrer: 'https://customer.example', $session_entry_referrer: 'android-app://com.example.mail',
      attr__href: 'https://customer.example', $external_click_url: '',
    })
  })

  it('drops addresses it cannot read and still sends the event', async () => {
    expect(await sent({
      $current_url: 'https://crrt.ai/dashboard/recording%23secret%zz', $referrer: 'https://[secret', $pathname: '/dashboard/recording%3Fsecret%', count: 1,
    })).toEqual({ $current_url: '', $referrer: '', $pathname: '', count: 1 })
  })

  it('cleans addresses inside error messages and SDK warnings', async () => {
    expect(await sent({
      $exception_list: [{ value: `Expected JSON from /api/v1/documents/${KEY}?token=secret but got: nothing` }, { value: `Cannot open "https://crrt.ai/d/${KEY}" (/docs/install?code=secret now)` }],
      $$client_ingestion_warning_message: `rate limited, triggered on https://crrt.ai/dashboard/doc/${KEY}, session 1`,
    })).toEqual({
      $exception_list: [{ value: 'Expected JSON from /api/v1/documents/:key but got: nothing' }, { value: 'Cannot open "https://crrt.ai/d/:key" (/docs/install now)' }],
      $$client_ingestion_warning_message: 'rate limited, triggered on https://crrt.ai/dashboard/doc/:key session 1',
    })
  })

  const PLAYBACK = 'FAKEPLAYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX'
  const addresses = [
    `/dashboard/doc/${KEY}?code=FAKECODE`, `https://crrt.ai/d/${KEY}`, `doc/${KEY}`, `\\/dashboard\\/doc\\/${KEY}`,
    `/api/v1/recording-shares/${PLAYBACK}`, `https://crrt.ai/api/v1/recording-shares/${PLAYBACK}`,
  ].flatMap(address => [address, encodeURIComponent(address), encodeURIComponent(encodeURIComponent(address))])

  it.each(['Route=', 'Route:', 'a,', '[', '{', '(', '|', ';', '&next=', 'link%3D'])('leaves no key anywhere in an event with addresses after %s', async before => {
    await load()
    for (const address of addresses) {
      const text = `${before}${address}`
      const campaign = { utm_campaign: text, utm_content: text, $session_entry_utm_campaign: text, $initial_utm_content: text, $initial_gclid: text }
      const event = init.mock.calls[0][1].before_send({
        event: '$identify', properties: { ...campaign, title: text, $exception_list: [{ value: `Failed at ${text} twice`, stacktrace: { frames: [{ filename: text }] } }] }, $set: campaign, $set_once: campaign,
      })
      expect(JSON.stringify(event), text).not.toMatch(new RegExp(`${KEY}|FAKE`))
      expect(event.properties.$exception_list[0].value).toMatch(/^Failed at .* twice$/)
      expect(event.$set_once).toEqual({ utm_campaign: '', utm_content: '', $session_entry_utm_campaign: '', $initial_utm_content: '', $initial_gclid: '' })
    }
  })

  it.each([
    `/api/v1/recording-shares/${PLAYBACK}`, `/api/v1/recording-shares%2F${PLAYBACK}`, `/api/v1/recording-shares%252F${PLAYBACK}`,
  ])('hides the key in %s', async path => {
    const clean = '/api/v1/recording-shares/:key'
    expect(await sent({ $pathname: path, $current_url: `https://crrt.ai${path}`, $exception_list: [{ value: `Failed to load ${path}` }] }))
      .toEqual({ $pathname: clean, $current_url: `https://crrt.ai${clean}`, $exception_list: [{ value: `Failed to load ${clean}` }] })
  })

  it('keeps plain campaign tags and drops values that could hold an address', async () => {
    const plain = { utm_source: 'launch', utm_campaign: 'spring_launch-2026', $initial_utm_term: 'Visual feedback, 50% off', $session_entry_gclid: 'Cj0KCQ-abc_123', utm_id: null }
    expect(await sent({ ...plain, utm_content: 'code=secret', $initial_utm_content: '%23secret', ph_keyword: 'https://crrt.ai/docs' }))
      .toEqual({ ...plain, utm_content: '', $initial_utm_content: '', ph_keyword: '' })
  })

  it('keeps ordinary messages readable', async () => {
    const messages = [
      'Invalid regular expression: /[a-z]?(/: Unterminated group', 'Use /? for help', 'Open / Cancel', 'foo/bar and 50% off',
      'at fn (https://crrt.ai/assets/app.js:1:42)', 'Mozilla/5.0 (X11) AppleWebKit/537.36', 'America/New_York',
    ]
    expect(await sent({ messages })).toEqual({ messages })
  })

  it('drops a word that holds an address it cannot decode', async () => {
    expect(await sent({ message: 'Failed at link=%2Fd%2Fsecret%zz twice' })).toEqual({ message: 'Failed at  twice' })
  })

  it('keeps off the features that send addresses without before_send', async () => {
    await load()
    const config = init.mock.calls[0][1]
    expect(config).toMatchObject({ advanced_disable_feature_flags: true, disable_session_recording: true, disable_conversations: true })
    expect(config.logs.beforeSend({ body: 'text' })).toBeNull()
  })

  it('initializes once with the configured ingestion host and error capture', async () => {
    expect((await load()).isPostHogConfigured).toBe(true)
    await import('./posthog')
    expect(init).toHaveBeenCalledTimes(1)
    expect(init).toHaveBeenCalledWith('test-public-key', expect.objectContaining({
      api_host: 'https://us.i.posthog.com',
      autocapture: false,
      capture_exceptions: { capture_unhandled_errors: true, capture_unhandled_rejections: true, capture_console_errors: false },
    }))
  })
  it.each([
    ['test', false, 'key', 'https://us.i.posthog.com'],
    ['production', true, 'key', 'https://us.i.posthog.com'],
    ['development', false, 'key', 'https://us.i.posthog.com'],
    ['production', false, '', 'https://us.i.posthog.com'],
    ['production', false, 'key', ''],
  ] as const)('stays disabled for mode=%s ssr=%s key=%s host=%s', async (mode, ssr, key, host) => {
    expect((await load(mode, ssr, key, host)).isPostHogConfigured).toBe(false)
    expect(init).not.toHaveBeenCalled()
  })
})

it('keeps product actions working when analytics fails', async () => {
  const { default: analytics } = await load()
  sdk.capture.mockImplementationOnce(() => { throw new Error('SDK unavailable') })
  expect(() => analytics.capture('project_created')).not.toThrow()
  analytics.identify('user-1')
  analytics.reset()
  expect(sdk.identify).toHaveBeenCalledWith('user-1')
  expect(sdk.reset).toHaveBeenCalledOnce()
  expect(sdk.logger.info).not.toHaveBeenCalled()
})

it('does not send product events when disabled', async () => {
  const { default: analytics } = await load('test')
  analytics.capture('project_created')
  analytics.identify('user-1')
  analytics.reset()
  expect(sdk.capture).not.toHaveBeenCalled()
  expect(sdk.identify).not.toHaveBeenCalled()
  expect(sdk.reset).not.toHaveBeenCalled()
  expect(sdk.logger.info).not.toHaveBeenCalled()
})

it('disables analytics if SDK initialization fails', async () => {
  sdk.init.mockImplementationOnce(() => { throw new Error('init failed') })
  const { default: analytics, isPostHogConfigured } = await load()
  expect(isPostHogConfigured).toBe(false)
  analytics.capture('project_created')
  expect(sdk.capture).not.toHaveBeenCalled()
})


it('preserves identity and event order while the SDK downloads, including failed calls', async () => {
  let release!: (module: { default: typeof sdk }) => void
  let downloading!: () => void
  const started = new Promise<void>(resolve => { downloading = resolve })
  vi.doMock('posthog-js', () => new Promise(resolve => { release = resolve; downloading() }))
  vi.stubEnv('MODE', 'production')
  vi.stubEnv('SSR', false)
  vi.stubEnv('VITE_POSTHOG_KEY', 'test-public-key')
  vi.stubEnv('VITE_POSTHOG_HOST', 'https://us.i.posthog.com')
  const module = await import('./posthog')
  const calls: string[] = []
  sdk.identify.mockImplementationOnce(() => { calls.push('identify') })
  sdk.capture.mockImplementationOnce(() => { throw new Error('capture failed') })
  sdk.reset.mockImplementationOnce(() => { calls.push('reset') })
  module.default.identify('user-1')
  module.default.capture('project_created')
  module.default.reset()
  expect(sdk.identify).not.toHaveBeenCalled()
  await started
  release({ default: sdk })
  await module.postHogReady
  expect(calls).toEqual(['identify', 'reset'])
  expect(sdk.capture).toHaveBeenCalledWith('project_created')
})

it('disables analytics and drops queued actions when downloading fails', async () => {
  let reject!: (error: Error) => void
  let downloading!: () => void
  const started = new Promise<void>(resolve => { downloading = resolve })
  vi.doMock('posthog-js', () => new Promise((_resolve, fail) => { reject = fail; downloading() }))
  vi.stubEnv('MODE', 'production')
  vi.stubEnv('SSR', false)
  vi.stubEnv('VITE_POSTHOG_KEY', 'test-public-key')
  vi.stubEnv('VITE_POSTHOG_HOST', 'https://us.i.posthog.com')
  const module = await import('./posthog')
  module.default.identify('user-1')
  await started
  reject(new Error('network failed'))
  await module.postHogReady
  expect(module.isPostHogConfigured).toBe(false)
  module.default.capture('project_created')
  expect(sdk.identify).not.toHaveBeenCalled()
  expect(sdk.capture).not.toHaveBeenCalled()
})
