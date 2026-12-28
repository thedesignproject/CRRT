import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real popup talks to the real background here; only Chrome itself is faked.
const state = vi.hoisted(() => ({
  listener: undefined as unknown as (message: unknown, sender: unknown, respond: (response: unknown) => void) => boolean,
  command: undefined as unknown as (command: string) => void,
  stored: {} as Record<string, unknown>,
  tabs: [] as { id: number; windowId: number; url?: string }[],
  current: 7,
  toolbar: false,
  // Chrome refuses scripts here: always, or only once the page was checked.
  refuses: undefined as 'scripts' | 'files' | undefined,
  // Runs after the named step, to navigate the tab in the middle of an action.
  after: undefined as { step: 'check' | 'probe'; run: () => void } | undefined,
}))
const browser = vi.hoisted(() => {
  const event = () => ({ addListener: () => undefined, removeListener: () => undefined })
  const area = {
    get: async (key: string) => ({ [key]: state.stored[key] }),
    set: async (values: Record<string, unknown>) => { Object.assign(state.stored, values) },
    remove: async (key: string) => { delete state.stored[key] },
  }
  return {
    action: { openPopup: vi.fn(async () => { if (!state.toolbar) throw new Error('Browser window has no toolbar.') }) },
    commands: { onCommand: { addListener: (value: typeof state.command) => { state.command = value } } },
    windows: { create: vi.fn(), update: vi.fn() },
    tabs: {
      query: async () => state.tabs.filter((tab) => tab.id === state.current),
      get: async (id: number) => {
        const tab = state.tabs.find((tab) => tab.id === id)
        if (!tab) throw new Error(`No tab with id: ${id}`)
        if (state.after?.step === 'check') state.after.run()
        return tab
      },
      update: vi.fn(async (id: number) => { state.current = id }),
      onActivated: event(), onRemoved: event(), onUpdated: event(),
    },
    storage: { onChanged: event(), local: area, session: area },
    scripting: { executeScript: vi.fn(async ({ target, func }: { target: { tabId: number; documentIds?: string[] }; func?: () => unknown }) => {
      const url = state.tabs.find((tab) => tab.id === target.tabId)?.url
      if (state.refuses === 'scripts' || (state.refuses === 'files' && !func)) throw new Error('Cannot access contents of the page')
      if (!url || target.documentIds?.some((id) => id !== `document ${url}`)) throw new Error('No document with that id')
      if (func && state.after?.step === 'probe') state.after.run()
      return [{ result: func && new URL(url).origin, documentId: `document ${url}` }]
    }) },
    runtime: {
      getURL: (path: string) => `chrome-extension://extension-id${path}`,
      getContexts: async () => [],
      sendMessage: (message: unknown) => new Promise((resolve) => { state.listener(message, { url: `chrome-extension://extension-id/popup.html${location.search}`, ...(state.toolbar ? {} : { tab: { id: 12, windowId: 4 } }) }, resolve) }),
      onMessage: { addListener: (value: typeof state.listener) => { state.listener = value } },
    },
  }
})
vi.mock('wxt/browser', () => ({ browser }))
vi.mock('wxt/utils/define-background', () => ({ defineBackground: (main: unknown) => main }))
vi.mock('../lib/auth', () => ({
  createExtensionSupabase: () => 'client', signedInOwner: async () => 'owner',
  isAuthMessage: (message: { type?: string }) => message.type === 'auth:get',
  handleAuthMessage: async () => ({ email: 'u@example.test', accessToken: 'made-up', userId: 'owner' }),
}))
vi.mock('../lib/comments-api', () => ({ listExtensionProjects: async () => [] }))
vi.mock('../lib/local-workspace-panel', () => ({ LocalWorkspacePanel: () => null }))

const injected = () => browser.scripting.executeScript.mock.calls.map(([call]) => call as { target: unknown; files?: string[] }).filter((call) => call.files)
const visit = (url?: string) => { state.tabs = state.tabs.map((tab) => tab.id === 7 ? { ...tab, url } : tab) }

import background from '../entrypoints/background'

const originalPage = { id: 7, windowId: 2, url: 'https://example.com/checkout' }

beforeEach(async () => {
  vi.stubEnv('WXT_SUPABASE_URL', 'https://project.supabase.test')
  vi.stubEnv('WXT_DASHBOARD_URL', 'https://crrt.test/dashboard')
  vi.clearAllMocks()
  state.stored = {}
  state.tabs = [originalPage]
  state.current = 7
  state.after = undefined
  state.refuses = undefined
  vi.spyOn(window, 'close').mockImplementation(() => {})
  ;(background as unknown as () => void)()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); history.replaceState(null, '', '/') })

const kinds = ['toolbar popup', 'notice window'] as const

async function acceptIn(kind: typeof kinds[number]) {
  state.toolbar = kind === 'toolbar popup'
  state.command('start-recording')
  let search = ''
  if (state.toolbar) await vi.waitFor(() => expect(browser.action.openPopup).toHaveBeenCalledOnce())
  else {
    await vi.waitFor(() => expect(browser.windows.create).toHaveBeenCalledOnce())
    const url = new URL(browser.windows.create.mock.calls[0]![0].url)
    expect(url.pathname).toBe('/popup.html')
    search = url.search
    // Chrome gives the new window focus, so its own page is now the current tab.
    state.tabs.push({ id: 12, windowId: 4, url: url.href })
    state.current = 12
    browser.windows.create.mockClear()
  }
  history.replaceState(null, '', `/popup.html${search}`)
  document.body.innerHTML = '<div id="root"></div>'
  vi.resetModules()
  await act(async () => { await import('../entrypoints/popup/main') })
  fireEvent.click(await screen.findByRole('button', { name: /I understand/ }))
  const record = await screen.findByRole('button', { name: /Record.*Screen, voice and marks/ })
  await waitFor(() => expect(record).toBeEnabled())
  expect(screen.getByLabelText('Current feedback context')).toHaveTextContent('example.com')
}

const buttons = [['Record', /Record.*Screen, voice and marks/, 'record-overlay.js'], ['Start commenting', 'Start commenting', 'comment.js']] as const
const actions = kinds.flatMap((kind) => buttons.map(([label, name, file]) => ({ kind, label, name, file })))

async function expectNothingLeft(message: string) {
  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  // No recording session and no comment activation, only the accepted notice.
  expect(Object.keys(state.stored)).toEqual(['crrt:disclosure-version'])
  expect(browser.tabs.update).not.toHaveBeenCalled()
  expect(browser.windows.update).not.toHaveBeenCalled()
  expect(browser.windows.create).not.toHaveBeenCalled()
  expect(window.close).not.toHaveBeenCalled()
}

describe.each(actions)('$label in the $kind after the shortcut and the notice', ({ kind, label, name, file }) => {
  it.each(['https://example.com/checkout', 'https://example.com/cart'])('works on the page it shows, now at %s', async (url) => {
    await acceptIn(kind)
    visit(url)
    fireEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(window.close).toHaveBeenCalled())
    expect(injected()).toEqual([{ target: { tabId: 7, documentIds: [`document ${url}`] }, files: [file] }])
    if (label === 'Record') expect(state.stored['crrt:recording-session']).toMatchObject({ tabId: 7, snapshot: { status: 'setup', source: 'tab' } })
    else expect(state.stored['crrt:active-tab:7']).toMatchObject({ origin: 'https://example.com' })
    expect(browser.tabs.update).toHaveBeenCalledWith(7, { active: true })
    expect(browser.windows.update).toHaveBeenCalledWith(2, { focused: true })
    expect(browser.windows.create).not.toHaveBeenCalled()
  })

  it.each([
    ['before the click', () => visit('https://example.org/')],
    ['right after the tab was read', () => { state.after = { step: 'check', run: () => visit('https://example.org/') } }],
    ['right before the script was added', () => { state.after = { step: 'probe', run: () => visit('https://example.org/') } }],
  ])('leaves another site alone and says so: %s', async (_, move) => {
    await acceptIn(kind)
    move()
    fireEvent.click(screen.getByRole('button', { name }))
    await expectNothingLeft('This page has changed. Open CRRT from it again.')
  })

  it.each([
    ['its address is hidden', () => visit(undefined)],
    ['it refuses scripts', () => { state.refuses = 'scripts' }],
    ['it refuses the script itself', () => { state.refuses = 'files' }],
    ['it closes right after the tab was read', () => { state.after = { step: 'check', run: () => { state.tabs = state.tabs.filter((tab) => tab.id !== 7) } } }],
    ['it closes right before the script was added', () => { state.after = { step: 'probe', run: () => { state.tabs = state.tabs.filter((tab) => tab.id !== 7) } } }],
  ])('does not call the page changed when CRRT cannot reach it: %s', async (_, block) => {
    await acceptIn(kind)
    block()
    fireEvent.click(screen.getByRole('button', { name }))
    await expectNothingLeft('CRRT can’t access this page. Open CRRT from the page and try again.')
  })
})

it('opens the standalone recorder when the original page was closed meanwhile', async () => {
  await acceptIn('notice window')
  state.tabs = state.tabs.filter((tab) => tab.id !== 7)
  fireEvent.click(screen.getByRole('button', { name: buttons[0][1] }))
  await waitFor(() => expect(browser.windows.create).toHaveBeenCalledWith(expect.objectContaining({ url: 'chrome-extension://extension-id/record.html' })))
  expect(state.stored).not.toHaveProperty('crrt:recording-session')
  expect(browser.scripting.executeScript).not.toHaveBeenCalled()
  expect(browser.tabs.update).not.toHaveBeenCalled()
})
