import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The real popup talks to the real background here; only Chrome itself is faked.
const state = vi.hoisted(() => ({
  listener: undefined as unknown as (message: unknown, sender: unknown, respond: (response: unknown) => void) => boolean,
  command: undefined as unknown as (command: string) => void,
  stored: {} as Record<string, unknown>,
  tabs: [] as { id: number; windowId: number; url?: string }[],
  current: 7,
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
      get: async (id: number) => state.tabs.find((tab) => tab.id === id) ?? Promise.reject(new Error(`No tab with id: ${id}`)),
      update: vi.fn(async (id: number) => { state.current = id }),
      onActivated: event(), onRemoved: event(), onUpdated: event(),
    },
    storage: { onChanged: event(), local: area, session: area },
    scripting: { executeScript: vi.fn() },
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

import background from '../entrypoints/background'

const originalPage = { id: 7, windowId: 2, url: 'https://example.com/checkout' }

beforeEach(async () => {
  vi.stubEnv('WXT_SUPABASE_URL', 'https://project.supabase.test')
  vi.stubEnv('WXT_DASHBOARD_URL', 'https://crrt.test/dashboard')
  vi.clearAllMocks()
  state.stored = {}
  state.tabs = [originalPage]
  state.current = 7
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
  expect(browser.scripting.executeScript).toHaveBeenCalledExactlyOnceWith({ target: { tabId: 7 }, files: ['record-overlay.js'] })
  expect(browser.tabs.update).toHaveBeenCalledWith(7, { active: true })
  expect(browser.windows.update).toHaveBeenCalledWith(2, { focused: true })
  expect(browser.windows.create).not.toHaveBeenCalled()
})

it('starts commenting on the original page too', async () => {
  await acceptInFallbackWindow()
  fireEvent.click(screen.getByRole('button', { name: 'Start commenting' }))
  await waitFor(() => expect(window.close).toHaveBeenCalled())
  expect(browser.scripting.executeScript).toHaveBeenCalledExactlyOnceWith({ target: { tabId: 7 }, files: ['comment.js'] })
})

it.each([
  ['closed', () => { state.tabs = state.tabs.filter((tab) => tab.id !== 7) }],
  ['left for a page CRRT cannot use', () => { state.tabs = state.tabs.map((tab) => tab.id === 7 ? { ...tab, url: 'chrome://settings' } : tab) }],
  ['left for a page CRRT cannot see', () => { state.tabs = state.tabs.map((tab) => tab.id === 7 ? { ...tab, url: undefined } : tab) }],
])('opens the standalone recorder when the original page was %s meanwhile', async (_, change) => {
  const record = await acceptInFallbackWindow()
  change()
  fireEvent.click(record)
  await waitFor(() => expect(browser.windows.create).toHaveBeenCalledWith(expect.objectContaining({ url: 'chrome-extension://extension-id/record.html' })))
  expect(state.stored).not.toHaveProperty('crrt:recording-session')
  expect(browser.scripting.executeScript).not.toHaveBeenCalled()
  expect(browser.tabs.update).not.toHaveBeenCalled()
})
