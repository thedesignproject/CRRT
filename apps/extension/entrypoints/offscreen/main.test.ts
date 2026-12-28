import { act, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listener: undefined as ((message: any, sender?: unknown, respond?: (response: unknown) => void) => void) | undefined,
  sendMessage: vi.fn(),
  startCapture: vi.fn(),
  permissions: vi.fn(),
  saveRecording: vi.fn(),
  withTranscript: vi.fn(),
}))

const authStorage = vi.hoisted(() => ({
  session: vi.fn(),
}))
vi.mock('../../lib/comments-api', () => ({ extensionOwner: async () => (await authStorage.session())?.userId ?? null }))

vi.mock('wxt/browser', () => ({ browser: { runtime: {
  sendMessage: mocks.sendMessage,
  onMessage: { addListener: (listener: (message: any) => void) => { mocks.listener = (message, sender = {}, respond = vi.fn()) => (listener as any)(message, sender, respond) } },
} } }))
vi.mock('../../lib/recording-permissions', () => ({ hasRecordingPermissions: mocks.permissions }))
vi.mock('../../lib/recording-capture', () => ({ startRecordingCapture: mocks.startCapture }))
vi.mock('../../lib/recording-store', () => ({ saveLocalRecording: mocks.saveRecording }))
vi.mock('../../lib/recording-transcription', () => ({ withRecordingTranscript: mocks.withTranscript }))

function capture() {
  const screenTrack = new EventTarget()
  return {
    screenTrack,
    screenStream: { getVideoTracks: () => [screenTrack] } as unknown as MediaStream, cameraStream: null, previewStream: {} as MediaStream,
    setCameraEnabled: vi.fn(() => true),
    pause: vi.fn(), resume: vi.fn(),
    stop: vi.fn().mockResolvedValue({ screenBlob: new Blob(['screen']), audioBlob: new Blob(['audio']) }),
  }
}

beforeEach(() => {
  authStorage.session.mockReset().mockResolvedValue({ userId: 'owner', accessToken: 'owner-token', email: 'owner@example.test' })
  vi.resetModules(); vi.clearAllMocks(); vi.useFakeTimers({ shouldAdvanceTime: true })
  mocks.startCapture.mockResolvedValue(capture())
  mocks.saveRecording.mockResolvedValue('saved')
  mocks.sendMessage.mockResolvedValue({ ok: true })
  mocks.withTranscript.mockImplementation(async (recording) => ({
    ...recording, status: 'ready', transcriptionStatus: 'ready',
    transcript: [{ id: 'speech', startMs: 200, endMs: 1_400, text: 'This is the actual narration.' }],
  }))
})

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it('saves automatically when capture reaches the limit and reports a failed save', async () => {
  await import('./main')
  mocks.listener!({ type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId: 'limit', snapshot: { status: 'setup', source: 'tab' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  const { onLimitReached } = mocks.startCapture.mock.calls[0]![0]
  await act(async () => { onLimitReached() })
  expect(mocks.saveRecording).toHaveBeenCalledOnce()
  expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-finished' }))
  onLimitReached()
  expect(mocks.saveRecording).toHaveBeenCalledOnce()
  mocks.saveRecording.mockRejectedValueOnce(new Error('Disk full'))
  mocks.listener!({ type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId: 'failed-limit', snapshot: { status: 'setup', source: 'tab' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  await act(async () => { mocks.startCapture.mock.calls[1]![0].onLimitReached() })
  expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-error', error: 'Disk full' }))
})

it('stages consented audio for authoritative backend processing without a demo provider call', async () => {
  await import('./main')
  mocks.listener!({ type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId: 'consented', snapshot: { status: 'setup', source: 'tab', hostedTranscription: true } })
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'consented', command: { kind: 'finish' } })
  await waitFor(() => expect(mocks.saveRecording).toHaveBeenCalledWith(expect.objectContaining({ hostedTranscription: true, transcriptionStatus: 'processing', transcript: [], authorName: 'You' })))
  expect(mocks.withTranscript).not.toHaveBeenCalled()
})

it('records offscreen, applies commands, and saves a finished capture', async () => {
  await import('./main')
  mocks.listener!({
    type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId: 'session-1', tabStreamId: 'stream-1',
    pageUrl: 'https://example.com', pageTitle: 'Checkout',
    snapshot: { status: 'setup', source: 'tab', cameraEnabled: true, microphoneEnabled: true, countdown: 3, durationMs: 0, tool: 'pointer', marks: [], error: null },
  })
  await waitFor(() => expect(mocks.startCapture).toHaveBeenCalledWith(expect.objectContaining({ source: 'tab', tabStreamId: 'stream-1' })))
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  const activeCapture = await mocks.startCapture.mock.results[0]!.value
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'pause.toggle' } })
  await waitFor(() => expect(activeCapture.pause).toHaveBeenCalledTimes(2))
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'pause.toggle' } })
  await waitFor(() => expect(activeCapture.resume).toHaveBeenCalledTimes(2))
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'camera.toggled' } })
  await waitFor(() => expect(activeCapture.setCameraEnabled).toHaveBeenCalledWith(false))
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'camera.toggled' } })
  await waitFor(() => expect(activeCapture.setCameraEnabled).toHaveBeenCalledWith(true))
  activeCapture.setCameraEnabled.mockReturnValueOnce(false)
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'camera.toggled' } })
  await waitFor(() => expect(activeCapture.setCameraEnabled).toHaveBeenCalledTimes(3))
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'tool.changed', tool: 'box' } })
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'mark.added', mark: { id: 'box', type: 'box', atMs: 1_000, points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] } } })
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'mark.undone' } })
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'marks.cleared' } })
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'mark.added', mark: { id: 'note', type: 'text', atMs: 1_000, text: 'Pay button', points: [{ x: 1, y: 2 }] } } })
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'mark.added', mark: { id: 'target', type: 'box', atMs: 1_400, target: { selector: '#pay', pageUrl: 'https://example.com', tagName: 'button' }, points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] } } })
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'mark.added', mark: { id: 'area', type: 'arrow', atMs: 1_800, points: [{ x: 5, y: 6 }, { x: 7, y: 8 }] } } })
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
    type: 'record:offscreen-state', snapshot: expect.objectContaining({ tool: 'box', marks: expect.arrayContaining([expect.objectContaining({ id: 'note' }), expect.objectContaining({ id: 'target' }), expect.objectContaining({ id: 'area' })]) }),
  })))
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'session-1', command: { kind: 'finish' } })
  await waitFor(() => expect(mocks.saveRecording).toHaveBeenCalledWith(expect.objectContaining({
    title: 'Pay button', source: 'tab', transcript: [], transcriptionStatus: 'ready', hostedTranscription: false,
  })))
  expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-finished', recordingId: expect.any(String) }))
  expect(mocks.withTranscript).not.toHaveBeenCalled()
})

it('discards, restarts, and reports capture failures', async () => {
  await import('./main')
  const start = (sessionId: string) => mocks.listener!({
    type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId,
    snapshot: { status: 'setup', source: 'screen', cameraEnabled: false, microphoneEnabled: false, countdown: 3, durationMs: 0, tool: 'pointer', marks: [], error: null },
  })
  start('cancel'); await waitFor(() => expect(mocks.startCapture).toHaveBeenCalled())
  const cancelledCapture = await mocks.startCapture.mock.results[0]!.value
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'cancel', command: { kind: 'cancel' } })
  await waitFor(() => expect(cancelledCapture.stop).toHaveBeenCalled())
  start('restart'); await waitFor(() => expect(mocks.startCapture).toHaveBeenCalledTimes(2))
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'restart', command: { kind: 'restart' } })
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-restart', sessionId: 'restart', ownerId: 'owner' })))
  mocks.startCapture.mockRejectedValueOnce(new Error('Permission denied'))
  start('failure')
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-error', error: 'Permission denied' })))
  mocks.startCapture.mockRejectedValueOnce('capture failed')
  start('non-error-failure')
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-error', error: 'Could not complete this recording.' })))
  mocks.listener!({ type: 'ignored', target: 'page' })
  const ignored = vi.fn()
  expect(mocks.listener!({ type: 'ignored', target: 'offscreen' }, {}, ignored)).toBeUndefined()
  expect(ignored).not.toHaveBeenCalled()
})

it('registers permission checks in a runtime-only offscreen page and fails closed on query errors', async () => {
  await import('./main')
  const respond = vi.fn()
  mocks.permissions.mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('Permission query failed'))
  for (const granted of [false, true, false]) {
    mocks.listener!({ type: 'record:permissions-check', target: 'offscreen', devices: { cameraEnabled: true, microphoneEnabled: false } }, {}, respond)
    await waitFor(() => expect(respond).toHaveBeenLastCalledWith({ granted }))
  }
  expect(mocks.startCapture).not.toHaveBeenCalled()
})

it('starts a fresh countdown after permission failure and surfaces an empty capture instead of saving it', async () => {
  const recording = capture()
  mocks.startCapture.mockResolvedValue(recording)
  await import('./main')
  mocks.listener!({
    type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId: 'retry', tabStreamId: 'tab-stream',
    snapshot: { status: 'failed', source: 'tab', cameraEnabled: false, microphoneEnabled: false, error: 'Permission dismissed' },
  })
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
    type: 'record:offscreen-state', snapshot: expect.objectContaining({ status: 'countdown', error: null }),
  })))
  expect(mocks.startCapture).toHaveBeenCalledWith(expect.objectContaining({ deferRecording: true }))
  await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
  recording.stop.mockRejectedValueOnce(new Error('No video was captured. Start a new recording.'))
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'retry', command: { kind: 'finish' } })
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-error', sessionId: 'retry', error: expect.stringContaining('No video was captured') })))
  expect(mocks.saveRecording).not.toHaveBeenCalled()
})

it('cleans up and leaves countdown when a deferred encoder cannot start', async () => {
  const recording = capture()
  recording.resume.mockImplementationOnce(() => { throw new Error('Encoder could not start') })
  mocks.startCapture.mockResolvedValue(recording)
  await import('./main')
  mocks.listener!({ type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId: 'encoder-failure', snapshot: { status: 'setup', source: 'screen', cameraEnabled: false, microphoneEnabled: false } })
  await waitFor(() => expect(mocks.startCapture).toHaveBeenCalled())
  await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
  await waitFor(() => expect(recording.stop).toHaveBeenCalled())
  expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-error', error: 'Encoder could not start' }))
  expect(mocks.saveRecording).not.toHaveBeenCalled()
})

it('finalizes Stop sharing exactly once even when Done arrives simultaneously', async () => {
  const recording = capture()
  mocks.startCapture.mockResolvedValue(recording)
  await import('./main')
  mocks.listener!({ type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId: 'ended', snapshot: { status: 'setup', source: 'window', cameraEnabled: true, microphoneEnabled: true } })
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  recording.screenTrack.dispatchEvent(new Event('ended'))
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'ended', command: { kind: 'finish' } })
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-finished' })))
  expect(recording.stop).toHaveBeenCalledOnce()
  expect(mocks.withTranscript).not.toHaveBeenCalled()
  expect(mocks.saveRecording).toHaveBeenCalledTimes(1)
  expect(mocks.sendMessage.mock.calls.filter(([message]) => message.type === 'record:offscreen-finished')).toHaveLength(1)
})

it('releases a capture ended during countdown and ignores ended events after cancellation', async () => {
  const recording = capture()
  mocks.startCapture.mockResolvedValue(recording)
  await import('./main')
  mocks.listener!({ type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId: 'countdown-ended', snapshot: { status: 'setup', source: 'window' } })
  await waitFor(() => expect(recording.pause).toHaveBeenCalled())
  recording.screenTrack.dispatchEvent(new Event('ended'))
  await waitFor(() => expect(recording.stop).toHaveBeenCalled())
  await act(async () => { await vi.advanceTimersByTimeAsync(4_000) })
  expect(recording.resume).not.toHaveBeenCalled()
  expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-error', error: 'Screen sharing ended before recording started.' }))
  expect(mocks.saveRecording).not.toHaveBeenCalled()
  const next = capture(); mocks.startCapture.mockResolvedValue(next)
  mocks.listener!({ type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId: 'cancelled', snapshot: { status: 'setup', source: 'tab' } })
  await waitFor(() => expect(next.pause).toHaveBeenCalled())
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'cancelled', command: { kind: 'cancel' } })
  await waitFor(() => expect(next.stop).toHaveBeenCalled())
  next.screenTrack.dispatchEvent(new Event('ended'))
  expect(mocks.saveRecording).not.toHaveBeenCalled()
})

it('does not leak pending captures after cancel and refuses duplicate starts over an active session', async () => {
  let resolve!: (value: ReturnType<typeof capture>) => void
  const pending = new Promise<ReturnType<typeof capture>>((done) => { resolve = done })
  mocks.startCapture.mockReturnValueOnce(pending)
  await import('./main')
  const start = { type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId: 'pending', snapshot: { status: 'setup', source: 'window' } }
  const respond = vi.fn()
  mocks.listener!(start, {}, respond)
  await waitFor(() => expect(mocks.startCapture).toHaveBeenCalled())
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'pending', command: { kind: 'cancel' } })
  const aborted = capture(); resolve(aborted)
  await waitFor(() => expect(aborted.stop).toHaveBeenCalledOnce())
  expect(respond).toHaveBeenCalledWith(expect.objectContaining({ ok: false }))
  const recording = capture(); mocks.startCapture.mockResolvedValue(recording)
  mocks.listener!(start)
  await waitFor(() => expect(recording.pause).toHaveBeenCalled())
  mocks.listener!(start, {}, respond)
  await waitFor(() => expect(respond).toHaveBeenLastCalledWith(expect.objectContaining({ ok: false })))
  expect(recording.stop).not.toHaveBeenCalled()
})

it('keeps the new capture active when an older durable save completes after cancellation', async () => {
  let complete!: () => void
  mocks.saveRecording.mockImplementationOnce(() => new Promise((resolve) => {
    complete = () => resolve('saved')
  }))
  await import('./main')
  const start = (sessionId: string) => mocks.listener!({ type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId, snapshot: { status: 'setup', source: 'tab' } })
  start('older')
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'older', command: { kind: 'finish' } })
  await waitFor(() => expect(mocks.saveRecording).toHaveBeenCalledOnce())
  const cancelled = vi.fn()
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'older', command: { kind: 'cancel' } }, {}, cancelled)
  await waitFor(() => expect(cancelled).toHaveBeenCalledWith({ ok: true }))
  const next = capture()
  mocks.startCapture.mockResolvedValue(next)
  start('newer')
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  await act(async () => { complete() })
  expect(mocks.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-finished', sessionId: 'older' }))
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'newer', command: { kind: 'pause.toggle' } })
  await waitFor(() => expect(next.pause).toHaveBeenCalledTimes(2))
})

function changeOwner() {
  mocks.listener!({ type: 'record:offscreen-account-invalidated', target: 'offscreen' })
}

const ownerStart = { type: 'record:offscreen-start', ownerId: 'owner', target: 'offscreen', sessionId: 'private-session', snapshot: { status: 'setup', source: 'tab' } }

it('requires sign-in before starting offscreen capture', async () => {
  authStorage.session.mockResolvedValue(null)
  await import('./main')
  const respond = vi.fn()
  mocks.listener!(ownerStart, {}, respond)
  await waitFor(() => expect(respond).toHaveBeenCalledWith({ ok: false, error: 'Sign in to the account that started this recording.' }))
  expect(mocks.startCapture).not.toHaveBeenCalled()
})

it('does not start capture if the account changed while resolving its owner', async () => {
  let ready!: () => void
  authStorage.session.mockReturnValueOnce(new Promise(resolve => { ready = () => resolve({ userId: 'owner' }) }))
  await import('./main')
  const respond = vi.fn()
  mocks.listener!(ownerStart, {}, respond)
  changeOwner()
  await act(async () => ready())
  expect(respond).toHaveBeenCalledWith(expect.objectContaining({ ok: false }))
  expect(mocks.startCapture).not.toHaveBeenCalled()
})

it('ends an offscreen capture when the account changes during startup', async () => {
  let complete!: () => void
  mocks.sendMessage.mockReturnValueOnce(new Promise(resolve => { complete = () => resolve({ ok: true }) }))
  const active = capture()
  mocks.startCapture.mockResolvedValue(active)
  await import('./main')
  const respond = vi.fn()
  mocks.listener!(ownerStart, {}, respond)
  await waitFor(() => expect(active.pause).toHaveBeenCalled())
  changeOwner()
  await act(async () => complete())
  expect(active.stop).toHaveBeenCalled()
  expect(respond).toHaveBeenCalledWith(expect.objectContaining({ ok: false }))
})

it('discards a finishing offscreen capture when the account changes before media is saved', async () => {
  let finish!: () => void
  const active = capture()
  active.stop.mockReturnValue(new Promise(resolve => {
    finish = () => resolve({ screenBlob: new Blob(['media']) })
  }))
  mocks.startCapture.mockResolvedValue(active)
  await import('./main')
  mocks.listener!(ownerStart)
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  const respond = vi.fn()
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'private-session', command: { kind: 'finish' } }, {}, respond)
  await waitFor(() => expect(active.stop).toHaveBeenCalled())
  changeOwner()
  await act(async () => finish())
  expect(respond).toHaveBeenCalledWith({ ok: true })
  expect(mocks.saveRecording).not.toHaveBeenCalled()
})

it('does not request a restart if the owner changes while the original recorder stops', async () => {
  let release!: () => void
  const original = capture()
  original.stop.mockReturnValue(new Promise(resolve => { release = () => resolve({ screenBlob: new Blob(['old']) }) }))
  mocks.startCapture.mockResolvedValue(original)
  await import('./main')
  mocks.listener!(ownerStart)
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  const reply = vi.fn()
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'private-session', command: { kind: 'restart' } }, {}, reply)
  await waitFor(() => expect(original.stop).toHaveBeenCalled())
  changeOwner()
  await act(async () => release())
  expect(reply).toHaveBeenCalledWith({ ok: true })
  expect(mocks.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-restart' }))
})

it('does not capture when the live user differs from the owner supplied by the worker', async () => {
  authStorage.session.mockResolvedValue({ userId: 'next' })
  await import('./main')
  const reply = vi.fn()
  mocks.listener!(ownerStart, {}, reply)
  await waitFor(() => expect(reply).toHaveBeenCalledWith(expect.objectContaining({ ok: false })))
  expect(mocks.startCapture).not.toHaveBeenCalled()
})

it('ignores a delayed annotation from a retired session after a different account starts recording', async () => {
  await import('./main')
  mocks.listener!(ownerStart)
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  changeOwner()
  authStorage.session.mockResolvedValue({ userId: 'next' })
  mocks.listener!({ ...ownerStart, ownerId: 'next', sessionId: 'replacement' })
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  const acknowledged = vi.fn()
  mocks.listener!({
    type: 'record:offscreen-command', target: 'offscreen', sessionId: ownerStart.sessionId,
    command: { kind: 'mark.added', mark: { id: 'prior', atMs: 0, type: 'text', text: 'Prior account note', points: [{ x: 4, y: 8 }] } },
  }, {}, acknowledged)
  await waitFor(() => expect(acknowledged).toHaveBeenCalledWith({ ok: true }))
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId: 'replacement', command: { kind: 'finish' } })
  await waitFor(() => expect(mocks.saveRecording).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'next', marks: [] })))
})

const command = (kind: string, sessionId = ownerStart.sessionId) => {
  const reply = vi.fn()
  mocks.listener!({ type: 'record:offscreen-command', target: 'offscreen', sessionId, command: { kind } }, {}, reply)
  return reply
}
const closeTab = (sessionId = ownerStart.sessionId) => { mocks.listener!({ type: 'record:offscreen-tab-closed', target: 'offscreen', sessionId }) }
async function recordWithSlowEncoder(source = 'tab') {
  const active = capture()
  let encoded!: () => void
  active.stop.mockReturnValue(new Promise(resolve => { encoded = () => resolve({ screenBlob: new Blob(['media']) }) }))
  mocks.startCapture.mockResolvedValue(active)
  await import('./main')
  mocks.listener!({ ...ownerStart, snapshot: { status: 'setup', source } })
  await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
  return { active, encoded: () => act(async () => { encoded() }) }
}

it.each(['Done', 'the shared track ending', 'nothing else'])('saves the take when its tab closes after %s', async (before) => {
  const { active, encoded } = await recordWithSlowEncoder()
  if (before === 'Done') command('finish')
  if (before === 'the shared track ending') active.screenTrack.dispatchEvent(new Event('ended'))
  closeTab('another-session')
  closeTab()
  await encoded()
  expect(mocks.saveRecording).toHaveBeenCalledOnce()
  expect(mocks.saveRecording).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'owner' }))
})

it('still drops a take whose tab closed if the account changes before it is saved', async () => {
  const { encoded } = await recordWithSlowEncoder()
  command('finish'); closeTab(); changeOwner()
  await encoded()
  expect(mocks.saveRecording).not.toHaveBeenCalled()
})

it('reports a failed save after the tab closed', async () => {
  mocks.saveRecording.mockRejectedValueOnce(new Error('Disk full'))
  const { encoded } = await recordWithSlowEncoder()
  closeTab()
  await encoded()
  expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'record:offscreen-error', error: 'Disk full' }))
})

it('drops a window capture, or a countdown, when the tab with its controls closes', async () => {
  const { active, encoded } = await recordWithSlowEncoder('window')
  closeTab()
  await encoded()
  expect(active.stop).toHaveBeenCalled()
  const next = capture(); mocks.startCapture.mockResolvedValue(next)
  mocks.listener!(ownerStart)
  await waitFor(() => expect(next.pause).toHaveBeenCalled())
  closeTab()
  await waitFor(() => expect(next.stop).toHaveBeenCalled())
  expect(mocks.saveRecording).not.toHaveBeenCalled()
})

it.each([[{ ok: false, error: 'Sign in to CRRT to record.' }, 'Sign in to CRRT to record.'], [undefined, 'Could not restart']])('reports a restart that could not begin: %j', async (answer, error) => {
  await recordWithSlowEncoder().then(({ encoded }) => encoded())
  mocks.sendMessage.mockImplementation(async (message) => message.type === 'record:offscreen-restart' ? answer : { ok: true })
  const restarted = command('restart')
  await waitFor(() => expect(restarted).toHaveBeenCalledWith({ ok: false, error: expect.stringContaining(error) }))
  const sent = mocks.sendMessage.mock.calls.map(([message]) => message).filter(message => message.type !== 'record:offscreen-restart')
  expect(sent[sent.length - 2]).toMatchObject({ type: 'record:offscreen-state', snapshot: { status: 'countdown', source: 'tab', durationMs: 0 } })
  expect(sent[sent.length - 1]).toMatchObject({ type: 'record:offscreen-error', error: expect.stringContaining(error) })

  const finished = command('finish')
  await waitFor(() => expect(finished).toHaveBeenCalledWith({ ok: false, error: 'Nothing is being recorded. Start a new recording.' }))
  expect(mocks.saveRecording).not.toHaveBeenCalled()
})
