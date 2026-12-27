import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ sendMessage: vi.fn(), listRecordings: vi.fn(), cloudList: vi.fn() }))
const messages = vi.hoisted(() => new Set<(message: { type: string }) => void>())
const roots = vi.hoisted(() => [] as { unmount: () => void }[])

vi.mock('react-dom/client', async importOriginal => {
  const actual = await importOriginal<typeof import('react-dom/client')>()
  return { ...actual, createRoot: (...args: Parameters<typeof actual.createRoot>) => {
    const root = actual.createRoot(...args)
    roots.push(root)
    return root
  } }
})

afterEach(async () => {
  await act(async () => { for (const root of roots.splice(0)) root.unmount() })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
const authStorage = vi.hoisted(() => ({
  listeners: new Set<(changes: Record<string, unknown>, area: string) => void>(),
  session: vi.fn(),
}))
vi.hoisted(() => vi.stubEnv('WXT_SUPABASE_URL', 'https://project.supabase.test'))
vi.mock('../../lib/comments-api', () => ({ extensionSession: authStorage.session }))

vi.mock('wxt/browser', () => ({ browser: { storage: { onChanged: {
    addListener: (listener: (changes: Record<string, unknown>, area: string) => void) => authStorage.listeners.add(listener),
    removeListener: (listener: (changes: Record<string, unknown>, area: string) => void) => authStorage.listeners.delete(listener),
  } }, runtime: {
  sendMessage: mocks.sendMessage,
  onMessage: {
    addListener: (listener: (message: { type: string }) => void) => messages.add(listener),
    removeListener: (listener: (message: { type: string }) => void) => messages.delete(listener),
  },
  getURL: (path: string) => `chrome-extension://test${path}`,
} } }))
vi.mock('../../lib/recording-cloud', () => ({ ownerRecordRequest: mocks.cloudList }))
vi.mock('../../lib/recording-store', () => ({ listLocalRecordings: mocks.listRecordings }))

beforeEach(() => {
  vi.resetModules(); vi.resetAllMocks()
  messages.clear()
  authStorage.listeners.clear()
  authStorage.session.mockReset().mockResolvedValue({ userId: 'owner', accessToken: 'owner-token', email: 'owner@example.test' })
  vi.stubEnv('WXT_SUPABASE_URL', 'https://project.supabase.test')
  document.body.innerHTML = '<div id="root"></div>'
  mocks.listRecordings.mockResolvedValue([])
  mocks.cloudList.mockResolvedValue({ recordings: [], next: null })
  vi.stubEnv('WXT_DASHBOARD_URL', 'http://127.0.0.1:5177/dashboard/')
  mocks.sendMessage.mockResolvedValue({ ok: true })
})

it('renders the real library and launches a new capture', async () => {
  await import('./main')
  expect(await screen.findByRole('heading', { name: 'Recordings' })).toBeInTheDocument()
  expect(screen.queryByText('Checkout: pay button barely readable')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /New recording/ }))
  expect(mocks.sendMessage).toHaveBeenCalledWith({ type: 'record:open' })
})

it('deletes uploaded recordings through the authenticated owner API', async () => {
  vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
  mocks.cloudList.mockResolvedValueOnce({ recordings: [{ id: 'cloud', title: 'Uploaded capture', state: 'ready', markCount: 1 }], next: null })
  await import('./main')
  fireEvent.click(await screen.findByRole('button', { name: 'Delete Uploaded capture' }))
  expect(mocks.cloudList).toHaveBeenCalledWith('recordings/cloud', undefined, 'DELETE', 'owner')
  expect(await screen.findByRole('status')).toHaveTextContent('Recording deleted')
})

it('links uploaded captures to the owner player and paginates the server library', async () => {
  mocks.cloudList.mockResolvedValueOnce({ recordings: [{ id: 'cloud', title: 'Uploaded capture', state: 'ready', markCount: 1 }], next: 'cloud' }).mockResolvedValueOnce({ recordings: [], next: null })
  await import('./main')
  expect(await screen.findByRole('link', { name: /Uploaded capture/ })).toHaveAttribute('href', 'http://127.0.0.1:5177/dashboard/recording?id=cloud')
  fireEvent.click(screen.getByRole('button', { name: 'Load more recordings' }))
  expect(mocks.cloudList).toHaveBeenCalledWith('recordings?before=cloud', undefined, undefined, 'owner')
})

it('shows local captures in All and Mine but not client filters', async () => {
  mocks.listRecordings.mockResolvedValue([{
    id: 'local', title: 'Local checkout', source: 'tab', status: 'ready', durationMs: 8_000,
    createdAt: '2026-10-24T00:00:00Z', authorName: 'Tomás', marks: [{ id: 'pin', type: 'pin', atMs: 2_000, points: [{ x: 10, y: 10 }], pinNumber: 1 }], transcript: [],
    transcriptionStatus: 'failed',
    thumbnailDataUrl: 'data:image/jpeg;base64,eA==',
  }, {
    id: 'plain', title: 'Plain capture', source: 'screen', status: 'ready', durationMs: 1_000,
    createdAt: '2026-10-23T00:00:00Z', authorName: 'Tomás', marks: [], transcript: [],
    transcriptionStatus: 'processing',
  }, {
    id: 'ready', title: 'Ready capture', source: 'window', status: 'ready', durationMs: 2_000,
    createdAt: '2026-10-22T00:00:00Z', authorName: 'Tomás', marks: [], transcript: [],
    transcriptionStatus: 'ready',
  }])
  await import('./main')
  expect(await screen.findByText('Local checkout')).toBeInTheDocument()
  expect(screen.getByText('Transcript failed')).toBeInTheDocument()
  expect(screen.getByText('Transcribing')).toBeInTheDocument()
  expect(screen.getByText('Ready')).toBeInTheDocument()

})

it.each([{ ok: false, error: 'Open failed' }, { ok: false }, undefined, 'rejected'])('shows launcher failures instead of ignoring them: %j', async (failure) => {
  await import('./main')
  await screen.findByRole('heading', { name: 'Recordings' })
  if (failure === 'rejected') mocks.sendMessage.mockRejectedValueOnce('worker disconnected')
  else mocks.sendMessage.mockResolvedValueOnce(failure)
  fireEvent.click(screen.getByRole('button', { name: /New recording/ }))
  expect(await screen.findByRole('alert')).toHaveTextContent(failure && typeof failure === 'object' && 'error' in failure ? 'Open failed' : 'Could not open the recorder')
})

function authChanged(oldId: string | undefined, newId: string | undefined) {
  const session = (id: string | undefined) => id && JSON.stringify({ user: { id } })
  for (const listener of authStorage.listeners) {
    listener({ 'sb-project-auth-token': { oldValue: session(oldId), newValue: session(newId) } }, 'local')
  }
}

it('withholds the library until signed in and loads the newly verified owner after hosted sign-in', async () => {
  authStorage.session.mockResolvedValue(null)
  await import('./main')
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in to CRRT' }))
  expect(mocks.sendMessage).toHaveBeenCalledWith({ type: 'auth:open-popup' })
  expect(mocks.listRecordings).not.toHaveBeenCalled()
  expect(mocks.cloudList).not.toHaveBeenCalled()

  authStorage.session.mockRejectedValueOnce(new Error('Sign-in still being verified'))
  await act(async () => authChanged(undefined, 'next'))
  expect(screen.getByRole('button', { name: 'Sign in to CRRT' })).toBeInTheDocument()
  authStorage.session.mockResolvedValue({ userId: 'next' })
  await act(async () => { for (const message of messages) message({ type: 'auth:session-ready' }) })
  expect(screen.getByRole('button', { name: /New recording/ })).toBeInTheDocument()
  expect(mocks.listRecordings).toHaveBeenCalledWith('next')
  expect(mocks.cloudList).toHaveBeenCalledWith('recordings', undefined, undefined, 'next')

  authStorage.session.mockClear()
  await act(async () => {
    for (const message of messages) {
      message({ type: 'unrelated' })
      message({ type: 'auth:session-ready' })
    }
    for (const listener of authStorage.listeners) {
      listener({ 'sb-project-auth-token': { oldValue: '{invalid', newValue: undefined } }, 'local')
      listener({}, 'local')
      listener({ 'sb-project-auth-token': { oldValue: JSON.stringify({ user: { id: 'next' } }) } }, 'sync')
    }
    authChanged('next', 'next')
  })
  expect(authStorage.session).not.toHaveBeenCalled()
})

it('hides the previous owner’s loaded and pending recordings when switching accounts', async () => {
  const row = { id: 'local', title: 'Private title', source: 'tab', marks: [], durationMs: 1000, transcriptionStatus: 'ready' }
  mocks.listRecordings.mockResolvedValueOnce([row])
  await import('./main')
  expect(await screen.findByText('Private title')).toBeInTheDocument()

  let resolve!: (values: unknown[]) => void
  mocks.listRecordings.mockReturnValueOnce(new Promise(done => { resolve = done }))
  authStorage.session.mockResolvedValue({ userId: 'next' })
  await act(async () => authChanged('owner', 'next'))
  expect(screen.queryByText('Private title')).toBeNull()
  expect(mocks.listRecordings).toHaveBeenLastCalledWith('next')

  authStorage.session.mockResolvedValue(null)
  await act(async () => authChanged('next', undefined))
  await act(async () => resolve([{ ...row, title: 'Late private title' }]))
  expect(screen.getByRole('button', { name: 'Sign in to CRRT' })).toBeInTheDocument()
  expect(screen.queryByText('Late private title')).toBeNull()
})

it.each(['resolve', 'reject'])('drops a stale authentication lookup that later %ss', async (settle) => {
  let finish!: () => void
  authStorage.session.mockReturnValueOnce(new Promise((resolve, reject) => {
    finish = () => settle === 'resolve' ? resolve({ userId: 'owner' }) : reject(new Error('Disconnected'))
  }))
  await import('./main')
  await waitFor(() => expect(authStorage.session).toHaveBeenCalledOnce())
  expect(screen.queryByRole('button', { name: /New recording/ })).toBeNull()
  authStorage.session.mockResolvedValue({ userId: 'next' })
  await act(async () => authChanged('owner', 'next'))
  await act(async () => finish())
  expect(mocks.listRecordings).toHaveBeenCalledTimes(1)
  expect(mocks.listRecordings).toHaveBeenCalledWith('next')
})

it('opens an owned local capture using its recording ID', async () => {
  mocks.listRecordings.mockResolvedValue([{ id: 'local', title: 'Open this capture', source: 'tab', marks: [], durationMs: 1000, transcriptionStatus: 'ready' }])
  const assign = vi.spyOn(location, 'assign').mockImplementation(() => undefined)
  try {
    await import('./main')
    fireEvent.click(await screen.findByRole('button', { name: /Open this capture/ }))
    expect(assign).toHaveBeenCalledWith('chrome-extension://test/record.html?recording=local')
  } finally {
    assign.mockRestore()
  }
})

it('keeps cloud recordings available when the account’s local storage cannot be read', async () => {
  mocks.listRecordings.mockRejectedValue(new Error('Local storage unavailable'))
  mocks.cloudList.mockResolvedValue({ recordings: [{ id: 'cloud', title: 'Cloud copy', state: 'ready', markCount: 0 }], next: null })
  await import('./main')
  expect(await screen.findByRole('link', { name: /Cloud copy/ })).toBeInTheDocument()
  expect(screen.queryByText('Your local captures')).toBeNull()
})
