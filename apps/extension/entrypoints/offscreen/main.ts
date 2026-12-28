import { browser } from 'wxt/browser'
import { startRecordingCapture, type RecordingCapture } from '../../lib/recording-capture'
import { captureRecordingTitle, initialRecorderState, recorderReducer, type LocalRecording, type RecorderState } from '../../lib/recording'
import { saveLocalRecording } from '../../lib/recording-store'
import { extensionOwner } from '../../lib/comments-api'
import { sessionSnapshot, type RecordingSessionSnapshot, type RecordingSurfaceCommand } from '../../lib/recording-session'
import { hasRecordingPermissions } from '../../lib/recording-permissions'

type Active = {
  sessionId: string
  ownerId: string
  pageUrl?: string
  pageTitle?: string
  state: RecorderState
  capture: RecordingCapture
  finishing?: Promise<void>
  timer?: number
}

let active: Active | null = null
let generation = 0
let captureSessionId: string | null = null

function title(state: RecorderState, pageTitle?: string) {
  /* v8 ignore next -- fallbacks protect imported captures without page metadata */
  return captureRecordingTitle(state.marks, pageTitle)
}

async function emit(sessionId: string, snapshot: RecordingSessionSnapshot) {
  await browser.runtime.sendMessage({ type: 'record:offscreen-state', target: 'background', sessionId, snapshot })
}

function clearTimer(session: Active) {
  /* v8 ignore next -- setup failures can dispose a session before a timer exists */
  if (session.timer !== undefined) window.clearInterval(session.timer)
  session.timer = undefined
}

async function begin(message: any) {
  if (active) return false
  const startingGeneration = ++generation
  captureSessionId = message.sessionId
  const ownerId = await extensionOwner()
  if (generation !== startingGeneration) return false
  if (!ownerId || ownerId !== message.ownerId) throw new Error('Sign in to the account that started this recording.')
  const initial = { ...initialRecorderState, ...message.snapshot } as RecorderState
  const capture = await startRecordingCapture({
    source: initial.source,
    cameraEnabled: initial.cameraEnabled,
    microphoneEnabled: initial.microphoneEnabled,
    tabStreamId: message.tabStreamId,
    deferRecording: true,
    onLimitReached: () => {
      if (active && active.sessionId === message.sessionId) void finish(active).catch(error => fail(message.sessionId, error))
    },
  })
  if (generation !== startingGeneration) {
    await capture.stop().catch(() => undefined)
    return false
  }
  capture.pause()
  let state = recorderReducer(initial, { type: 'countdown.started' })
  active = { sessionId: message.sessionId, ownerId, pageUrl: message.pageUrl, pageTitle: message.pageTitle, state, capture }
  const session = active
  for (const track of capture.screenStream.getVideoTracks()) track.addEventListener('ended', () => {
    if (active !== session) return
    if (session.state.status === 'countdown') void fail(session.sessionId, new Error('Screen sharing ended before recording started.'))
    else void finish(session).catch((error) => fail(session.sessionId, error))
  }, { once: true })
  await emit(session.sessionId, sessionSnapshot(state))
  if (active !== session) return false
  session.timer = window.setInterval(() => {
    /* v8 ignore next -- stale timer callbacks are ignored after disposal */
    if (!active || active.sessionId !== message.sessionId) return
    active.state = recorderReducer(active.state, { type: 'countdown.ticked' })
    if (active.state.countdown === 0) {
      clearTimer(active)
      try { capture.resume() }
      catch (error) { void fail(message.sessionId, error); return }
      active.state = recorderReducer(active.state, { type: 'recording.started', now: performance.now() })
      active.timer = window.setInterval(() => {
        /* v8 ignore next -- stale timer callbacks are ignored after disposal */
        if (!active || active.sessionId !== message.sessionId) return
        active.state = recorderReducer(active.state, { type: 'recording.ticked', now: performance.now() })
        void emit(active.sessionId, sessionSnapshot(active.state))
      }, 200)
    }
    void emit(message.sessionId, sessionSnapshot(active.state))
  }, 1_000)
  return true
}

async function discard(session: Active) {
  clearTimer(session)
  /* v8 ignore next -- callers may dispose a session already superseded by another */
  if (active === session) active = null
  await session.capture.stop().catch(() => undefined)
}

async function fail(sessionId: string, error: unknown) {
  if (active?.sessionId === sessionId) await discard(active)
  const reason = error instanceof Error ? error.message : 'Could not complete this recording.'
  await browser.runtime.sendMessage({ type: 'record:offscreen-error', target: 'background', sessionId, error: reason })
  return { ok: false, error: reason }
}

function finish(session: Active) {
  return session.finishing ??= saveFinishedRecording(session)
}

async function saveFinishedRecording(session: Active) {
  clearTimer(session)
  session.state = recorderReducer(session.state, { type: 'recording.finished', now: performance.now() })
  await emit(session.sessionId, sessionSnapshot(session.state))
  const blobs = await session.capture.stop()
  if (active !== session) return
  const durationMs = Math.max(session.state.durationMs, 1_000)
  const recording: LocalRecording = {
    id: crypto.randomUUID(),
    ownerId: session.ownerId,
    title: title(session.state, session.pageTitle),
    source: session.state.source,
    status: 'ready',
    pageUrl: session.pageUrl,
    pageTitle: session.pageTitle,
    durationMs,
    createdAt: new Date().toISOString(),
    authorName: 'You',
    marks: session.state.marks,
    transcript: [],
    transcriptionStatus: session.state.hostedTranscription ? 'processing' : 'ready',
    hostedTranscription: session.state.hostedTranscription,
    screenBlob: blobs.screenBlob,
    cameraBlob: blobs.cameraBlob,
    audioBlob: blobs.audioBlob,
  }
  await saveLocalRecording(recording)
  if (active !== session) return
  active = null
  await browser.runtime.sendMessage({ type: 'record:offscreen-finished', target: 'background', sessionId: session.sessionId, recordingId: recording.id })
}

async function invalidateRecording() {
  generation++
  captureSessionId = null
  if (active) await discard(active)
}

// Closing the recorded tab ends the capture like Done does. Only a capture with
// nothing to keep yet, or one that never showed that tab, is thrown away.
async function closeTab(sessionId: string) {
  if (sessionId !== captureSessionId) return
  const session = active
  if (session?.finishing || (session?.state.source === 'tab' && session.state.status !== 'countdown')) {
    await finish(session).catch(error => fail(sessionId, error))
  } else await invalidateRecording()
}

async function applyCommand(sessionId: string, command: RecordingSurfaceCommand) {
  if (command.kind === 'finish' && active?.sessionId !== sessionId) throw new Error('Nothing is being recorded. Start a new recording.')
  if (sessionId !== captureSessionId) return
  if (command.kind === 'cancel') { await invalidateRecording(); return }
  const session = active
  /* v8 ignore next -- commands arriving after disposal are intentionally ignored */
  if (!session) return
  if (command.kind === 'finish') { await finish(session); return }
  if (command.kind === 'restart') {
    const restartingGeneration = generation
    await discard(session)
    if (generation !== restartingGeneration) return
    // The old take is gone, so stop showing it as recording while the new one is set up.
    await emit(sessionId, sessionSnapshot(recorderReducer(recorderReducer(session.state, { type: 'recording.restarted' }), { type: 'countdown.started' })))
    const restarted = await browser.runtime.sendMessage({ type: 'record:offscreen-restart', target: 'background', sessionId, ownerId: session.ownerId })
    if (!restarted?.ok) throw new Error(restarted?.error || 'Could not restart this recording. Try again.')
    return
  }
  if (command.kind === 'pause.toggle') {
    if (session.state.status === 'recording') { session.capture.pause(); session.state = recorderReducer(session.state, { type: 'recording.paused', now: performance.now() }) }
    else {
      /* v8 ignore else -- the toolbar only sends pause-toggle in recording or paused states */
      if (session.state.status === 'paused') { session.capture.resume(); session.state = recorderReducer(session.state, { type: 'recording.resumed', now: performance.now() }) }
    }
  } else if (command.kind === 'camera.toggled') {
    const enabled = !session.state.cameraEnabled
    if (session.capture.setCameraEnabled(enabled)) session.state = recorderReducer(session.state, { type: 'camera.toggled' })
  } else if (command.kind === 'tool.changed') session.state = recorderReducer(session.state, { type: 'tool.changed', tool: command.tool })
  else if (command.kind === 'mark.added') session.state = recorderReducer(session.state, { type: 'mark.added', mark: command.mark })
  else if (command.kind === 'mark.undone') session.state = recorderReducer(session.state, { type: 'mark.undone' })
  else session.state = recorderReducer(session.state, { type: 'marks.cleared' })
  await emit(session.sessionId, sessionSnapshot(session.state))
}

browser.runtime.onMessage.addListener((message: any, _sender, respond) => {
  if (message?.target !== 'offscreen') return
  if (message.type === 'record:offscreen-account-invalidated') {
    void invalidateRecording()
    return
  }
  if (message.type === 'record:offscreen-tab-closed') {
    void closeTab(message.sessionId)
    return
  }
  if (message.type === 'record:permissions-check') {
    void hasRecordingPermissions(message.devices).then((granted) => respond({ granted }), () => respond({ granted: false }))
    return true
  }
  if (message.type === 'record:offscreen-start') {
    void begin(message).then((started) => respond(started ? { ok: true } : { ok: false, error: 'Recording setup was cancelled or another recording is already active.' }), async (error) => {
      respond(await fail(message.sessionId, error))
    })
    return true
  }
  if (message.type === 'record:offscreen-command') {
    void applyCommand(message.sessionId, message.command).then(() => respond({ ok: true }), async (error) => respond(await fail(message.sessionId, error)))
    return true
  }
})
