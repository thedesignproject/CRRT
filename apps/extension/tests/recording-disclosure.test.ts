import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  listener: undefined as unknown as (message: unknown, sender: unknown, respond: (response: unknown) => void) => boolean,
  command: undefined as unknown as (command: string) => void,
  session: {} as Record<string, any>,
}))
const browser = vi.hoisted(() => {
  const event = () => ({ addListener: vi.fn(), removeListener: vi.fn() })
  return {
    action: { openPopup: vi.fn() as ReturnType<typeof vi.fn> | undefined },
    windows: { create: vi.fn(), update: vi.fn(), remove: vi.fn() },
    tabCapture: { getMediaStreamId: vi.fn() },
    commands: { onCommand: { addListener: (value: typeof state.command) => { state.command = value } } },
    tabs: { query: vi.fn(), get: vi.fn(), sendMessage: vi.fn(), update: vi.fn(), onActivated: event(), onRemoved: event(), onUpdated: event() },
    storage: {
      onChanged: event(),
      local: { get: vi.fn() },
      session: {
        get: async (key: string) => ({ [key]: state.session[key] }),
        set: async (values: Record<string, unknown>) => { Object.assign(state.session, values) },
        remove: async (key: string) => { delete state.session[key] },
      },
    },
    scripting: { executeScript: vi.fn() },
    offscreen: { createDocument: vi.fn() },
    runtime: {
      id: 'extension-id', getURL: (path: string) => `chrome-extension://extension-id${path}`,
      sendMessage: vi.fn(), getContexts: vi.fn(),
      onMessage: { addListener: (value: typeof state.listener) => { state.listener = value } },
    },
  }
})
vi.mock('wxt/browser', () => ({ browser }))
vi.mock('wxt/utils/define-background', () => ({ defineBackground: (main: unknown) => main }))
vi.mock('../lib/auth', () => ({ createExtensionSupabase: () => 'client', handleAuthMessage: vi.fn(), isAuthMessage: () => false, signedInOwner: async () => 'owner' }))

import background from '../entrypoints/background'
import { EXTENSION_DISCLOSURE_KEY, EXTENSION_DISCLOSURE_VERSION } from '../lib/disclosure'

const sessionKey = 'crrt:recording-session'
const extensionPage = (page: string) => ({ url: `chrome-extension://extension-id/${page}.html`, tab: { id: 9, windowId: 3 } })
const surface = { url: 'https://example.com', tab: { id: 7 }, frameId: 0 }
const send = (message: unknown, sender: unknown) => new Promise<{ ok: boolean; error?: string }>((resolve) => { state.listener(message, sender, resolve as (response: unknown) => void) })
const session = (status: string) => {
  state.session[sessionKey] = { sessionId: 'one', ownerId: 'owner', tabId: 7, revision: 1, surfaceFrameId: 0, snapshot: { status, source: 'tab', cameraEnabled: true, microphoneEnabled: true, marks: [] } }
}
const surfaceCommand = (kind: string) => send({ type: 'record:surface-command', sessionId: 'one', command: { kind } }, surface)
const sentToRecorder = (type: string) => browser.runtime.sendMessage.mock.calls.filter(([message]) => message.type === type)
const streamed = () => expect(browser.tabCapture.getMediaStreamId).toHaveBeenCalledWith({ targetTabId: 7 })
const started = () => expect(sentToRecorder('record:offscreen-start')).toHaveLength(1)

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('WXT_SUPABASE_URL', 'https://project.supabase.test')
  state.session = {}
  browser.action.openPopup = vi.fn().mockResolvedValue(undefined)
  browser.windows.create.mockResolvedValue({})
  browser.windows.update.mockResolvedValue({})
  browser.tabCapture.getMediaStreamId.mockResolvedValue('stream-7')
  browser.tabs.query.mockResolvedValue([{ id: 7, url: 'https://example.com' }])
  browser.tabs.get.mockImplementation(async (id: number) => ({ id, windowId: 2, url: 'https://example.com', title: 'Example' }))
  browser.tabs.sendMessage.mockResolvedValue(undefined)
  browser.tabs.update.mockResolvedValue({})
  browser.runtime.sendMessage.mockResolvedValue({ ok: true, granted: true })
  browser.runtime.getContexts.mockResolvedValue([])
  ;(background as unknown as () => void)()
})

const refused: [string, () => void][] = [
  ['not accepted', () => browser.storage.local.get.mockResolvedValue({})],
  ['accepted for an old version', () => browser.storage.local.get.mockResolvedValue({ [EXTENSION_DISCLOSURE_KEY]: EXTENSION_DISCLOSURE_VERSION - 1 })],
  ['unreadable', () => browser.storage.local.get.mockRejectedValue(new Error('storage unavailable'))],
]
const accept = () => browser.storage.local.get.mockResolvedValue({ [EXTENSION_DISCLOSURE_KEY]: EXTENSION_DISCLOSURE_VERSION })

const routes: { name: string; prepare?: () => void; run: () => unknown; begun: () => void }[] = [
  { name: 'keyboard shortcut', run: () => state.command('start-recording'), begun: () => expect(state.session[sessionKey]).toMatchObject({ tabId: 7 }) },
  {
    name: 'keyboard shortcut without a web page', prepare: () => browser.tabs.query.mockResolvedValue([{ id: 9, url: 'chrome://newtab' }]),
    run: () => state.command('start-recording'), begun: () => expect(browser.windows.create).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('/record.html') })),
  },
  { name: 'popup', run: () => send({ type: 'record:open' }, { url: extensionPage('popup').url }), begun: () => expect(state.session[sessionKey]).toMatchObject({ tabId: 7 }) },
  {
    name: 'recordings page', prepare: () => browser.tabs.query.mockResolvedValue([{ id: 9, url: extensionPage('recordings').url }]),
    run: () => send({ type: 'record:open' }, extensionPage('recordings')), begun: () => expect(browser.windows.create).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('/record.html') })),
  },
  { name: 'in-page start', prepare: () => session('setup'), run: () => surfaceCommand('start'), begun: started },
  { name: 'device permission window', prepare: () => session('setup'), run: () => send({ type: 'record:permissions-ready', sessionId: 'one' }, extensionPage('record-permissions')), begun: started },
  { name: 'offscreen restart', prepare: () => session('countdown'), run: () => send({ type: 'record:offscreen-restart', target: 'background', sessionId: 'one', ownerId: 'owner' }, extensionPage('offscreen')), begun: started },
  { name: 'tab stream', run: () => send({ type: 'record:tab-stream', tabId: 7 }, extensionPage('record')), begun: streamed },
  { name: 'standalone window', run: () => send({ type: 'record:require-disclosure' }, extensionPage('record')), begun: () => undefined },
]

describe.each(routes)('recording from the $name', ({ prepare, run, begun }) => {
  it.each(refused)('shows the notice and starts nothing when it is %s', async (_, disclosure) => {
    disclosure()
    prepare?.()
    const before = structuredClone(state.session)
    const response = await run()
    if (response !== undefined) expect(response).toEqual({ ok: false, error: 'Review the CRRT privacy summary before recording' })
    await vi.waitFor(() => expect(browser.action.openPopup).toHaveBeenCalledOnce())
    // Let anything that would follow the notice run before checking that nothing did.
    await new Promise((resolve) => setTimeout(resolve))
    expect(state.session).toEqual(before)
    expect(browser.tabCapture.getMediaStreamId).not.toHaveBeenCalled()
    expect(browser.scripting.executeScript).not.toHaveBeenCalled()
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled()
    expect(browser.windows.create).not.toHaveBeenCalled()
  })

  it('works with no extra step once the notice is accepted', async () => {
    accept()
    prepare?.()
    const response = await run()
    if (response !== undefined) expect(response).toMatchObject({ ok: true })
    await vi.waitFor(begun)
    expect(browser.action.openPopup).not.toHaveBeenCalled()
  })
})

it.each([
  ['refuses', () => { browser.action.openPopup!.mockRejectedValue(new Error('Browser window has no toolbar.')) }],
  ['does not offer', () => { browser.action.openPopup = undefined }],
])('opens the notice in its own window when Chrome %s the toolbar popup', async (_, unavailable) => {
  browser.storage.local.get.mockResolvedValue({})
  unavailable()
  state.command('start-recording')
  await vi.waitFor(() => expect(browser.windows.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: 'chrome-extension://extension-id/popup.html?tab=7', type: 'popup' })))
  expect(state.session).toEqual({})
})

it.each([
  ['another web page', { id: 8, url: 'https://example.org' }, [[12, { url: 'chrome-extension://extension-id/popup.html?tab=8' }]]],
  ['the page it was opened from', { id: 7, url: 'https://example.com' }, []],
  ['a page without web access', { id: 9, url: 'chrome-extension://extension-id/record.html' }, []],
  ['the notice window itself', { id: 12, url: 'chrome-extension://extension-id/popup.html?tab=7' }, []],
])('reuses an open notice window when asked again from %s', async (_, tab, updates) => {
  browser.storage.local.get.mockResolvedValue({})
  browser.action.openPopup = undefined
  browser.tabs.query.mockResolvedValue([tab])
  browser.runtime.getContexts.mockResolvedValue([{ tabId: 9 }, { documentUrl: 'chrome-extension://extension-id/popup.html?tab=7', tabId: 12, windowId: 4 }])
  state.command('start-recording')
  await vi.waitFor(() => expect(browser.windows.update).toHaveBeenCalledWith(4, { focused: true }))
  expect(browser.tabs.update.mock.calls).toEqual(updates)
  expect(browser.windows.create).not.toHaveBeenCalled()
})

it('reports unexpected shortcut errors but not the expected notice', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  browser.storage.local.get.mockResolvedValue({})
  state.command('start-recording')
  await vi.waitFor(() => expect(browser.action.openPopup).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve))
  expect(log).not.toHaveBeenCalled()
  const failure = new Error('No window could be opened')
  browser.action.openPopup = undefined
  browser.windows.create.mockRejectedValue(failure)
  state.command('start-recording')
  await vi.waitFor(() => expect(log).toHaveBeenCalledExactlyOnceWith(failure))
  log.mockRestore()
})

it.each([
  ['the notice', () => state.command('start-recording')],
  ['sign-in', () => send({ type: 'auth:open-popup' }, extensionPage('record'))],
])('still opens a window for %s in a Chrome that cannot look for an open one', async (_, ask) => {
  browser.storage.local.get.mockResolvedValue({})
  browser.action.openPopup = undefined
  const getContexts = browser.runtime.getContexts
  browser.runtime.getContexts = undefined as unknown as typeof getContexts
  try {
    void ask()
    await vi.waitFor(() => expect(browser.windows.create).toHaveBeenCalledOnce())
  } finally { browser.runtime.getContexts = getContexts }
})

it('opens one window for overlapping requests and lets a failed one be retried', async () => {
  browser.storage.local.get.mockResolvedValue({})
  browser.action.openPopup = undefined
  const ask = () => Promise.all([
    send({ type: 'auth:open-popup' }, extensionPage('record')), send({ type: 'auth:open-popup' }, extensionPage('record')),
    send({ type: 'record:require-disclosure' }, extensionPage('record')),
  ])
  browser.windows.create.mockRejectedValueOnce(new Error('No window'))
  await expect(ask()).resolves.toEqual(Array(3).fill({ ok: false, error: 'No window' }))
  expect(browser.windows.create).toHaveBeenCalledOnce()
  await expect(ask()).resolves.toMatchObject([{ ok: true }, { ok: true }, { ok: false }])
  expect(browser.windows.create).toHaveBeenCalledTimes(2)
})

it.each(['record:open', 'comment:activate'])('accepts a chosen tab for %s from our own pages only', async (type) => {
  accept()
  browser.scripting.executeScript.mockResolvedValue([{ result: 'https://example.com', documentId: 'checked' }])
  const page = { tabId: 8, origin: 'https://example.com' }
  await expect(send({ type, page }, { ...surface, url: 'https://example.com' })).resolves.toEqual({ ok: true })
  expect(browser.scripting.executeScript).toHaveBeenLastCalledWith(expect.objectContaining({ target: { tabId: 7 } }))
  expect(browser.tabs.update).not.toHaveBeenCalled()
  state.session = {}
  await expect(send({ type, page }, extensionPage('popup'))).resolves.toEqual({ ok: true })
  expect(browser.scripting.executeScript).toHaveBeenLastCalledWith(expect.objectContaining({ target: { tabId: 8, documentIds: ['checked'] } }))
  expect(browser.tabs.update).toHaveBeenCalledWith(8, { active: true })
  expect(browser.windows.update).toHaveBeenCalledWith(2, { focused: true })
})

describe.each(refused)('a recording in progress when the notice is %s', (_, disclosure) => {
  beforeEach(() => { disclosure(); session('recording') })

  it('can be found, paused, finished and saved', async () => {
    await expect(send({ type: 'record:open' }, { url: extensionPage('popup').url })).resolves.toEqual({ ok: true })
    expect(browser.tabs.update).toHaveBeenCalledWith(7, { active: true })
    for (const kind of ['pause.toggle', 'finish']) {
      await expect(surfaceCommand(kind)).resolves.toEqual({ ok: true })
      expect(browser.runtime.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'record:offscreen-command', command: { kind } }))
    }
    await expect(send({ type: 'record:offscreen-finished', target: 'background', sessionId: 'one', recordingId: 'saved' }, extensionPage('offscreen'))).resolves.toEqual({ ok: true })
    expect(browser.windows.create).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('recording=saved') }))
    expect(browser.action.openPopup).not.toHaveBeenCalled()
  })

  it('can be discarded', async () => {
    await expect(surfaceCommand('cancel')).resolves.toEqual({ ok: true })
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-command', command: { kind: 'cancel' } }))
    expect(state.session).toEqual({})
  })

  it('is kept when a restart has to wait for the notice', async () => {
    await expect(surfaceCommand('restart')).resolves.toMatchObject({ ok: false })
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled()
    expect(state.session[sessionKey]).toMatchObject({ snapshot: { status: 'recording' } })
    expect(browser.action.openPopup).toHaveBeenCalledOnce()
  })

  it('can be synced and stopped by the standalone window', async () => {
    Object.assign(state.session[sessionKey], { controllerTabId: 9, controllerWindowId: 3 })
    await expect(send({ type: 'record:session-sync', sessionId: 'one', snapshot: { status: 'paused' } }, extensionPage('record'))).resolves.toMatchObject({ ok: true })
    await expect(send({ type: 'record:session-stop', sessionId: 'one' }, extensionPage('record'))).resolves.toEqual({ ok: true, data: true })
  })
})
