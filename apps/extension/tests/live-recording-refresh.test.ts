import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The real worker, recorder and sign-in library; Chrome, the network and the media are made up.
const h = vi.hoisted(() => ({
  messages: [] as any[], watchers: [] as any[], session: {} as any, local: {} as any,
  capture: undefined as any, saved: [] as any[],
}))
vi.mock('wxt/browser', () => {
  const on = { addListener: () => {}, removeListener: () => {} }
  const area = (name: 'session' | 'local') => ({
    get: async (key: string) => ({ [key]: h[name][key] }),
    set: async (values: any) => { for (const [key, newValue] of Object.entries(values)) { const oldValue = h[name][key]; h[name][key] = newValue; h.watchers.forEach(changed => changed({ [key]: { oldValue, newValue } }, name)) } },
    remove: async (key: string) => { const oldValue = h[name][key]; delete h[name][key]; h.watchers.forEach(changed => changed({ [key]: { oldValue } }, name)) },
  })
  return { browser: {
    runtime: {
      id: 'ext', getURL: (path: string) => `chrome-extension://ext${path}`, getContexts: async () => [],
      onMessage: { addListener: (listener: any) => h.messages.push(listener) },
      sendMessage: (message: any) => new Promise((resolve) => {
        if (h.messages[message.target === 'offscreen' ? 1 : 0](message, { url: 'chrome-extension://ext/offscreen.html' }, resolve) !== true) resolve(undefined)
      }),
    },
    storage: { session: area('session'), local: area('local'), onChanged: { addListener: (listener: any) => h.watchers.push(listener) } },
    tabs: { get: async (id: number) => ({ id, windowId: 1, url: 'https://example.com', title: 'Example' }), query: async () => [{ id: 7, url: 'https://example.com' }],
      sendMessage: async () => undefined, onActivated: on, onUpdated: on, onRemoved: on },
    windows: { create: async () => ({}) }, scripting: { executeScript: async () => [] }, commands: { onCommand: on },
    tabCapture: { getMediaStreamId: async () => 'stream' }, offscreen: { createDocument: async () => undefined },
  } }
})
vi.mock('wxt/utils/define-background', () => ({ defineBackground: (main: any) => main }))
vi.mock('../lib/disclosure', () => ({ hasAcceptedDisclosure: async () => true }))
vi.mock('../lib/recording-permissions', () => ({ hasRecordingPermissions: async () => true }))
vi.mock('../lib/recording-store', () => ({ saveLocalRecording: async (recording: any) => { h.saved.push(recording) } }))
vi.mock('../lib/recording-capture', () => ({ startRecordingCapture: async () => h.capture }))

const AUTH = 'sb-project-auth-token'
const signedIn = (expires_at: number) => JSON.stringify({ access_token: 'token', refresh_token: 'refresh', token_type: 'bearer', expires_in: 3600, expires_at, user: { id: 'owner', email: 'o@example.test' } })
const fromPage = (message: any) => new Promise<any>(resolve => h.messages[0](message, { url: 'https://example.com', tab: { id: 7 }, frameId: 0 }, resolve))
const recording = () => h.session['crrt:recording-session']
const command = (kind: string) => fromPage({ type: 'record:surface-command', sessionId: recording()?.sessionId, command: { kind } })

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  vi.stubEnv('WXT_SUPABASE_URL', 'https://project.supabase.co')
  vi.stubEnv('WXT_SUPABASE_ANON_KEY', 'anon')
  h.local[AUTH] = signedIn(2_000_000_000)
  h.capture = { screenStream: { getVideoTracks: () => [new EventTarget()] }, pause: vi.fn(), resume: vi.fn(), stop: vi.fn(async () => ({ screenBlob: new Blob(['video']) })) }
  ;((await import('../entrypoints/background')).default as any)()
  await import('../entrypoints/offscreen/main')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('keeps a live recording when the sign-in server times out during a refresh', async () => {
  const request = vi.fn(async () => new Response('{}', { status: 408 }))
  vi.stubGlobal('fetch', request)
  await fromPage({ type: 'record:open' })
  await fromPage({ type: 'record:surface-ready', sessionId: recording().sessionId })
  expect(await command('start')).toEqual({ ok: true })
  await vi.advanceTimersByTimeAsync(4_000)
  expect(recording().snapshot.status).toBe('recording')

  h.local[AUTH] = signedIn(1)
  let answer: any
  void fromPage({ type: 'auth:get' }).then(value => { answer = value })
  for (let i = 0; !answer && i < 20; i++) await vi.advanceTimersByTimeAsync(5_000)
  expect(request).toHaveBeenCalled()
  expect(answer).toMatchObject({ ok: false })
  expect(recording()?.snapshot.status).toBe('recording')
  expect(h.capture.stop).not.toHaveBeenCalled()

  h.local[AUTH] = signedIn(2_000_000_000)
  expect(await command('finish')).toEqual({ ok: true })
  expect(h.saved).toEqual([expect.objectContaining({ ownerId: 'owner' })])
})
