import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ sendMessage: vi.fn(), listRecordings: vi.fn(), listUnlinked: vi.fn(), unlinkedMedia: vi.fn(), cloudList: vi.fn() }))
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
vi.mock('../../lib/comments-api', () => ({ extensionOwner: async () => (await authStorage.session())?.userId ?? null }))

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
vi.mock('../../lib/recording-store', () => ({ listLocalRecordings: mocks.listRecordings, listUnlinkedRecordings: mocks.listUnlinked, unlinkedRecordingMedia: mocks.unlinkedMedia }))

beforeEach(() => {
  vi.resetModules(); vi.resetAllMocks()
  messages.clear()
  authStorage.listeners.clear()
  authStorage.session.mockReset().mockResolvedValue({ userId: 'owner', accessToken: 'owner-token', email: 'owner@example.test' })
  vi.stubEnv('WXT_SUPABASE_URL', 'https://project.supabase.test')
  document.body.innerHTML = '<div id="root"></div>'
  mocks.listRecordings.mockResolvedValue([])
  mocks.listUnlinked.mockResolvedValue([])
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

it('recovers by itself when who is signed in could not be read', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    authStorage.session.mockRejectedValueOnce(new Error('Receiving end does not exist'))
    mocks.listRecordings.mockResolvedValue([{ id: 'local', title: 'Kept capture', source: 'tab', marks: [], durationMs: 1000, transcriptionStatus: 'ready' }])
    await import('./main')
    expect(await screen.findByRole('button', { name: 'Sign in to CRRT' })).toBeInTheDocument()
    expect(screen.queryByText('Kept capture')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(await screen.findByText('Kept capture')).toBeInTheDocument()
  } finally { vi.useRealTimers() }
})

it('keeps local captures through an outage and reloads the cloud list by itself', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    mocks.listRecordings.mockResolvedValue([{ id: 'local', title: 'Kept capture', source: 'tab', marks: [], durationMs: 1000, transcriptionStatus: 'ready' }])
    mocks.cloudList.mockRejectedValueOnce(new Error('CRRT could not refresh your sign-in.'))
      .mockResolvedValueOnce({ recordings: [{ id: 'cloud', title: 'Cloud copy', state: 'ready', markCount: 0 }], next: 'cloud' })
      .mockRejectedValue(Object.assign(new Error('Unavailable'), { status: 503 }))
    await import('./main')
    expect(await screen.findByRole('alert')).toHaveTextContent('could not refresh')
    expect(screen.getByText('Kept capture')).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(await screen.findByText('Cloud copy')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Load more recordings' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Unavailable')
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(mocks.cloudList).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it('stops retrying the cloud list for an account that left', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    mocks.cloudList.mockRejectedValue(new Error('CRRT could not refresh your sign-in.'))
    await import('./main')
    await screen.findByRole('alert')
    authStorage.session.mockResolvedValue(null)
    await act(async () => authChanged('owner', undefined))
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(mocks.cloudList).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it('offers older recordings without an account as downloads that show only a date and a length', async () => {
  const createdAt = '2026-10-24T12:00:00Z', date = new Date(createdAt).toLocaleDateString()
  mocks.listUnlinked.mockResolvedValue([{ id: 'one', createdAt, durationMs: 65_000 }, { id: 'two', createdAt, durationMs: 8_000 }])
  const video = new Blob(['video']), camera = new Blob(['camera']), saved: { name: string; href: string }[] = []
  mocks.unlinkedMedia.mockResolvedValue([['', video], ['-camera', camera]])
  const createObjectURL = vi.fn((blob: Blob) => blob === video ? 'blob:video' : 'blob:camera'), revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }))
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push({ name: this.download, href: this.href }) })
  try {
    await import('./main')
    const note = await screen.findByRole('region', { name: 'Older recordings' })
    expect(note.textContent).toBe(`2 older recordings on this computer aren’t linked to an account.${date} · 1:05Download${date} · 0:08Download`)
    fireEvent.click(screen.getByRole('button', { name: `Download recording from ${date} · 1:05` }))
    await waitFor(() => expect(saved).toEqual([{ name: 'crrt-recording-2026-10-24.webm', href: 'blob:video' }, { name: 'crrt-recording-2026-10-24-camera.webm', href: 'blob:camera' }]))
    expect(mocks.unlinkedMedia).toHaveBeenCalledWith('one')
    expect(revokeObjectURL).toHaveBeenCalledTimes(2)

    mocks.unlinkedMedia.mockResolvedValueOnce([])
    fireEvent.click(screen.getByRole('button', { name: `Download recording from ${date} · 0:08` }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not download')

    let read!: () => void
    mocks.unlinkedMedia.mockReturnValueOnce(new Promise(resolve => { read = () => resolve([['', video]]) }))
    fireEvent.click(screen.getByRole('button', { name: `Download recording from ${date} · 0:08` }))
    authStorage.session.mockResolvedValue(null)
    await act(async () => authChanged('owner', undefined))
    await act(async () => read())
    expect(saved).toHaveLength(2)
    expect(screen.queryByText(/older recordings/)).toBeNull()
  } finally { click.mockRestore() }
})

it('downloads older recordings whose date or length is missing or odd, and always releases the address', async () => {
  const odd = [[undefined, undefined], [null, null], ['not a date', NaN], [{}, 'long']] as const
  mocks.listUnlinked.mockResolvedValue([...odd.map(([createdAt, durationMs], id) => ({ id: `${id}`, createdAt, durationMs })), { id: 'number', createdAt: Date.UTC(2026, 9, 24, 12), durationMs: 8_000 }])
  mocks.unlinkedMedia.mockResolvedValue([['', new Blob(['video'])]])
  const revokeObjectURL = vi.fn(), names: string[] = []
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:video', revokeObjectURL }))
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
  try {
    await import('./main')
    const buttons = await screen.findAllByRole('button', { name: 'Download recording from Unknown date · unknown length' })
    expect(buttons).toHaveLength(odd.length)
    for (const button of [...buttons, screen.getByRole('button', { name: /· 0:08/ })]) await act(async () => { fireEvent.click(button) })
    expect(names).toEqual([...odd.map(() => 'crrt-recording-undated.webm'), 'crrt-recording-2026-10-24.webm'])
    expect(screen.queryByRole('alert')).toBeNull()
    click.mockImplementation(() => { throw new Error('Blocked') })
    await act(async () => { fireEvent.click(buttons[0]!) })
    expect(screen.getByRole('alert')).toHaveTextContent('Could not download')
    expect(revokeObjectURL).toHaveBeenCalledTimes(names.length + 1)
  } finally { click.mockRestore() }
})

it('shows no note about older recordings while signed out, when there are none, or after a late or failed read', async () => {
  mocks.listUnlinked.mockRejectedValueOnce(new Error('Storage unavailable'))
  await import('./main')
  await screen.findByRole('heading', { name: 'Recordings' })
  expect(screen.queryByText(/older recording/)).toBeNull()

  let read!: () => void
  mocks.listUnlinked.mockReturnValueOnce(new Promise(resolve => { read = () => resolve([{ id: 'one', createdAt: '2026-10-24', durationMs: 1 }]) }))
  authStorage.session.mockResolvedValue({ userId: 'next' })
  await act(async () => authChanged('owner', 'next'))
  authStorage.session.mockResolvedValue(null)
  await act(async () => authChanged('next', undefined))
  await act(async () => read())
  expect(screen.queryByText(/older recording/)).toBeNull()

  mocks.listUnlinked.mockResolvedValue([{ id: 'one', createdAt: '2026-10-24', durationMs: 1 }])
  authStorage.session.mockResolvedValue({ userId: 'owner' })
  await act(async () => authChanged(undefined, 'owner'))
  expect(await screen.findByText('1 older recording on this computer isn’t linked to an account.')).toBeInTheDocument()
})
