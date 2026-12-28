import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real popup talks to the real background here; only Chrome itself is faked.
const state = vi.hoisted(() => ({
  listener: undefined as unknown as (message: unknown, sender: unknown, respond: (response: unknown) => void) => boolean,
  command: undefined as unknown as (command: string) => void,
  stored: {} as Record<string, unknown>,
  tabs: [] as { id: number; windowId: number; url?: string }[],
  current: 7,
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
    action: { openPopup: async () => { throw new Error('Browser window has no toolbar.') } },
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
      if (!url || target.documentIds?.some((id) => id !== `document ${url}`)) throw new Error('No document with that id')
      if (func && state.after?.step === 'probe') state.after.run()
      return [{ result: func && new URL(url).origin, documentId: `document ${url}` }]
    }) },
    runtime: {
      getURL: (path: string) => `chrome-extension://extension-id${path}`,
      getContexts: async () => [],
      sendMessage: (message: unknown) => new Promise((resolve) => { state.listener(message, { url: `chrome-extension://extension-id/popup.html${location.search}`, tab: { id: 12, windowId: 4 } }, resolve) }),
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
const visit = (url: string) => { state.tabs = state.tabs.map((tab) => tab.id === 7 ? { ...tab, url } : tab) }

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
  vi.spyOn(window, 'close').mockImplementation(() => {})
  ;(background as unknown as () => void)()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); history.replaceState(null, '', '/') })

async function acceptInFallbackWindow() {
  state.command('start-recording')
  await vi.waitFor(() => expect(browser.windows.create).toHaveBeenCalledOnce())
  const url = new URL(browser.windows.create.mock.calls[0]![0].url)
  expect(url.pathname).toBe('/popup.html')
  // Chrome gives the new window focus, so its own page is now the current tab.
  state.tabs.push({ id: 12, windowId: 4, url: url.href })
  state.current = 12
  browser.windows.create.mockClear()
  history.replaceState(null, '', `/popup.html${url.search}`)
  document.body.innerHTML = '<div id="root"></div>'
  vi.resetModules()
  await act(async () => { await import('../entrypoints/popup/main') })
  fireEvent.click(await screen.findByRole('button', { name: /I understand/ }))
  const record = await screen.findByRole('button', { name: /Record.*Screen, voice and marks/ })
  await waitFor(() => expect(record).toBeEnabled())
  return record
}

it('goes from the shortcut through the notice window to setup on the original page', async () => {
  const record = await acceptInFallbackWindow()
  expect(screen.getByLabelText('Current feedback context')).toHaveTextContent('example.com')
  fireEvent.click(record)
  await waitFor(() => expect(window.close).toHaveBeenCalled())
  expect(state.stored['crrt:recording-session']).toMatchObject({ tabId: 7, snapshot: { status: 'setup', source: 'tab' } })
  expect(injected()).toEqual([{ target: { tabId: 7, documentIds: ['document https://example.com/checkout'] }, files: ['record-overlay.js'] }])
  expect(browser.tabs.update).toHaveBeenCalledWith(7, { active: true })
  expect(browser.windows.update).toHaveBeenCalledWith(2, { focused: true })
  expect(browser.windows.create).not.toHaveBeenCalled()
})

it('starts commenting on the original page too', async () => {
  await acceptInFallbackWindow()
  fireEvent.click(screen.getByRole('button', { name: 'Start commenting' }))
  await waitFor(() => expect(window.close).toHaveBeenCalled())
  expect(injected()).toEqual([{ target: { tabId: 7, documentIds: ['document https://example.com/checkout'] }, files: ['comment.js'] }])
})

const buttons = [['Record', /Record.*Screen, voice and marks/, 'record-overlay.js'], ['Start commenting', 'Start commenting', 'comment.js']] as const

it.each(buttons)('%s follows the page to another path on the same site', async (_, name, file) => {
  await acceptInFallbackWindow()
  visit('https://example.com/cart')
  fireEvent.click(screen.getByRole('button', { name }))
  await waitFor(() => expect(window.close).toHaveBeenCalled())
  expect(injected()).toEqual([{ target: { tabId: 7, documentIds: ['document https://example.com/cart'] }, files: [file] }])
})

describe.each(buttons)('%s after the page moved to another site', (_, name) => {
  it.each([
    ['before the click', () => visit('https://example.org/')],
    ['where CRRT cannot go', () => visit('chrome://settings')],
    ['right after the tab was read', () => { state.after = { step: 'check', run: () => visit('https://example.org/') } }],
    ['right before the script was added', () => { state.after = { step: 'probe', run: () => visit('https://example.org/') } }],
    ['by closing right after the tab was read', () => { state.after = { step: 'check', run: () => { state.tabs = state.tabs.filter((tab) => tab.id !== 7) } } }],
  ])('leaves it alone and says so: %s', async (_, move) => {
    await acceptInFallbackWindow()
    move()
    fireEvent.click(screen.getByRole('button', { name }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This page has changed. Open CRRT from it again.')
    expect(Object.keys(state.stored)).toEqual(['crrt:disclosure-version'])
    expect(browser.tabs.update).not.toHaveBeenCalled()
    expect(browser.windows.update).not.toHaveBeenCalled()
    expect(browser.windows.create).not.toHaveBeenCalled()
    expect(window.close).not.toHaveBeenCalled()
  })
})

it('opens the standalone recorder when the original page was closed meanwhile', async () => {
  const record = await acceptInFallbackWindow()
  state.tabs = state.tabs.filter((tab) => tab.id !== 7)
  fireEvent.click(record)
  await waitFor(() => expect(browser.windows.create).toHaveBeenCalledWith(expect.objectContaining({ url: 'chrome-extension://extension-id/record.html' })))
  expect(state.stored).not.toHaveProperty('crrt:recording-session')
  expect(browser.scripting.executeScript).not.toHaveBeenCalled()
  expect(browser.tabs.update).not.toHaveBeenCalled()
})
