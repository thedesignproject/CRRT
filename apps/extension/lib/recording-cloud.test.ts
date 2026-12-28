import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import type { LocalRecording } from './recording'
vi.hoisted(() => vi.stubEnv('WXT_API_BASE', 'https://record-api.test/api'))
const mocks = vi.hoisted(() => ({ auth: vi.fn(), request: vi.fn(), upload: vi.fn(), multipart: vi.fn(), save: vi.fn(), get: vi.fn() }))
vi.mock('wxt/browser', () => ({ browser: { runtime: { sendMessage: mocks.auth } } }))
vi.mock('../../../shared/record/client', () => ({ recordRequest: mocks.request }))
vi.mock('./recording-store', () => ({ saveLocalRecording: mocks.save, getLocalRecording: mocks.get }))
vi.mock('./recording-upload', () => ({ uploadRecordingArtifact: mocks.upload }))
vi.mock('./recording-multipart', () => ({ uploadMultipart: mocks.multipart }))
import { attachRecordingProject, isMissingCloudRecording, ownerRecordRequest, readRecordingPlayback, recordingManifest, recordingToken, syncRecording } from './recording-cloud'
import { recordingManifestBytes } from './recording-manifest'
afterAll(() => vi.unstubAllEnvs())
const local = (): LocalRecording => ({ ownerId: 'owner', id: crypto.randomUUID(), title: 'Capture', source: 'tab', status: 'ready', durationMs: 3000, createdAt: '2026-10-30', authorName: 'You', transcript: [], transcriptionStatus: 'processing', screenBlob: new Blob(['video']), cameraBlob: new Blob(['camera']), audioBlob: new Blob(['audio']), hostedTranscription: true, marks: [{ id: crypto.randomUUID(), atMs: 1000, type: 'text', text: 'Note', pinNumber: 1, points: [{ x: 10, y: 50 }], target: { selector: '#save', pageUrl: 'https://page.test/secret?token=private' } }] })
beforeEach(() => {
  vi.clearAllMocks(); mocks.get.mockResolvedValue(undefined)
  mocks.auth.mockResolvedValue({ ok: true, data: { accessToken: 'owner-token', userId: 'owner' } })
  mocks.save.mockResolvedValue(undefined); mocks.upload.mockResolvedValue(undefined)
  mocks.request.mockImplementation(async (_base, path) => {
    if (path === 'recordings') return { recording: { id: crypto.randomUUID(), authorId: 'owner' }, shareId: 'share' }
    if (path.endsWith('/complete')) throw new Error('not uploaded yet')
    return { protocol: 'tus', headers: {} }
  })
})
it('converts percentage geometry and strips private URL queries in a stable manifest', async () => {
  const input = local(), manifest = await recordingManifest(input)
  expect(manifest.events[0]).toMatchObject({ sequence: 0, mark: { points: [{ x: .1, y: .5 }], text: 'Note', pinNumber: 1 }, target: { pageUrl: 'https://page.test/secret' } })
  expect(manifest.artifacts.map(a => [a.kind, a.mime, a.bytes, a.offsetMs])).toEqual([['screen', 'video/webm', 5, 0], ['camera', 'video/webm', 6, 0], ['audio', 'audio/webm', 5, 0]])
  expect(manifest.artifacts[0].sha256).toHaveLength(64)
  const screen = await recordingManifest({ ...input, source: 'screen', cameraBlob: undefined, audioBlob: new Blob(), marks: [{ ...input.marks[0], text: undefined, pinNumber: undefined }] })
  expect(screen.events[0]).not.toHaveProperty('target')
  expect(screen.artifacts).toHaveLength(1)
})
it('normalizes real performance-clock fractions to the integer API timeline', async () => {
  const input = local()
  input.durationMs = 46780.456789
  input.marks[0].atMs = 37780.987654
  const manifest = await recordingManifest(input)
  expect(manifest.durationMs).toBe(46780)
  expect(manifest.events[0].atMs).toBe(37781)
})
it('shortens imported generated titles before creation without changing the complete note', async () => {
  const input = local(); input.title = 'n'.repeat(2000); input.marks[0].text = input.title
  mocks.request.mockImplementation(async (_base, path, _token, body) => {
    if (path === 'recordings') {
      expect(body.title).toBe('n'.repeat(240))
      return { recording: { id: 'server', authorId: 'owner' }, shareId: 'share' }
    }
    return {}
  })
  const result = await syncRecording(input, vi.fn())
  expect(result.title).toHaveLength(240)
  expect(result.cloud!.manifest.events[0].mark!.text).toHaveLength(2000)
})
it('repairs an oversized staged manifest before retrying finalization and preserves every uploaded artifact ID', async () => {
  const input = local(), manifest = await recordingManifest(input)
  manifest.events = Array.from({ length: 50 }, (_, sequence) => ({ id: crypto.randomUUID(), sequence, atMs: sequence, kind: 'mark', mark: { type: 'draw', points: Array.from({ length: 2048 }, (_, i) => ({ x: i / 2049, y: (i % 19) / 19 })) } }))
  expect(recordingManifestBytes(manifest)).toBeGreaterThan(1_048_576)
  const ids = manifest.artifacts.map(a => a.id)
  input.cloud = { id: 'server', authorId: 'owner', shareId: 'share', manifest, uploads: Object.fromEntries(ids.map(id => [id, { complete: true }])) }
  mocks.request.mockImplementation(async (_base, path, _token, body) => {
    if (path.endsWith('/finalize')) expect(recordingManifestBytes(body)).toBeLessThan(1_048_576)
    return {}
  })
  const result = await syncRecording(input, vi.fn())
  expect(result.cloud!.finalized).toBe(true)
  expect(result.cloud!.manifest.artifacts.map(a => a.id)).toEqual(ids)
  expect(mocks.upload).not.toHaveBeenCalled()
})
it('does not rewrite a large previously accepted manifest when retrying a lost finalization response', async () => {
  const input = local(), manifest = await recordingManifest(input)
  manifest.events = Array.from({ length: 420 }, (_, sequence) => ({ id: crypto.randomUUID(), sequence, atMs: sequence, kind: 'mark', mark: { type: 'text', text: 'x'.repeat(2000), points: [{ x: .5, y: .5 }] } }))
  expect(recordingManifestBytes(manifest)).toBeGreaterThan(900_000)
  expect(recordingManifestBytes(manifest)).toBeLessThanOrEqual(1_048_576)
  const original = JSON.stringify(manifest)
  input.cloud = { id: 'server', authorId: 'owner', shareId: 'share', manifest, uploads: Object.fromEntries(manifest.artifacts.map(a => [a.id, { complete: true }])) }
  mocks.request.mockResolvedValue({})
  await syncRecording(input, vi.fn())
  expect(JSON.stringify(mocks.request.mock.calls.find(call => call[1].endsWith('/finalize'))![3])).toBe(original)
})
it('resamples long persisted strokes into uploadable geometry while preserving their endpoints and local copy', async () => {
  const input = local()
  input.marks[0].points = Array.from({ length: 10000 }, (_, i) => ({ x: i / 100, y: 50 }))
  const manifest = await recordingManifest(input)
  const points = manifest.events[0].mark!.points
  expect(points).toHaveLength(2048)
  expect(points[0]).toEqual({ x: 0, y: .5 })
  expect(points[points.length - 1].x).toBeCloseTo(.9999)
  expect(points[points.length - 1].y).toBe(.5)
  expect(input.marks[0].points).toHaveLength(10000)
})
it('uploads persisted edge-crossing drawings with bounded coordinates without changing local marks', async () => {
  const input = local()
  input.marks[0].points = [{ x: -30, y: 120 }, { x: 150, y: -10 }]
  const manifest = await recordingManifest(input)
  expect(manifest.events[0].mark!.points).toEqual([{ x: 0, y: 1 }, { x: 1, y: 0 }])
  expect(input.marks[0].points[0]).toEqual({ x: -30, y: 120 })
  mocks.request.mockImplementation(async (_base, path) => path === 'recordings' ? { recording: { id: crypto.randomUUID(), authorId: 'owner' }, shareId: 'share' } : {})
  await expect(syncRecording(input, vi.fn())).resolves.toMatchObject({ cloud: { finalized: true } })
})
it.each([null, { ok: false }, { ok: true }, { ok: true, data: {} }])('requires a real session: %j', async response => {
  mocks.auth.mockResolvedValue(response)
  await expect(recordingToken()).rejects.toThrow('Sign in')
  await expect(syncRecording(local(), vi.fn())).rejects.toThrow('Sign in')
  expect(mocks.request).not.toHaveBeenCalled()
})
it('passes authenticated owner requests and playback to the shared client', async () => {
  await ownerRecordRequest('recordings/id', { title: 'Edit' }, 'PATCH')
  expect(mocks.request).toHaveBeenLastCalledWith('https://record-api.test/api', 'recordings/id', 'owner-token', { title: 'Edit' }, 'PATCH')
  await readRecordingPlayback('id', 'owner')
  expect(mocks.request).toHaveBeenLastCalledWith('https://record-api.test/api', 'recordings/id/playback', 'owner-token', undefined, undefined)
})
it('persists create/share and upload checkpoints before idempotent finalization', async () => {
  const input = local(), changed = vi.fn()
  const completed = new Set<string>()
  mocks.request.mockImplementation(async (_base, path, _token, body) => {
    if (path === 'recordings') return { recording: { id: 'server-id', authorId: 'owner', projectKey: 'store' }, shareId: 'share' }
    if (path.endsWith('/complete') && !completed.has(body.artifactId)) throw new Error('incomplete')
    return { headers: {} }
  })
  mocks.upload.mockImplementation(async (_blob, _auth, _checkpoint, persist) => {
    const artifact = mocks.request.mock.calls[mocks.request.mock.calls.length - 1][3]
    completed.add(artifact.id)
    await persist()
  })
  const first = syncRecording(input, changed)
  const second = syncRecording(input, changed)
  await expect(second).resolves.toBe(await first)
  const result = await first
  // The server's project is recorded so the picker never re-sends an unchanged choice.
  expect(result.cloud).toMatchObject({ id: 'server-id', shareId: 'share', finalized: true, projectKey: 'store' })
  expect(mocks.upload).toHaveBeenCalledTimes(3)
  expect(changed.mock.calls[0][0].cloud.shareId).toBe('share')
  expect(mocks.request).toHaveBeenCalledWith('https://record-api.test/api', 'recordings', 'owner-token', expect.objectContaining({ clientKey: input.id, consent: { policyVersion: 'record-v1', hostedTranscription: true, provider: 'deepgram', language: 'multi' } }))
  expect(mocks.request).toHaveBeenCalledWith('https://record-api.test/api', 'recordings/server-id/finalize', 'owner-token', result.cloud!.manifest)
  mocks.request.mockClear(); mocks.upload.mockClear(); mocks.get.mockResolvedValue(result)
  await syncRecording(input, vi.fn())
  expect(mocks.upload).not.toHaveBeenCalled()
  expect(mocks.request).toHaveBeenCalledTimes(1) // ownership rechecked even for completed local records
})
it('recovers a completed object after losing its completion response', async () => {
  const input = local(), manifest = await recordingManifest(input)
  input.cloud = { id: 'server', authorId: 'owner', shareId: null, manifest, uploads: { [manifest.artifacts[0].id]: { complete: true } } }
  mocks.request.mockResolvedValue({})
  await syncRecording(input, vi.fn())
  expect(mocks.upload).not.toHaveBeenCalled()
  expect(mocks.request.mock.calls.filter(call => call[1].endsWith('/complete'))).toHaveLength(2)
})
it('keeps declarations unchanged and preserves media when upload fails', async () => {
  const input = local(), manifest = await recordingManifest(input)
  input.cloud = { id: 'server', authorId: 'owner', shareId: 'share', manifest, uploads: {} }
  mocks.upload.mockRejectedValue(new Error('offline'))
  await expect(syncRecording(input, vi.fn())).rejects.toThrow('offline')
  expect(input.screenBlob!.size).toBe(5)
  const declaration = mocks.request.mock.calls.find(call => call[1].endsWith('/uploads'))![3]
  expect(declaration).toEqual(manifest.artifacts[0])
  expect(mocks.request.mock.calls.some(call => call[1].endsWith('/finalize'))).toBe(false)
  mocks.upload.mockResolvedValue(undefined); mocks.request.mockResolvedValue({})
  await syncRecording(input, vi.fn())
})
it('reports unavailable local bytes and serializes windows using Web Locks', async () => {
  const input = local(), manifest = await recordingManifest(input)
  input.cloud = { id: 'server', authorId: 'owner', shareId: null, manifest, uploads: {} }
  input.screenBlob = undefined
  const request = vi.fn(async (_key, run) => run())
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } })
  try {
    await expect(syncRecording(input, vi.fn())).rejects.toThrow('local media')
    expect(request).toHaveBeenCalledOnce()
  } finally { Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }) }
})
it('defaults old captures to no hosted transcription consent', async () => {
  const input = local(); delete input.hostedTranscription
  mocks.request.mockImplementation(async (_base, path) => path === 'recordings' ? { recording: { id: 'server', authorId: 'owner' }, shareId: null } : {})
  await syncRecording(input, vi.fn())
  expect(mocks.request.mock.calls[0][3].consent.hostedTranscription).toBe(false)
})

it('uses the multipart transport and authenticated per-part signer for R2', async () => {
  const input = local(); input.cameraBlob = undefined; input.audioBlob = undefined
  let complete = false
  mocks.request.mockImplementation(async (_base, path) => {
    if (path === 'recordings') return { recording: { id: 'server', authorId: 'owner' }, shareId: 'share' }
    if (path.endsWith('/complete') && !complete) throw new Error('not uploaded')
    return { protocol: 's3-multipart', uploadId: 'upload', artifactId: 'artifact' }
  })
  mocks.multipart.mockImplementation(async (_blob, _authorization, sign) => { await sign({ artifactId: 'artifact', uploadId: 'upload', partNumber: 1 }); complete = true })
  expect((await syncRecording(input, vi.fn())).cloud!.finalized).toBe(true)
  expect(mocks.request).toHaveBeenCalledWith('https://record-api.test/api', 'recordings/server/upload-parts', 'owner-token', { artifactId: 'artifact', uploadId: 'upload', partNumber: 1 })
  expect(mocks.upload).not.toHaveBeenCalled()
})

it('marks a missing cloud copy deleted, preserves local media, and never recreates it automatically', async () => {
  const input = local(), manifest = await recordingManifest(input), changed = vi.fn()
  input.cloud = { id: 'deleted', authorId: 'owner', shareId: 'old-link', manifest, uploads: {}, finalized: true }
  mocks.request.mockRejectedValue(Object.assign(new Error('Missing'), { status: 404, code: 'record_not_found' }))
  const result = await syncRecording(input, changed)
  expect(result.cloud).toMatchObject({ deleted: true, shareId: null })
  expect(result.screenBlob).toBe(input.screenBlob)
  expect(changed).toHaveBeenCalledWith(result)
  expect(mocks.save).toHaveBeenCalledWith(result)
  mocks.get.mockResolvedValue(result); mocks.request.mockClear()
  await syncRecording(input, changed)
  expect(mocks.request).not.toHaveBeenCalled()
})

it('preserves the replacement owner across a lost create response, account changes and retry', async () => {
  const input = local(), manifest = await recordingManifest(input)
  input.cloud = { id: 'deleted', authorId: 'owner', shareId: null, manifest, uploads: {}, finalized: true, deleted: true }
  mocks.request.mockRejectedValueOnce(new Error('Lost create response'))
  await expect(syncRecording(input, vi.fn(), true)).rejects.toThrow('Lost create response')
  const staged = mocks.save.mock.calls[0][0] as LocalRecording
  expect(staged.cloud).toBeUndefined()
  expect(staged.cloudUploadOwnerId).toBe('owner')
  expect(staged.cloudClientKey).toBeTruthy()
  expect(staged.cloudClientKey).not.toBe(input.id)
  expect(staged.screenBlob).toBe(input.screenBlob)
  mocks.get.mockResolvedValue(staged)
  const savesBeforeSwitch = mocks.save.mock.calls.length
  for (const userId of ['account-b', undefined]) {
    mocks.auth.mockResolvedValue({ ok: true, data: { accessToken: 'other-account-token', userId } })
    await expect(syncRecording(input, vi.fn())).rejects.toThrow('account that owns')
    await expect(syncRecording(input, vi.fn(), true)).rejects.toThrow('account that owns')
    expect(mocks.request).toHaveBeenCalledTimes(1)
    expect(mocks.save).toHaveBeenCalledTimes(savesBeforeSwitch)
    expect(staged.cloudUploadOwnerId).toBe('owner')
  }
  mocks.auth.mockResolvedValue({ ok: true, data: { accessToken: 'owner-token', userId: 'owner' } })
  mocks.request.mockImplementation(async (_base, path) => path === 'recordings' ? { recording: { id: 'replacement', authorId: 'owner' }, shareId: 'new-link' } : {})
  const result = await syncRecording(input, vi.fn())
  const creates = mocks.request.mock.calls.filter(call => call[1] === 'recordings')
  expect(creates).toHaveLength(2)
  expect(creates.map(call => call[3].clientKey)).toEqual([staged.cloudClientKey, staged.cloudClientKey])
  expect(result.cloud).toMatchObject({ id: 'replacement', shareId: 'new-link', finalized: true })
  expect(mocks.request.mock.calls.some(call => call[1].includes('/deleted'))).toBe(false)
})

it.each([new Error('Offline'), Object.assign(new Error('Denied'), { status: 403, code: 'record_forbidden' }), Object.assign(new Error('Unknown route'), { status: 404 }), Object.assign(new Error('Other failure'), { status: 404, code: 'other' }), null])('does not treat other errors as cloud deletion: %j', async error => {
  expect(isMissingCloudRecording(error)).toBe(false)
  const input = local(), manifest = await recordingManifest(input)
  input.cloud = { id: 'server', authorId: 'owner', shareId: 'kept', manifest, uploads: {}, finalized: true }
  mocks.request.mockRejectedValue(error)
  await expect(syncRecording(input, vi.fn())).rejects.toBe(error)
  expect(mocks.save).not.toHaveBeenCalled()
  expect(input.cloud.shareId).toBe('kept')
})

it('does not create a replacement if persisting its new upload key fails', async () => {
  const input = local(), manifest = await recordingManifest(input)
  input.cloud = { id: 'deleted', authorId: 'owner', shareId: null, manifest, uploads: {}, finalized: true, deleted: true }
  mocks.save.mockRejectedValueOnce(new Error('Disk full'))
  await expect(syncRecording(input, vi.fn(), true)).rejects.toThrow('Disk full')
  expect(mocks.request).not.toHaveBeenCalled()
  expect(input.cloud.id).toBe('deleted')
  expect(input.screenBlob!.size).toBeGreaterThan(0)
})

it('preserves account A’s cloud copy while signed into B and resumes it after switching back to A', async () => {
  const input = local()
  mocks.request.mockResolvedValue({ recording: { id: 'account-a-recording', authorId: 'owner' }, shareId: 'account-a-share' })
  const uploaded = await syncRecording(input, vi.fn())
  expect(uploaded.cloud!.finalized).toBe(true)
  mocks.get.mockResolvedValue(uploaded)
  mocks.request.mockClear(); mocks.save.mockClear()
  mocks.auth.mockResolvedValue({ ok: true, data: { accessToken: 'account-b-token', userId: 'account-b' } })
  // The owner endpoint hides ownership mismatches behind the same missing-record
  // error as deletion. It must never be used as deletion evidence for account B.
  mocks.request.mockRejectedValue(Object.assign(new Error('Missing'), { status: 404, code: 'record_not_found' }))
  const changed = vi.fn()
  await expect(syncRecording(input, changed)).rejects.toThrow('account that owns')
  expect(mocks.request).not.toHaveBeenCalled()
  expect(mocks.save).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
  expect(uploaded.cloud).toMatchObject({ id: 'account-a-recording', shareId: 'account-a-share', finalized: true })
  expect(uploaded.cloud!.deleted).toBeUndefined()
  mocks.auth.mockResolvedValue({ ok: true, data: { accessToken: 'account-a-token', userId: 'owner' } })
  mocks.request.mockResolvedValue({})
  const restored = await syncRecording(input, changed)
  expect(restored.cloud).toBe(uploaded.cloud)
  expect(mocks.request).toHaveBeenCalledExactlyOnceWith('https://record-api.test/api', 'recordings/account-a-recording', 'account-a-token', undefined)
  expect(mocks.save).not.toHaveBeenCalled()
})

it.each(['account-b', undefined])('does not replace a deleted cloud copy under a different or unknown account (%s)', async userId => {
  const input = local(), manifest = await recordingManifest(input)
  input.cloud = { id: 'deleted', authorId: 'owner', shareId: null, manifest, uploads: {}, finalized: true, deleted: true }
  mocks.auth.mockResolvedValue({ ok: true, data: { accessToken: 'other-token', userId } })
  await expect(syncRecording(input, vi.fn(), true)).rejects.toThrow('account that owns')
  expect(mocks.request).not.toHaveBeenCalled()
  expect(mocks.save).not.toHaveBeenCalled()
  expect(input.cloud.id).toBe('deleted')
  expect(input.cloudClientKey).toBeUndefined()
})

it('attaches a cloud recording to a project only when the server copy differs', async () => {
  mocks.request.mockResolvedValue({ recording: {} })
  const base = { ...local(), cloud: { id: 'remote', authorId: 'owner', shareId: null, manifest: {} as never, uploads: {} } }
  await expect(attachRecordingProject(base, 'store')).resolves.toMatchObject({ projectKey: 'store', cloud: { projectKey: 'store' } })
  expect(mocks.request).toHaveBeenCalledWith('https://record-api.test/api', 'recordings/remote/project', 'owner-token', { projectKey: 'store' }, undefined)
  mocks.request.mockClear()
  await attachRecordingProject({ ...base, cloud: { ...base.cloud, projectKey: null } }, null)
  expect(mocks.request).not.toHaveBeenCalled()
  await expect(attachRecordingProject(local(), 'store')).resolves.toMatchObject({ projectKey: 'store' })
  await expect(attachRecordingProject({ ...base, cloud: { ...base.cloud, deleted: true } }, 'store')).resolves.toMatchObject({ projectKey: 'store', cloud: { deleted: true } })
  expect(mocks.request).not.toHaveBeenCalled()
})

it('records a new cloud copy as private when the server reports no project', async () => {
  mocks.request.mockImplementation(async (_base, path) => {
    if (path === 'recordings') return { recording: { id: 'private-id', authorId: 'owner' }, shareId: null }
    if (path.endsWith('/complete')) return {}
    return {}
  })
  const result = await syncRecording(local(), vi.fn())
  expect(result.cloud).toMatchObject({ id: 'private-id', projectKey: null })
})

it('rejects a different account before reading local media or starting any upload', async () => {
  const input = local()
  mocks.auth.mockResolvedValue({ ok: true, data: { accessToken: 'other-token', userId: 'other' } })
  await expect(syncRecording(input, vi.fn())).rejects.toThrow('account that owns')
  expect(mocks.get).not.toHaveBeenCalled()
  expect(mocks.request).not.toHaveBeenCalled()
  expect(mocks.save).not.toHaveBeenCalled()
})

it('rejects a legacy cloud owner that conflicts with the local owner', async () => {
  const input = local()
  input.cloudUploadOwnerId = 'other'
  await expect(syncRecording(input, vi.fn())).rejects.toThrow('account that uploaded')
  expect(mocks.request).not.toHaveBeenCalled()
})

it('never reads playback, attaches a project or makes any owner request as another account', async () => {
  mocks.auth.mockResolvedValue({ ok: true, data: { accessToken: 'other-token', userId: 'other' } })
  const cloud = { id: 'remote', authorId: 'owner', shareId: null, manifest: {} as never, uploads: {} }
  await expect(readRecordingPlayback('remote', 'owner')).rejects.toThrow('account that owns')
  await expect(attachRecordingProject({ ...local(), cloud }, 'store')).rejects.toThrow('account that owns')
  expect(mocks.request).not.toHaveBeenCalled()
})

it('reports a temporary sign-in failure as itself', async () => {
  mocks.auth.mockResolvedValue({ ok: false, error: 'CRRT could not refresh your sign-in.' })
  await expect(recordingToken('owner')).rejects.toThrow('could not refresh')
})
