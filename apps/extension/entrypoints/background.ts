import { browser } from 'wxt/browser'
import { defineBackground } from 'wxt/utils/define-background'
import { createExtensionSupabase, handleAuthMessage, isAuthMessage, signedInOwner } from '../lib/auth'
import { extensionAuthStorageKey, storedUserId, watchExtensionAccount } from '../lib/auth-storage'
import { relayFrameMessage } from '../lib/frame-channel'
import { startHostedSignIn, type HostedAuthMessage } from '../lib/hosted-auth'
import { hasAcceptedDisclosure } from '../lib/disclosure'
import { isRecordingSurfaceCommand, type RecordingSessionDescriptor, type RecordingSessionSnapshot } from '../lib/recording-session'
import { initialRecorderState } from '../lib/recording'

type MessageResponse = { ok: true; data?: unknown } | { ok: false; error: string }
const activeTabKey = (tabId: number) => `crrt:active-tab:${tabId}`
type ActiveTabState = { origin: string; activationId: string; attemptId: string }
const tabOperationTails = new Map<number, Promise<void>>()
const recordingSessionKey = 'crrt:recording-session'

async function recordingSession(): Promise<RecordingSessionDescriptor | null> {
  const stored = await browser.storage.session.get(recordingSessionKey)
  const value = stored[recordingSessionKey] as Partial<RecordingSessionDescriptor> | undefined
  return value && typeof value.sessionId === 'string' && Number.isInteger(value.tabId)
    && Number.isInteger(value.revision) && value.snapshot && typeof value.snapshot === 'object'
    ? value as RecordingSessionDescriptor
    : null
}

async function storeRecordingSession(value: RecordingSessionDescriptor | null) {
  if (value) await browser.storage.session.set({ [recordingSessionKey]: value })
  else await browser.storage.session.remove(recordingSessionKey)
}

async function withTabOperation<T>(tabId: number, operation: () => Promise<T>): Promise<T> {
  const previous = tabOperationTails.get(tabId) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => { release = resolve })
  const tail = previous.then(() => current)
  tabOperationTails.set(tabId, tail)
  await previous
  try {
    return await operation()
  } finally {
    release()
    if (tabOperationTails.get(tabId) === tail) tabOperationTails.delete(tabId)
  }
}

// Descriptor reads and writes share the same queue as account retirement.
function withRecordingOperation<T>(signal: AbortSignal, operation: () => Promise<T>) {
  return withTabOperation(-1, async () => {
    signal.throwIfAborted()
    const result = await operation()
    signal.throwIfAborted()
    return result
  })
}

function webOrigin(value: string | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null
  } catch {
    return null
  }
}

function senderTab(sender: unknown) {
  return (sender as { url?: string; tab?: { id?: number; url?: string } } | null)?.tab
}

function activeTabState(value: unknown): value is ActiveTabState {
  return Boolean(
    value
    && typeof value === 'object'
    && typeof (value as Partial<ActiveTabState>).origin === 'string'
    && typeof (value as Partial<ActiveTabState>).activationId === 'string'
    && typeof (value as Partial<ActiveTabState>).attemptId === 'string',
  )
}

async function focusTab(tab: { id?: number; windowId?: number }) {
  await browser.tabs.update(tab.id!, { active: true })
  if (typeof tab.windowId === 'number') await browser.windows.update(tab.windowId, { focused: true })
}

const pageChanged = 'This page has changed. Open CRRT from it again.'
const pageUnavailable = 'CRRT can’t access this page. Open CRRT from the page and try again.'
// The site counts as changed only when a different one is really there.
const pageError = (current: string | null | undefined, shown: string | null | undefined) => new Error(current && current !== shown ? pageChanged : pageUnavailable)
type PageTab = { id?: number; url?: string; windowId?: number; documentIds?: string[] }

// Only our own pages may name a tab: the popup names the page it shows.
async function requestedTab(page: unknown, sender: unknown): Promise<PageTab | undefined> {
  const { tabId, origin } = (page ?? {}) as { tabId?: number; origin?: string }
  const chosen = isExtensionPage(sender) && Number.isInteger(tabId) ? await browser.tabs.get(tabId!).catch(() => undefined) : undefined
  if (chosen) {
    const current = webOrigin(chosen.url)
    if (current !== origin) throw pageError(current, origin)
    const [frame] = await browser.scripting.executeScript({ target: { tabId: tabId! }, func: () => location.origin }).catch(() => [])
    if (frame?.result !== origin) throw pageError(frame?.result, origin)
    return { ...chosen, documentIds: [frame!.documentId] }
  }
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
  return tab
}

// A chosen page stays pinned to the document that was checked, so a navigation cannot slip in between.
async function injectPage({ documentIds, ...tab }: PageTab, file: string) {
  const injection = browser.scripting.executeScript({ target: { tabId: tab.id!, documentIds }, files: [file] })
  if (!documentIds) return void await injection
  await injection.catch(async () => { throw pageError(webOrigin((await browser.tabs.get(tab.id!).catch(() => undefined))?.url), webOrigin(tab.url)) })
  await focusTab(tab)
}

async function currentWebTab(page: unknown, sender: unknown) {
  const tab = await requestedTab(page, sender)
  const origin = webOrigin(tab?.url)
  if (typeof tab?.id !== 'number' || !origin) throw new Error('Open a regular web page to start commenting')
  return { ...tab, id: tab.id, origin }
}

const recordingNoticeNeeded = 'Review the CRRT privacy summary before recording'

let openingWindow: Promise<void> | undefined

async function openPopup() {
  try { await browser.action.openPopup() }
  // Chrome before 127 cannot open the popup here, and a window without a toolbar has none.
  catch { await (openingWindow ??= openPopupWindow().finally(() => { openingWindow = undefined })) }
}

async function openPopupWindow() {
  const popup = browser.runtime.getURL('/popup.html' as any)
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
  const url = webOrigin(tab?.url) ? `${popup}?tab=${tab!.id}` : popup
  // Chrome before 116 cannot look for an open window, so it gets a new one.
  const contexts = await browser.runtime.getContexts?.({ contextTypes: ['TAB'] }) ?? []
  const open = contexts.find((context) => context.documentUrl?.startsWith(popup))
  if (!open) await browser.windows.create({ url, type: 'popup', width: 400, height: 720 })
  else {
    // Reloading would interrupt a sign-in there, so only another web page replaces what it shows.
    if (url !== popup && url !== open.documentUrl) await browser.tabs.update(open.tabId, { url })
    await browser.windows.update(open.windowId, { focused: true })
  }
}

async function requireRecordingDisclosure() {
  // An unreadable choice counts as not accepted; the popup shows why with the notice.
  if (await hasAcceptedDisclosure().catch(() => false)) return
  await openPopup()
  throw new Error(recordingNoticeNeeded)
}

async function openRecorder(signal: AbortSignal, allowStandalone = false, page?: unknown, sender?: unknown) {
  // Serialize entry points so two rapid clicks cannot replace an unsaved session.
  return withRecordingOperation(signal, async () => {
    const previous = await recordingSession()
    signal.throwIfAborted()
    if (previous) {
      await focusTab(await browser.tabs.get(previous.controllerTabId ?? previous.tabId))
      return previous
    }
    await requireRecordingDisclosure()
    const tab = await requestedTab(page, sender)
    if (typeof tab?.id !== 'number' || !webOrigin(tab.url)) {
      if (!allowStandalone) throw new Error('Open a regular web page to start recording')
      await browser.windows.create({ url: browser.runtime.getURL('/record.html' as any), type: 'popup', width: 1180, height: 820 })
      return
    }
    const descriptor: RecordingSessionDescriptor = {
      sessionId: crypto.randomUUID(), revision: 1, tabId: tab.id,
      snapshot: { ...initialRecorderState },
    }
    signal.throwIfAborted()
    await storeRecordingSession(descriptor)
    signal.throwIfAborted()
    try { await injectPage(tab, 'record-overlay.js') }
    catch (error) {
      await storeRecordingSession(null)
      throw error
    }
    return descriptor
  })
}

function isExtensionPage(sender: unknown) {
  const url = (sender as { url?: string } | null)?.url
  if (typeof url !== 'string') return false
  const actual = new URL(url), expected = new URL(browser.runtime.getURL('/private.html'))
  return actual.protocol === expected.protocol && actual.host === expected.host
}

function isRecordingSurface(current: RecordingSessionDescriptor, sender: unknown) {
  const frameId = (sender as { frameId?: number } | null)?.frameId
  return senderTab(sender)?.id === current.tabId && Number.isInteger(frameId) && frameId === current.surfaceFrameId
}

async function tabStreamId(tabId: unknown, sender: unknown) {
  if (!isExtensionPage(sender) || !Number.isInteger(tabId)) throw new Error('Invalid recording request')
  await requireRecordingDisclosure()
  const tab = await browser.tabs.get(tabId as number)
  if (!webOrigin(tab.url)) throw new Error('This tab cannot be recorded. Choose Window or Entire screen.')
  return browser.tabCapture.getMediaStreamId({ targetTabId: tabId as number })
}

async function resolveRecordingTargetForTab(tabId: number, x: number, y: number) {
  const [result] = await browser.scripting.executeScript({
    target: { tabId },
    args: [x, y],
    func: (xPercent: number, yPercent: number) => {
      /* v8 ignore next -- elementsFromPoint is present in supported Chrome; fallback protects older test/browser surfaces */
      const candidates = document.elementsFromPoint
        ? document.elementsFromPoint(innerWidth * xPercent / 100, innerHeight * yPercent / 100)
        : [document.elementFromPoint(innerWidth * xPercent / 100, innerHeight * yPercent / 100)].filter(Boolean) as Element[]
      const element = candidates
        .find((candidate) => !(candidate as HTMLElement).closest?.('[data-crrt-recording]')) as HTMLElement | undefined
      if (!element) return null
      const escaped = (value: string) => globalThis.CSS?.escape ? globalThis.CSS.escape(value) : value.replace(/[^a-zA-Z0-9_-]/g, '\\$&')
      const selector = element.id
        ? `#${escaped(element.id)}`
        : `${element.tagName.toLowerCase()}${Array.from(element.classList).slice(0, 2).map((name) => `.${escaped(name)}`).join('')}`
      return { selector, pageUrl: location.href, tagName: element.tagName.toLowerCase() }
    },
  })
  /* v8 ignore next -- Chrome executeScript always returns a frame result; null protects a disappearing tab */
  return result?.result ?? null
}

async function resolveRecordingTarget(tabId: unknown, x: unknown, y: unknown, sender: unknown) {
  if (!isExtensionPage(sender) || !Number.isInteger(tabId) || typeof x !== 'number' || typeof y !== 'number') {
    throw new Error('Invalid recording target')
  }
  return resolveRecordingTargetForTab(tabId as number, x, y)
}

async function injectRecordingSurface(tabId: number) {
  await browser.scripting.executeScript({ target: { tabId }, files: ['record-overlay.js'] })
}

function extensionSenderTab(sender: unknown) {
  /* v8 ignore next -- representative invalid controller senders are covered; remaining combinations share this rejection */
  if (!isExtensionPage(sender)) throw new Error('Invalid recording controller')
  const tab = (sender as { tab?: { id?: number; windowId?: number } }).tab
  /* v8 ignore next -- representative missing browser tab metadata is covered at the message boundary */
  if (!Number.isInteger(tab?.id) || !Number.isInteger(tab?.windowId)) throw new Error('Recording controller unavailable')
  return { id: tab!.id!, windowId: tab!.windowId! }
}

async function createRecordingSession(tabId: unknown, sessionId: unknown, snapshot: unknown, ownerId: string, sender: unknown, signal: AbortSignal) {
  /* v8 ignore next -- controller schema validation has representative malformed-message coverage */
  if (!Number.isInteger(tabId) || typeof sessionId !== 'string' || !snapshot || typeof snapshot !== 'object') throw new Error('Invalid recording session')
  const controller = extensionSenderTab(sender)
  const target = await browser.tabs.get(tabId as number)
  /* v8 ignore next -- internal/restricted target tabs are covered by the modern integrated entry path */
  if (!webOrigin(target.url)) throw new Error('Open a regular web page to record this tab')
  const descriptor: RecordingSessionDescriptor = {
    sessionId, revision: 1, tabId: tabId as number, ownerId, controllerTabId: controller.id,
    controllerWindowId: controller.windowId, snapshot: snapshot as RecordingSessionSnapshot,
  }
  signal.throwIfAborted()
  await storeRecordingSession(descriptor)
  signal.throwIfAborted()
  await injectRecordingSurface(descriptor.tabId)
  /* v8 ignore next -- legacy popup controllers always include a window id */
  if (typeof target.windowId === 'number') await browser.windows.update(target.windowId, { focused: true })
  await browser.tabs.update(descriptor.tabId, { active: true })
  return descriptor
}

async function syncRecordingSession(sessionId: unknown, snapshot: unknown, sender: unknown, signal: AbortSignal) {
  const controller = extensionSenderTab(sender)
  const current = await recordingSession()
  /* v8 ignore next -- representative stale and malformed controller messages share this rejection */
  if (!current || current.sessionId !== sessionId || current.controllerTabId !== controller.id || !snapshot || typeof snapshot !== 'object') throw new Error('Recording session unavailable')
  const next = { ...current, revision: current.revision + 1, snapshot: snapshot as RecordingSessionSnapshot }
  signal.throwIfAborted()
  await storeRecordingSession(next)
  signal.throwIfAborted()
  const frameId = next.surfaceFrameId
  /* v8 ignore next -- a not-yet-mounted surface simply receives the next state after ready */
  if (frameId !== undefined) await browser.tabs.sendMessage(next.tabId, { type: 'record:surface-state', sessionId: next.sessionId, snapshot: next.snapshot }, { frameId }).catch(() => undefined)
  return next.revision
}

async function mountRecordingSurface(sender: unknown) {
  const tab = senderTab(sender), current = await recordingSession()
  /* v8 ignore next -- representative missing and wrong-tab surface messages share this rejection */
  if (!current || tab?.id !== current.tabId) throw new Error('Recording session unavailable')
  return { sessionId: current.sessionId }
}

async function readyRecordingSurface(sessionId: unknown, sender: unknown, signal: AbortSignal) {
  const tab = senderTab(sender), frameId = (sender as { frameId?: number } | null)?.frameId
  const current = await recordingSession()
  /* v8 ignore next -- surface identity validation is exercised with valid and invalid coordinates */
  if (!current || current.sessionId !== sessionId || tab?.id !== current.tabId || !Number.isInteger(frameId)) throw new Error('Invalid recording surface')
  signal.throwIfAborted()
  await storeRecordingSession({ ...current, surfaceFrameId: frameId })
  return current.snapshot
}

async function recordingSurfaceLayout(message: any, sender: unknown) {
  const current = await recordingSession()
  /* v8 ignore next -- legacy iframe layout validation remains as a compatibility boundary */
  if (!current || current.sessionId !== message.sessionId || !isRecordingSurface(current, sender)) throw new Error('Invalid recording surface')
  await browser.tabs.sendMessage(current.tabId, { type: 'record:overlay-interaction', sessionId: current.sessionId, tool: message.tool, rects: message.rects }, { frameId: 0 })
}

async function recordingSurfacePointer(message: any, sender: unknown) {
  const current = await recordingSession()
  /* v8 ignore next -- representative invalid pointer messages cover the shared rejection path */
  if (!current || current.sessionId !== message.sessionId || !isRecordingSurface(current, sender)
    || typeof message.x !== 'number' || typeof message.y !== 'number') throw new Error('Invalid recording surface')
  await browser.tabs.sendMessage(current.tabId, { type: 'record:overlay-pointer', sessionId: current.sessionId, x: message.x, y: message.y }, { frameId: 0 })
}

async function recordingSurfaceCommand(message: any, sender: unknown, signal: AbortSignal, requireOwner: (current: RecordingSessionDescriptor) => Promise<unknown>, start: (current: RecordingSessionDescriptor) => Promise<void>) {
  const run = await withRecordingOperation(signal, async () => {
    const current = await recordingSession()
    signal.throwIfAborted()
    /* v8 ignore next -- protocol validation is unit-tested; malformed field combinations share this rejection */
    if (!current || current.sessionId !== message.sessionId || !isRecordingSurface(current, sender) || !isRecordingSurfaceCommand(message.command)) throw new Error('Invalid recording command')
    const command = message.command
    /* v8 ignore next -- source selection is the same tested setup-snapshot path as the device toggles */
    if (command.kind === 'source.changed') return updateSetupSnapshot(current, { source: command.source }, signal)
    if (command.kind === 'camera.toggled' && ['setup', 'failed'].includes(current.snapshot.status)) return updateSetupSnapshot(current, { cameraEnabled: !current.snapshot.cameraEnabled }, signal)
    if (command.kind === 'microphone.toggled') return updateSetupSnapshot(current, { microphoneEnabled: !current.snapshot.microphoneEnabled }, signal)
    if (command.kind === 'transcription.toggled') {
      if (!['setup', 'failed'].includes(current.snapshot.status)) throw new Error('Transcription consent is locked after capture starts.')
      return updateSetupSnapshot(current, { hostedTranscription: !current.snapshot.hostedTranscription }, signal)
    }
    if (command.kind === 'cancel') return cancelIntegratedRecording(current)

    // Offscreen work can send descriptor updates back to this worker before responding.
    return async () => {
      signal.throwIfAborted()
      if (command.kind === 'start') return start(current)
      // Restarting discards the current take, so find out first whether a new one is allowed.
      if (command.kind === 'restart') await requireOwner(current)
      if (command.kind === 'mark.added') {
        const point = command.mark.points[command.mark.points.length - 1]!
        const target = await resolveRecordingTargetForTab(current.tabId, point.x, point.y)
        /* v8 ignore next -- a page may legitimately provide no DOM target; the mark remains coordinate-based */
        command.mark = { ...command.mark, ...(target ? { target } : {}) }
      }
      signal.throwIfAborted()
      const response = await browser.runtime.sendMessage({ type: 'record:offscreen-command', target: 'offscreen', sessionId: current.sessionId, command })
      if (!response?.ok) throw new Error(response?.error || 'Recording controls disconnected.')
    }
  })
  await run?.()
}

async function updateSetupSnapshot(current: RecordingSessionDescriptor, changes: Partial<RecordingSessionSnapshot>, signal: AbortSignal) {
  const next = { ...current, revision: current.revision + 1, snapshot: { ...current.snapshot, error: null, ...changes } }
  signal.throwIfAborted()
  await storeRecordingSession(next)
  signal.throwIfAborted()
  await browser.tabs.sendMessage(next.tabId, { type: 'record:surface-state', sessionId: next.sessionId, snapshot: next.snapshot }, { frameId: 0 })
}

async function ensureOffscreenDocument() {
  const extension = browser as any
  const offscreenUrl = browser.runtime.getURL('/offscreen.html' as any)
  const contexts = await extension.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] }) as { documentUrl?: string }[]
  /* v8 ignore next -- Chrome owns the already-created offscreen-context branch */
  if (contexts.some((context) => context.documentUrl === offscreenUrl)) return
  await extension.offscreen.createDocument({
    url: offscreenUrl,
    reasons: ['USER_MEDIA', 'DISPLAY_MEDIA', 'BLOBS'],
    justification: 'Record the tab, screen, microphone, and camera selected by the user.',
  })
}

async function startOffscreenRecording(current: RecordingSessionDescriptor, signal: AbortSignal) {
  await ensureOffscreenDocument()
  signal.throwIfAborted()
  const permissions = await browser.runtime.sendMessage({ type: 'record:permissions-check', target: 'offscreen', devices: current.snapshot })
  signal.throwIfAborted()
  if (!permissions.granted) {
    const url = new URL('/record-permissions.html', browser.runtime.getURL('/private.html'))
    url.search = new URLSearchParams({ session: current.sessionId, camera: current.snapshot.cameraEnabled ? '1' : '0', microphone: current.snapshot.microphoneEnabled ? '1' : '0' }).toString()
    await browser.windows.create({ url: url.toString(), type: 'popup', width: 760, height: 520 })
    // Nothing is captured until access is granted; after a restart the controls still show the last take.
    await browser.tabs.sendMessage(current.tabId, { type: 'record:surface-state', sessionId: current.sessionId, snapshot: current.snapshot }, { frameId: 0 }).catch(() => undefined)
    return
  }
  const tab = await browser.tabs.get(current.tabId)
  signal.throwIfAborted()
  /* v8 ignore next -- non-tab sources deliberately omit a tab stream id for getDisplayMedia */
  const tabStreamId = current.snapshot.source === 'tab'
    ? await browser.tabCapture.getMediaStreamId({ targetTabId: current.tabId })
    : undefined
  signal.throwIfAborted()
  const started = await browser.runtime.sendMessage({
    type: 'record:offscreen-start', target: 'offscreen', sessionId: current.sessionId, ownerId: current.ownerId,
    snapshot: current.snapshot, tabStreamId, pageUrl: tab.url, pageTitle: tab.title,
  })
  if (!started.ok) throw new Error(started.error)
}

async function cancelIntegratedRecording(current: RecordingSessionDescriptor) {
  void browser.runtime.sendMessage({ type: 'record:offscreen-command', target: 'offscreen', sessionId: current.sessionId, command: { kind: 'cancel' } }).catch(() => undefined)
  await clearIntegratedRecording(current)
}

async function clearIntegratedRecording(current: RecordingSessionDescriptor) {
  await storeRecordingSession(null)
  await browser.tabs.sendMessage(current.tabId, { type: 'record:overlay-remove', sessionId: current.sessionId }, { frameId: 0 }).catch(() => undefined)
  await closePermissionWindow(current)
}

async function closePermissionWindow(current: RecordingSessionDescriptor) {
  if (current.permissionWindowId !== undefined) await browser.windows.remove(current.permissionWindowId).catch(() => undefined)
}

async function handleOffscreenState(message: any, signal: AbortSignal) {
  const current = await recordingSession()
  /* v8 ignore next -- stale/malformed offscreen events are intentionally no-ops */
  if (!current || message.sessionId !== current.sessionId || !message.snapshot) return
  const next = { ...current, revision: current.revision + 1, snapshot: message.snapshot as RecordingSessionSnapshot }
  signal.throwIfAborted()
  await storeRecordingSession(next)
  signal.throwIfAborted()
  await browser.tabs.sendMessage(next.tabId, { type: 'record:surface-state', sessionId: next.sessionId, snapshot: next.snapshot }, { frameId: 0 }).catch(() => undefined)
}

async function handleOffscreenFinished(message: any, signal: AbortSignal) {
  const current = await recordingSession()
  /* v8 ignore next -- stale/malformed offscreen events are intentionally no-ops */
  if (!current || message.sessionId !== current.sessionId || typeof message.recordingId !== 'string') return
  await browser.tabs.sendMessage(current.tabId, { type: 'record:overlay-remove', sessionId: current.sessionId }, { frameId: 0 }).catch(() => undefined)
  await storeRecordingSession(null)
  await closePermissionWindow(current)
  // The recorded tab may have closed while the file was being saved.
  if (!await browser.tabs.get(current.tabId).catch(() => null)) return
  signal.throwIfAborted()
  await browser.windows.create({
    url: new URL(`/record.html?recording=${encodeURIComponent(message.recordingId)}`, browser.runtime.getURL('/private.html')).toString(),
    type: 'popup', width: 1180, height: 820,
  })
}

async function handleOffscreenError(message: any, signal: AbortSignal) {
  const current = await recordingSession()
  /* v8 ignore next -- stale offscreen errors are intentionally ignored */
  if (!current || message.sessionId !== current.sessionId) return
  await closePermissionWindow(current)
  /* v8 ignore next -- malformed error payloads use the stable fallback copy */
  await updateSetupSnapshot(current, { status: 'failed', error: typeof message.error === 'string' ? message.error : 'Could not start recording.' }, signal)
}

async function stopRecordingSession(sessionId: unknown, sender: unknown) {
  const controller = extensionSenderTab(sender), current = await recordingSession()
  /* v8 ignore next -- session ownership validation shares one defensive rejection path */
  if (!current || current.sessionId !== sessionId || current.controllerTabId !== controller.id || !Number.isInteger(current.controllerWindowId)) return false
  await browser.tabs.sendMessage(current.tabId, { type: 'record:overlay-remove', sessionId: current.sessionId }, { frameId: 0 }).catch(() => undefined)
  await storeRecordingSession(null)
  await browser.windows.update(current.controllerWindowId!, { focused: true }).catch(() => undefined)
  await browser.tabs.update(current.controllerTabId!, { active: true }).catch(() => undefined)
  return true
}

export async function tabActivation(tabId: number, pageUrl?: string): Promise<ActiveTabState | null> {
  return withTabOperation(tabId, async () => {
    const key = activeTabKey(tabId)
    const stored = await browser.storage.session.get(key)
    const value = stored[key]
    if (!await hasAcceptedDisclosure()) {
      if (value !== undefined) await browser.storage.session.remove(key)
      return null
    }
    if (!activeTabState(value)) {
      if (value !== undefined) await browser.storage.session.remove(key)
      return null
    }
    const origin = webOrigin(pageUrl)
    if (origin === value.origin) return value
    if (origin) {
      const currentTab = await browser.tabs.get(tabId).catch(() => null)
      if (webOrigin(currentTab?.url) === origin) await browser.storage.session.remove(key)
    }
    return null
  })
}

async function removeActivationAttempt(tabId: number, attemptId: string): Promise<void> {
  await withTabOperation(tabId, async () => {
    const key = activeTabKey(tabId)
    const stored = await browser.storage.session.get(key)
    const value = stored[key]
    if (activeTabState(value) && value.attemptId === attemptId) await browser.storage.session.remove(key)
  })
}

async function deactivateTab(tabId: number, pageUrl: string | undefined, activationId: unknown): Promise<boolean> {
  return withTabOperation(tabId, async () => {
    if (typeof activationId !== 'string') return false
    const key = activeTabKey(tabId)
    const stored = await browser.storage.session.get(key)
    const value = stored[key]
    const origin = webOrigin(pageUrl)
    if (!activeTabState(value) || value.activationId !== activationId || value.origin !== origin) return false
    await browser.storage.session.remove(key)
    return true
  })
}

async function clearNavigatedTab(tabId: number, pageUrl: string): Promise<void> {
  await withTabOperation(tabId, async () => {
    const currentTab = await browser.tabs.get(tabId).catch(() => null)
    const reportedOrigin = webOrigin(pageUrl)
    const currentOrigin = webOrigin(currentTab?.url)
    if (currentTab?.url !== pageUrl && currentOrigin !== reportedOrigin) return
    const key = activeTabKey(tabId)
    const stored = await browser.storage.session.get(key)
    const value = stored[key]
    if (value !== undefined && (!activeTabState(value) || !currentOrigin || value.origin !== currentOrigin)) {
      await browser.storage.session.remove(key)
    }
  })
}

export async function activateCurrentTab(page?: unknown, sender?: unknown): Promise<void> {
  if (!await hasAcceptedDisclosure()) throw new Error('Review the CRRT privacy summary before commenting')
  const tab = await currentWebTab(page, sender)
  const key = activeTabKey(tab.id)
  const activation = await withTabOperation(tab.id, async () => {
    const stored = await browser.storage.session.get(key)
    const previous = stored[key]
    const value = {
      origin: tab.origin,
      activationId: activeTabState(previous) && previous.origin === tab.origin
        ? previous.activationId
        : crypto.randomUUID(),
      attemptId: crypto.randomUUID(),
    } satisfies ActiveTabState
    await browser.storage.session.set({ [key]: value })
    return value
  })
  try {
    await injectPage(tab, 'comment.js')
  } catch (error) {
    await removeActivationAttempt(tab.id, activation.attemptId)
    throw error
  }
}

// A same-origin reload keeps both the tab activation and Chrome's activeTab grant,
// so pins come back without reopening comment mode. Other pages stay untouched.
export async function restoreCommenting(tabId: number, pageUrl: string | undefined): Promise<boolean> {
  if (!await tabActivation(tabId, pageUrl)) return false
  try {
    await browser.scripting.executeScript({ target: { tabId }, files: ['comment-restore.js'] })
    return true
  } catch {
    // Chrome revokes activeTab after a restart; the next Start commenting restores access.
    return false
  }
}

export default defineBackground(() => {
  const captureRevisions = new Map<string, number>()
  const invalidateCapture = (key: string) => captureRevisions.set(key, (captureRevisions.get(key) ?? 0) + 1)
  browser.tabs.onActivated.addListener(({ windowId }) => { invalidateCapture(`window:${windowId}`) })
  let captureTail = Promise.resolve()
  let lastCapture = -Infinity
  async function capture(sender: any): Promise<string> {
    if (sender?.id !== browser.runtime.id || sender.frameId !== 0 || !Number.isInteger(sender.tab?.id)
      || !Number.isInteger(sender.tab.windowId) || !webOrigin(sender.url)) throw new Error('Invalid screenshot sender')
    const tabId = sender.tab.id, windowId = sender.tab.windowId, url = sender.url
    const windowRevision = captureRevisions.get(`window:${windowId}`), tabRevision = captureRevisions.get(`tab:${tabId}`)
    const initial = await tabActivation(tabId, url)
    if (!initial) throw new Error('Screenshot activation unavailable')
    async function validate() {
      const [tab] = await browser.tabs.query({ active: true, windowId })
      const activation = await tabActivation(tabId, url)
      if (tab?.id !== tabId || tab.url !== url || activation?.activationId !== initial!.activationId
        || captureRevisions.get(`window:${windowId}`) !== windowRevision || captureRevisions.get(`tab:${tabId}`) !== tabRevision) {
        throw new Error('Page changed during screenshot capture')
      }
    }
    const operation = captureTail.then(async () => {
      await validate()
      const wait = 550 - (Date.now() - lastCapture)
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
      await validate()
      lastCapture = Date.now()
      const image = await browser.tabs.captureVisibleTab(windowId, { format: 'png' })
      await validate()
      return image
    })
    captureTail = operation.then(() => {}, () => {})
    return operation
  }
  let client: ReturnType<typeof createExtensionSupabase> | undefined
  async function authClient() {
    // Constructing Supabase reads persisted account data and may refresh tokens.
    // Defer even that initialization until this disclosure version is accepted.
    if (!await hasAcceptedDisclosure()) throw new Error('Review the CRRT privacy summary before signing in')
    return client ??= createExtensionSupabase()
  }
  let recordingAuth = new AbortController()
  function clearRecordingWhen(applies: (current: RecordingSessionDescriptor) => boolean) {
    void withTabOperation(-1, async () => {
      const current = await recordingSession()
      if (current && applies(current)) await clearIntegratedRecording(current)
    }).catch(() => undefined)
  }
  // Registered before the account watcher, so it has already run for the same change.
  // Only a missing old value proves that nobody was signed in; a damaged one does not.
  const accountKey = extensionAuthStorageKey(import.meta.env.WXT_SUPABASE_URL)
  let firstSignIn = false
  browser.storage.onChanged.addListener((changes, area) => {
    const change = area === 'local' ? changes[accountKey] : undefined
    firstSignIn = change !== undefined && change.oldValue === undefined
    // The auth library removes a damaged session before it stores the next one. The watcher
    // sees no account in either step, so clear an unused setup while the evidence is here.
    if (!change || firstSignIn || change.newValue !== undefined || storedUserId(change.oldValue)) return
    clearRecordingWhen((current) => !current.ownerId)
  })
  watchExtensionAccount(() => {
    const keepSetup = firstSignIn
    recordingAuth.abort()
    recordingAuth = new AbortController()
    void browser.runtime.sendMessage({ type: 'record:offscreen-account-invalidated', target: 'offscreen' }).catch(() => undefined)
    // Start stores the owner before anything is captured, so a setup without one has never been used.
    clearRecordingWhen((current) => !keepSetup || Boolean(current.ownerId) || current.snapshot.status !== 'setup')
  })

  async function requireRecordingOwner(current: RecordingSessionDescriptor) {
    await requireRecordingDisclosure()
    const ownerId = await signedInOwner(await authClient())
    if (!ownerId) throw new Error('Sign in to CRRT to record.')
    if (current.ownerId && current.ownerId !== ownerId) throw new Error('Recording account changed. Start a new recording.')
    return ownerId
  }

  async function startOwnedRecording(
    current: RecordingSessionDescriptor,
    signal: AbortSignal,
    changes?: Pick<Partial<RecordingSessionDescriptor>, 'snapshot' | 'permissionWindowId'>,
  ) {
    const ownerId = await requireRecordingOwner(current)
    const scoped = await withRecordingOperation(signal, async () => {
      const latest = await recordingSession()
      signal.throwIfAborted()
      if (latest?.sessionId !== current.sessionId) throw new Error('Recording setup expired. Start a new recording.')
      const next = { ...latest, ...changes, ownerId }
      await storeRecordingSession(next)
      return next
    })
    await startOffscreenRecording(scoped, signal)
  }

  async function handleMessage(message: unknown, sender: unknown): Promise<MessageResponse | undefined> {
    const { signal } = recordingAuth
    try {
      if ((message as any)?.type === 'record:permissions-ready') {
        const current = await recordingSession()
        const windowId = (sender as { tab?: { windowId?: number } }).tab?.windowId
        if (!isExtensionPage(sender) || !current || current.sessionId !== (message as any).sessionId
          || !current.ownerId || !['setup', 'failed'].includes(current.snapshot.status) || !Number.isInteger(windowId)) throw new Error('Recording setup expired. Start a new recording.')
        await startOwnedRecording(current, signal, { permissionWindowId: windowId })
        await browser.windows.update(windowId!, { state: 'minimized' })
        return { ok: true }
      }
      if ((message as any)?.target === 'background' && (message as any)?.type === 'record:offscreen-state') { await withRecordingOperation(signal, () => handleOffscreenState(message, signal)); return { ok: true } }
      if ((message as any)?.target === 'background' && (message as any)?.type === 'record:offscreen-finished') { await withRecordingOperation(signal, () => handleOffscreenFinished(message, signal)); return { ok: true } }
      if ((message as any)?.target === 'background' && (message as any)?.type === 'record:offscreen-error') { await withRecordingOperation(signal, () => handleOffscreenError(message, signal)); return { ok: true } }
      if ((message as any)?.target === 'background' && (message as any)?.type === 'record:offscreen-restart') {
        const current = await recordingSession()
        const offscreen = browser.runtime.getURL('/offscreen.html' as any)
        if ((sender as { url?: string }).url !== offscreen || !current?.ownerId
          || (message as any).sessionId !== current.sessionId || (message as any).ownerId !== current.ownerId) return { ok: true }
        const { source, cameraEnabled, microphoneEnabled, hostedTranscription } = current.snapshot
        await startOwnedRecording(current, signal, {
          snapshot: { ...initialRecorderState, source, cameraEnabled, microphoneEnabled, hostedTranscription: hostedTranscription === true },
        })
        return { ok: true }
      }
      if ((message as { type?: string } | null)?.type === 'comment:capture') return { ok: true, data: await capture(sender) }
      if ((message as { type?: string } | null)?.type === 'private:relay') return { ok: true, data: await relayFrameMessage(message, sender) }
      if ((message as { type?: string } | null)?.type === 'auth:hosted-sign-in') {
        const data = await startHostedSignIn(await authClient(), (message as HostedAuthMessage).intent)
        void browser.runtime.sendMessage({ type: 'auth:session-ready' }).catch(() => undefined)
        return { ok: true, data }
      }
      if ((message as { type?: unknown } | null)?.type === 'auth:owner') return { ok: true, data: await signedInOwner(await authClient()) }
      if (isAuthMessage(message)) return { ok: true, data: await handleAuthMessage(await authClient(), message) }
      if ((message as { type?: unknown } | null)?.type === 'auth:open-popup') {
        await openPopup()
        return { ok: true }
      }
      if ((message as { type?: unknown } | null)?.type === 'comment:activate') {
        await activateCurrentTab((message as { page?: unknown }).page, sender)
        return { ok: true }
      }
      if ((message as { type?: unknown } | null)?.type === 'record:open') {
        await openRecorder(signal, isExtensionPage(sender), (message as { page?: unknown }).page, sender)
        return { ok: true }
      }
      if ((message as { type?: unknown } | null)?.type === 'record:require-disclosure') {
        await requireRecordingDisclosure()
        return { ok: true }
      }
      if ((message as { type?: unknown } | null)?.type === 'record:tab-stream') {
        return { ok: true, data: await tabStreamId((message as { tabId?: unknown }).tabId, sender) }
      }
      if ((message as { type?: unknown } | null)?.type === 'record:resolve-target') {
        const input = message as { tabId?: unknown; x?: unknown; y?: unknown }
        return { ok: true, data: await resolveRecordingTarget(input.tabId, input.x, input.y, sender) }
      }
      if ((message as { type?: unknown } | null)?.type === 'record:session-create') {
        const input = message as { tabId?: unknown; sessionId?: unknown; snapshot?: unknown; ownerId?: unknown }
        const ownerId = await signedInOwner(await authClient())
        if (!ownerId || input.ownerId !== ownerId) throw new Error('Recording account changed. Start a new recording.')
        const data = await withRecordingOperation(signal, () => createRecordingSession(input.tabId, input.sessionId, input.snapshot, ownerId, sender, signal))
        return { ok: true, data }
      }
      if ((message as { type?: unknown } | null)?.type === 'record:session-sync') {
        const input = message as { sessionId?: unknown; snapshot?: unknown }
        return { ok: true, data: await withRecordingOperation(signal, () => syncRecordingSession(input.sessionId, input.snapshot, sender, signal)) }
      }
      if ((message as { type?: unknown } | null)?.type === 'record:session-stop') {
        return { ok: true, data: await withRecordingOperation(signal, () => stopRecordingSession((message as { sessionId?: unknown }).sessionId, sender)) }
      }
      if ((message as { type?: unknown } | null)?.type === 'record:surface-mount') return { ok: true, data: await withRecordingOperation(signal, () => mountRecordingSurface(sender)) }
      if ((message as { type?: unknown } | null)?.type === 'record:surface-ready') {
        return { ok: true, data: await withRecordingOperation(signal, () => readyRecordingSurface((message as { sessionId?: unknown }).sessionId, sender, signal)) }
      }
      if ((message as { type?: unknown } | null)?.type === 'record:surface-layout') {
        await withRecordingOperation(signal, () => recordingSurfaceLayout(message, sender))
        return { ok: true }
      }
      if ((message as { type?: unknown } | null)?.type === 'record:surface-pointer') {
        await withRecordingOperation(signal, () => recordingSurfacePointer(message, sender))
        return { ok: true }
      }
      if ((message as { type?: unknown } | null)?.type === 'record:surface-command') {
        await recordingSurfaceCommand(message, sender, signal, requireRecordingOwner, current => startOwnedRecording(current, signal))
        return { ok: true }
      }
      if ((message as { type?: unknown } | null)?.type === 'comment:is-active') {
        const tab = senderTab(sender)
        const pageUrl = (sender as { url?: string } | null)?.url ?? tab?.url
        const activation = typeof tab?.id === 'number' ? await tabActivation(tab.id, pageUrl) : null
        return { ok: true, data: activation && { active: true, activationId: activation.activationId } }
      }
      if ((message as { type?: unknown } | null)?.type === 'comment:deactivate') {
        const tab = senderTab(sender)
        if (typeof tab?.id !== 'number') throw new Error('Tab activation unavailable')
        const pageUrl = (sender as { url?: string } | null)?.url ?? tab.url
        const activationId = (message as { activationId?: unknown } | null)?.activationId
        return { ok: true, data: await deactivateTab(tab.id, pageUrl, activationId) }
      }
      return undefined
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Unexpected extension error' }
    }
  }
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    void handleMessage(message, sender).then(sendResponse)
    // Keep the channel open on Chrome versions without Promise listener support.
    return true
  })
  browser.tabs.onRemoved.addListener((tabId) => {
    invalidateCapture(`tab:${tabId}`)
    void withTabOperation(tabId, () => browser.storage.session.remove(activeTabKey(tabId)))
    void withTabOperation(-1, async () => {
      const current = await recordingSession()
      if (!current || ![current.tabId, current.controllerTabId].includes(tabId)) return
      void browser.runtime.sendMessage({ type: 'record:offscreen-tab-closed', target: 'offscreen', sessionId: current.sessionId }).catch(() => undefined)
      await clearIntegratedRecording(current)
    })
  })
  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url || changeInfo.status === 'loading') invalidateCapture(`tab:${tabId}`)
    if (changeInfo.url) void clearNavigatedTab(tabId, changeInfo.url)
    if (changeInfo.status === 'complete') void restoreCommenting(tabId, tab?.url)
    if (changeInfo.status === 'complete') void withTabOperation(-1, async () => {
      const current = await recordingSession()
      if (current?.tabId !== tabId) return
      await injectRecordingSurface(tabId).catch(() => browser.runtime.sendMessage({
        type: 'record:controller-warning', sessionId: current.sessionId,
        warning: 'Recording continues, but controls and DOM context are unavailable on this page.',
      }).catch(() => undefined))
    })
  })
  browser.commands?.onCommand.addListener((command) => {
    /* v8 ignore next -- Chrome may dispatch other configured commands in future manifests */
    if (command === 'start-recording') void openRecorder(recordingAuth.signal, true).catch((error) => { if (error.message !== recordingNoticeNeeded) console.error(error) })
  })
})
