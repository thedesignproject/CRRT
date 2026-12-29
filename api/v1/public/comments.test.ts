import { CommentEmailEnqueueRejectedError } from '../../_lib/comment-email-outbox.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../_lib/store.js', () => ({
  deleteCommentById: vi.fn(),
  getProject: vi.fn().mockResolvedValue(null),
  ensurePublicProject: vi.fn(),
  createPublicComment: vi.fn(),
  getComment: vi.fn(),
  listPublicComments: vi.fn(),
  listProjectMembers: vi.fn(),
  notifyProjectMembersOfCommentActivity: vi.fn(),
  removeGuestCommentActivityNotifications: vi.fn(),
  releaseCommentActivityEmailReservation: vi.fn(),
  reserveCommentActivityEmail: vi.fn(),
  updatePublicReviewStatus: vi.fn(),
  deleteCommentsForProject: vi.fn(),
}))

vi.mock('../../_lib/supabase.js', () => ({ getServiceSupabase: vi.fn() }))
vi.mock('../../_lib/comment-activity-email.js', () => ({
  canSendCommentActivityEmail: vi.fn(),
  getCommentActivityCooldownSeconds: vi.fn(),
  getCommentActivityDashboardUrl: vi.fn(),
  hasCommentActivityEmailConfig: vi.fn(),
  sendCommentActivityEmail: vi.fn(),
}))
vi.mock('@vercel/functions', () => ({ waitUntil: vi.fn() }))

import { waitUntil } from '@vercel/functions'
import { canSendCommentActivityEmail, getCommentActivityCooldownSeconds, getCommentActivityDashboardUrl, hasCommentActivityEmailConfig, sendCommentActivityEmail } from '../../_lib/comment-activity-email.js'
import { deleteCommentById, getProject, createPublicComment, deleteCommentsForProject, ensurePublicProject, getComment, listPublicComments, listProjectMembers, notifyProjectMembersOfCommentActivity, releaseCommentActivityEmailReservation, removeGuestCommentActivityNotifications, reserveCommentActivityEmail, updatePublicReviewStatus } from '../../_lib/store.js'
import { processExtensionImageCleanup } from '../../_lib/extension-image-cleanup.js'
import { signScreenshot } from '../../_lib/screenshot-storage.js'
import { getServiceSupabase } from '../../_lib/supabase.js'
import handler from './comments.js'

interface MockRes {
  statusCode: number
  body: unknown
  headers: Record<string, string>
  status(code: number): MockRes
  json(data: unknown): MockRes
  end(): MockRes
  setHeader(key: string, value: string): void
}

function mockReq(overrides: Record<string, unknown> = {}) {
  return { method: 'POST', query: {}, body: {}, headers: {}, ...overrides }
}

async function flushMicrotasks(times = 5) {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

function mockRes(): MockRes {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) {
      this.statusCode = code
      return this
    },
    json(data) {
      this.body = data
      return this
    },
    end() {
      return this
    },
    setHeader(key, value) {
      this.headers[key] = value
    },
  }
}

const call = (req: unknown, res: unknown) =>
  (handler as unknown as (req: unknown, res: unknown) => Promise<unknown>)(req, res)

it.each([undefined, '1'])('returns point anchors only to capable public widget lists (%s)', async elementPointAnchors => {
  const point = { id: 'point', selector: '#buy', targetType: 'element_point', anchor: { elementX: .2, elementY: .8 } }
  const legacy = { ...point, id: 'legacy', anchor: null }
  const text = { id: 'quote', targetType: 'text_range', anchor: { selectedText: 'Buy now' } }
  vi.mocked(listPublicComments).mockResolvedValue([point, legacy, text] as never)
  const res = mockRes()
  await call(mockReq({ method: 'GET', query: { projectKey: 'demo-project', elementPointAnchors } }), res)
  expect(res.body).toEqual([elementPointAnchors ? point : { ...point, anchor: null }, legacy, text])
})

beforeEach(() => {
  vi.mocked(getProject).mockResolvedValue(null)
  vi.mocked(ensurePublicProject).mockReset()
  vi.mocked(createPublicComment).mockReset()
  vi.mocked(getComment).mockReset().mockResolvedValue(null)
  vi.mocked(listPublicComments).mockReset()
  vi.mocked(listProjectMembers).mockReset()
  vi.mocked(notifyProjectMembersOfCommentActivity).mockReset()
  vi.mocked(removeGuestCommentActivityNotifications).mockReset().mockResolvedValue(undefined)
  vi.mocked(releaseCommentActivityEmailReservation).mockReset()
  vi.mocked(reserveCommentActivityEmail).mockReset()
  vi.mocked(updatePublicReviewStatus).mockReset()
  vi.mocked(deleteCommentsForProject).mockReset()
  vi.mocked(getServiceSupabase).mockReset()
  vi.mocked(canSendCommentActivityEmail).mockReset()
  vi.mocked(getCommentActivityCooldownSeconds).mockReset()
  vi.mocked(getCommentActivityDashboardUrl).mockReset()
  vi.mocked(hasCommentActivityEmailConfig).mockReset()
  vi.mocked(sendCommentActivityEmail).mockReset()
  vi.mocked(waitUntil).mockReset()
  vi.mocked(canSendCommentActivityEmail).mockReturnValue(false)
  vi.mocked(getCommentActivityCooldownSeconds).mockReturnValue(18_000)
  vi.mocked(getCommentActivityDashboardUrl).mockReturnValue('https://crrt.ai/dashboard')
  vi.mocked(hasCommentActivityEmailConfig).mockReturnValue(false)
  vi.mocked(reserveCommentActivityEmail).mockResolvedValue({ shouldSend: false, activityCount: 0 })
  vi.mocked(listProjectMembers).mockResolvedValue([])
  vi.mocked(notifyProjectMembersOfCommentActivity).mockResolvedValue(undefined)
  vi.mocked(releaseCommentActivityEmailReservation).mockResolvedValue(undefined)
  vi.mocked(sendCommentActivityEmail).mockResolvedValue({ skipped: true })
  delete process.env.SMOKE_CLEANUP_TOKEN
  delete process.env.SMOKE_PROJECT_KEY
})

describe('api/v1/public/comments', () => {
  it('answers CORS preflight for cross-origin PATCH requests', async () => {
    const res = mockRes()
    await call(mockReq({
      method: 'OPTIONS',
      headers: {
        origin: 'https://client.example',
        'access-control-request-headers': 'content-type, x-client-version',
      },
    }), res)

    expect(res.statusCode).toBe(204)
    expect(res.headers['Access-Control-Allow-Origin']).toBe('*')
    expect(res.headers['Access-Control-Allow-Methods']).toContain('PATCH')
    expect(res.headers['Access-Control-Allow-Headers']).toBe('content-type, x-client-version')
    expect(res.headers['Access-Control-Max-Age']).toBe('86400')
  })

  it('returns 400 when projectKey is missing on GET', async () => {
    const res = mockRes()
    await call(mockReq({ method: 'GET', query: {} }), res)
    expect(res.statusCode).toBe(400)
    expect(res.headers['Access-Control-Allow-Origin']).toBe('*')
  })

  it('auto-creates the project when the key is unknown', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'missing',
      slug: 'missing',
      name: 'missing',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'missing',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hi',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'missing',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hi',
      },
    }), res)

    expect(ensurePublicProject).toHaveBeenCalledWith('missing')
    expect(res.statusCode).toBe(201)
  })

  it('uploads an image into private storage and stores its path', async () => {
    const upload = vi.fn().mockResolvedValue({ error: null })
    const getPublicUrl = vi.fn().mockReturnValue({ data: { publicUrl: 'https://cdn.example/img.png' } })
    vi.mocked(getServiceSupabase).mockReturnValue({
      storage: { from: () => ({ upload, getPublicUrl }) },
    } as never)
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hi',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: 'https://cdn.example/img.png',
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hi',
        imageBase64: Buffer.from('png-bytes').toString('base64'),
        imageMimeType: 'image/png',
      },
    }), res)

    expect(upload).toHaveBeenCalledOnce()
    expect(res.statusCode).toBe(201)
    expect(vi.mocked(createPublicComment).mock.calls[0]?.[0].screenshotStoragePath).toBe(upload.mock.calls[0][0])
  })

  it.each([
    'demo-project', 'MyApp', 'acme.com', 'my app', 'acme/', 'a//b', '..', '../feedback-images',
    '../../../../a/b/c', 'q?x', 'h#x', '%2e%2e/x', 'widget',
  ])('keeps the storage path independent of the project key', async (projectKey) => {
    const { getServiceSupabase: realClient } = await vi.importActual<typeof import('../../_lib/supabase.js')>('../../_lib/supabase.js')
    vi.stubEnv('SUPABASE_URL', 'https://storage.test')
    vi.stubEnv('SUPABASE_SECRET_KEY', 'test-key')
    const requests: { method: string; url: string; body: unknown }[] = []
    let storedPath = ''
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ method: init.method!, url: new URL(url).href, body: init.body })
      return Response.json(url.includes('extension_image_cleanup_jobs') ? [{ storage_path: storedPath, attempts: 0 }] : { signedURL: '/signed' })
    }))
    try {
      vi.mocked(getServiceSupabase).mockImplementation(realClient)
      vi.mocked(ensurePublicProject).mockResolvedValue({ publicKey: projectKey, slug: projectKey, name: projectKey, allowedOrigins: [], createdAt: '', updatedAt: '' })
      vi.mocked(createPublicComment).mockResolvedValue({ id: 'comment-1', authorName: null } as never)
      const bucket = 'https://storage.test/storage/v1/object/extension-feedback-images'
      for (const [mime, ext] of [['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif']]) {
        requests.length = 0
        const res = mockRes()
        await call(mockReq({ body: { projectKey, pageUrl: 'https://example.com', selector: 'body', x: 1, y: 2, body: 'Hi', imageBase64: 'cG5n', imageMimeType: mime } }), res)
        expect(res.statusCode).toBe(201)
        storedPath = vi.mocked(createPublicComment).mock.lastCall![0].screenshotStoragePath!
        expect(storedPath).toMatch(new RegExp(`^widget/[0-9a-f-]{36}\\.${ext}$`))
        expect(requests.map(({ method, url }) => [method, url])).toEqual([['POST', `${bucket}/${storedPath}`]])
      }

      requests.length = 0
      await signScreenshot(realClient(), storedPath)
      await processExtensionImageCleanup([storedPath])
      expect(requests[0].url).toBe(`https://storage.test/storage/v1/object/sign/extension-feedback-images/${storedPath}`)
      expect(requests.find(({ method, url }) => method === 'DELETE' && url === bucket)?.body).toBe(JSON.stringify({ prefixes: [storedPath] }))
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })

  it('creates a public comment', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })

    const res = mockRes()
    await call(mockReq({
      headers: { origin: 'https://example.com' },
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)
    await flushMicrotasks()

    expect(res.statusCode).toBe(201)
    expect(createPublicComment).toHaveBeenCalledWith({
      projectKey: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      screenshotStoragePath: undefined,
      authorName: null,
      targetType: 'element_point',
      anchor: null,
    })
    expect(reserveCommentActivityEmail).not.toHaveBeenCalled()
    expect(notifyProjectMembersOfCommentActivity).toHaveBeenCalledWith({
      projectKey: 'demo-project',
      projectName: 'Demo',
      commentId: 'comment-1',
      authorName: null,
      pageUrl: 'https://example.com',
    })
    expect(reserveCommentActivityEmail).not.toHaveBeenCalled()
    expect(sendCommentActivityEmail).not.toHaveBeenCalled()
  })

  it('removes guest activity written after feedback becomes internal', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project', slug: 'demo-project', name: 'Demo', allowedOrigins: [], createdAt: '', updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1', projectId: 'demo-project', pageUrl: 'https://example.com', selector: 'body', x: 10, y: 20,
      body: 'Hello', reviewStatus: 'open', implementationStatus: 'unassigned', claimedByAgentId: null,
      imageUrl: null, authorName: null, targetType: 'element_point', anchor: null, visibility: 'shared',
      createdAt: '', updatedAt: '',
    })
    vi.mocked(getComment).mockResolvedValue({
      id: 'comment-1', projectId: 'demo-project', visibility: 'internal',
    } as never)

    const res = mockRes()
    await call(mockReq({
      body: { projectKey: 'demo-project', pageUrl: 'https://example.com', selector: 'body', x: 10, y: 20, body: 'Hello' },
    }), res)
    await flushMicrotasks()

    expect(res.statusCode).toBe(201)
    expect(removeGuestCommentActivityNotifications).toHaveBeenCalledWith('demo-project', 'comment-1')
    expect(vi.mocked(notifyProjectMembersOfCommentActivity).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(removeGuestCommentActivityNotifications).mock.invocationCallOrder[0])
  })

  it('returns 201 without waiting for hung activity notification writes', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(notifyProjectMembersOfCommentActivity).mockReturnValue(new Promise(() => {}) as never)

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)

    expect(res.statusCode).toBe(201)
    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise))
    expect(notifyProjectMembersOfCommentActivity).toHaveBeenCalledWith({
      projectKey: 'demo-project',
      projectName: 'Demo',
      commentId: 'comment-1',
      authorName: null,
      pageUrl: 'https://example.com',
    })
  })

  it('sends an activity email to project members when cooldown opens', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: 'Mira',
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(hasCommentActivityEmailConfig).mockReturnValue(true)
    vi.mocked(getComment).mockResolvedValue({ id: 'comment-1', projectId: 'demo-project', visibility: 'shared' } as never)
    vi.mocked(reserveCommentActivityEmail).mockResolvedValue({ shouldSend: true, activityCount: 2 })
    vi.mocked(canSendCommentActivityEmail).mockReturnValue(true)
    vi.mocked(listProjectMembers).mockResolvedValue([
      { userId: 'u1', email: 'a@example.com', role: 'admin', createdAt: '' },
      { userId: 'u2', email: null, role: 'member', createdAt: '' },
      { userId: 'u3', email: 'b@example.com', role: 'member', createdAt: '' },
      { userId: 'u4', email: 'guest@example.com', role: 'guest', createdAt: '' },
    ])

    const res = mockRes()
    await call(mockReq({
      headers: { host: 'crrt.ai', 'x-forwarded-proto': 'https' },
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)
    await flushMicrotasks()

    expect(res.statusCode).toBe(201)
    expect(reserveCommentActivityEmail).toHaveBeenCalledWith('demo-project', 18_000)
    expect(listProjectMembers).toHaveBeenCalledWith('demo-project', true)
    expect(vi.mocked(reserveCommentActivityEmail).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(listProjectMembers).mock.invocationCallOrder[0],
    )
    expect(canSendCommentActivityEmail).toHaveBeenCalledWith(['a@example.com', 'b@example.com', 'guest@example.com'])
    expect(sendCommentActivityEmail).toHaveBeenCalledWith({
      recipients: ['a@example.com', 'b@example.com'],
      guestRecipients: ['guest@example.com'],
      projectName: 'Demo',
      pageUrl: 'https://example.com',
      authorName: 'Mira',
      activityCount: 2,
      dashboardUrl: 'https://crrt.ai/dashboard',
    }, 'comment-1')
  })

  it('returns 201 without waiting for a hung activity email send', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: 'Mira',
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(hasCommentActivityEmailConfig).mockReturnValue(true)
    vi.mocked(reserveCommentActivityEmail).mockResolvedValue({ shouldSend: true, activityCount: 1 })
    vi.mocked(canSendCommentActivityEmail).mockReturnValue(true)
    vi.mocked(listProjectMembers).mockResolvedValue([
      { userId: 'u1', email: 'a@example.com', role: 'admin', createdAt: '' },
    ])
    vi.mocked(sendCommentActivityEmail).mockReturnValue(new Promise(() => {}) as never)

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)
    await flushMicrotasks()

    expect(res.statusCode).toBe(201)
    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise))
    expect(sendCommentActivityEmail).toHaveBeenCalled()
  })

  it('skips member resolution when activity email config is disabled', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(hasCommentActivityEmailConfig).mockReturnValue(false)

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)

    expect(res.statusCode).toBe(201)
    expect(listProjectMembers).not.toHaveBeenCalled()
    expect(reserveCommentActivityEmail).not.toHaveBeenCalled()
    expect(sendCommentActivityEmail).not.toHaveBeenCalled()
  })

  it('does not send an activity email while the project is cooling down', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(hasCommentActivityEmailConfig).mockReturnValue(true)
    vi.mocked(canSendCommentActivityEmail).mockReturnValue(true)
    vi.mocked(listProjectMembers).mockResolvedValue([
      { userId: 'u1', email: 'a@example.com', role: 'admin', createdAt: '' },
    ])

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)

    expect(res.statusCode).toBe(201)
    expect(reserveCommentActivityEmail).toHaveBeenCalledWith('demo-project', 18_000)
    expect(listProjectMembers).not.toHaveBeenCalled()
    expect(canSendCommentActivityEmail).not.toHaveBeenCalled()
    expect(sendCommentActivityEmail).not.toHaveBeenCalled()
  })

  it('releases an opened cooldown reservation when no email recipients resolve', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(hasCommentActivityEmailConfig).mockReturnValue(true)
    vi.mocked(reserveCommentActivityEmail).mockResolvedValue({ shouldSend: true, activityCount: 3 })
    vi.mocked(canSendCommentActivityEmail).mockReturnValue(false)
    vi.mocked(listProjectMembers).mockResolvedValue([
      { userId: 'u1', email: null, role: 'admin', createdAt: '' },
    ])

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)

    await flushMicrotasks()

    expect(res.statusCode).toBe(201)
    expect(releaseCommentActivityEmailReservation).toHaveBeenCalledWith('demo-project', 3)
    expect(sendCommentActivityEmail).not.toHaveBeenCalled()
  })

  it('does not release missing-recipient reservations when zero cooldown is configured', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(hasCommentActivityEmailConfig).mockReturnValue(true)
    vi.mocked(getCommentActivityCooldownSeconds).mockReturnValue(0)
    vi.mocked(reserveCommentActivityEmail).mockResolvedValue({ shouldSend: true, activityCount: 1 })
    vi.mocked(canSendCommentActivityEmail).mockReturnValue(false)
    vi.mocked(listProjectMembers).mockResolvedValue([
      { userId: 'u1', email: null, role: 'admin', createdAt: '' },
    ])

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)

    expect(res.statusCode).toBe(201)
    expect(releaseCommentActivityEmailReservation).not.toHaveBeenCalled()
    expect(sendCommentActivityEmail).not.toHaveBeenCalled()
  })

  it('releases an opened cooldown reservation when member lookup fails', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(hasCommentActivityEmailConfig).mockReturnValue(true)
    vi.mocked(reserveCommentActivityEmail).mockResolvedValue({ shouldSend: true, activityCount: 3 })
    vi.mocked(listProjectMembers).mockRejectedValue(new Error('members down'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)
    await flushMicrotasks()

    expect(res.statusCode).toBe(201)
    expect(releaseCommentActivityEmailReservation).toHaveBeenCalledWith('demo-project', 3)
    expect(sendCommentActivityEmail).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('Comment activity email failed', expect.any(Error))
    warn.mockRestore()
  })

  it.each([false, true])('handles enqueue failure without failing comment creation (definitive: %s)', async (definitive) => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(hasCommentActivityEmailConfig).mockReturnValue(true)
    vi.mocked(reserveCommentActivityEmail).mockResolvedValue({ shouldSend: true, activityCount: 1 })
    vi.mocked(canSendCommentActivityEmail).mockReturnValue(true)
    vi.mocked(sendCommentActivityEmail).mockRejectedValue(definitive ? new CommentEmailEnqueueRejectedError('rejected') : new Error('uncertain'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)
    await flushMicrotasks()

    expect(res.statusCode).toBe(201)
    if (definitive) expect(releaseCommentActivityEmailReservation).toHaveBeenCalledWith('demo-project', 1)
    else expect(releaseCommentActivityEmailReservation).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('Comment activity email failed', expect.any(Error))
    warn.mockRestore()
  })

  it('does not release a cooldown reservation when zero cooldown send fails', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(hasCommentActivityEmailConfig).mockReturnValue(true)
    vi.mocked(getCommentActivityCooldownSeconds).mockReturnValue(0)
    vi.mocked(reserveCommentActivityEmail).mockResolvedValue({ shouldSend: true, activityCount: 1 })
    vi.mocked(canSendCommentActivityEmail).mockReturnValue(true)
    vi.mocked(sendCommentActivityEmail).mockRejectedValue(new Error('resend down'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)
    await flushMicrotasks()

    expect(res.statusCode).toBe(201)
    expect(releaseCommentActivityEmailReservation).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('Comment activity email failed', expect.any(Error))
    warn.mockRestore()
  })

  it('rejects non-finite coordinates before creating a comment', async () => {
    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: Number.NaN,
        y: 20,
        body: 'Hello',
      },
    }), res)

    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ error: 'x and y must be finite numbers' })
    expect(createPublicComment).not.toHaveBeenCalled()
  })

  it.each([
    [{ projectKey: 42 }, 'Missing required fields: projectKey, pageUrl, selector, body'],
    [{ pageUrl: 42 }, 'Missing required fields: projectKey, pageUrl, selector, body'],
    [{ selector: 42 }, 'Missing required fields: projectKey, pageUrl, selector, body'],
    [{ body: 42 }, 'Missing required fields: projectKey, pageUrl, selector, body'],
    [{ pageUrl: 'x'.repeat(2_049) }, 'pageUrl must be 2048 characters or fewer'],
    [{ selector: 'x'.repeat(1_001) }, 'selector must be 1000 characters or fewer'],
    [{ body: 'x'.repeat(8_001) }, 'body must be 8000 characters or fewer'],
  ])('bounds public comment text fields: %j', async (override, error) => {
    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
        ...override,
      },
    }), res)

    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ error })
    expect(createPublicComment).not.toHaveBeenCalled()
  })

  it('validates optional author names', async () => {
    const nonStringRes = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
        authorName: 42,
      },
    }), nonStringRes)
    expect(nonStringRes.statusCode).toBe(400)
    expect(nonStringRes.body).toEqual({ error: 'authorName must be a string' })

    const longNameRes = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
        authorName: 'a'.repeat(81),
      },
    }), longNameRes)
    expect(longNameRes.statusCode).toBe(400)
    expect(longNameRes.body).toEqual({ error: 'authorName must be 80 characters or fewer' })

    expect(createPublicComment).not.toHaveBeenCalled()
  })

  it('does not fail comment creation when activity notification update fails', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(notifyProjectMembersOfCommentActivity).mockRejectedValue(new Error('notif down'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)

    expect(res.statusCode).toBe(201)
    expect(warn).toHaveBeenCalledWith('Comment activity notification failed', expect.any(Error))
    warn.mockRestore()
  })

  it('normalizes blank author names to null', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'open',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
        authorName: '   ',
      },
    }), res)

    expect(res.statusCode).toBe(201)
    expect(vi.mocked(createPublicComment).mock.calls[0]?.[0].authorName).toBeNull()
  })

  it('validates optional image payload metadata', async () => {
    const missingMimeRes = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
        imageBase64: 'abc123',
      },
    }), missingMimeRes)
    expect(missingMimeRes.statusCode).toBe(400)
    expect(missingMimeRes.body).toEqual({ error: 'imageBase64 and imageMimeType must both be strings' })

    const badMimeRes = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
        imageBase64: 'abc123',
        imageMimeType: 'image/bmp',
      },
    }), badMimeRes)
    expect(badMimeRes.statusCode).toBe(400)
    expect(badMimeRes.body).toEqual({ error: 'imageMimeType must be image/png, image/jpeg, image/webp, or image/gif' })

    expect(createPublicComment).not.toHaveBeenCalled()
  })

  it('returns 500 when comment creation fails unexpectedly', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockRejectedValue(new Error('insert exploded'))

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)

    expect(res.statusCode).toBe(500)
    expect(res.body).toEqual({ error: 'insert exploded' })
  })

  it('returns a generic 500 for non-error comment creation failures', async () => {
    vi.mocked(ensurePublicProject).mockResolvedValue({
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: [],
      createdAt: '',
      updatedAt: '',
    })
    vi.mocked(createPublicComment).mockRejectedValue('boom')

    const res = mockRes()
    await call(mockReq({
      body: {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
      },
    }), res)

    expect(res.statusCode).toBe(500)
    expect(res.body).toEqual({ error: 'Unexpected error' })
  })

  describe('text_range targets', () => {
    const validAnchor = {
      kind: 'text_range',
      selectedText: 'términos y condiciones',
      normalizedText: 'términos y condiciones',
      prefix: 'sujeto a los ',
      suffix: ' vigentes',
      containerSelector: 'section.plans > p.disclaimer',
      startOffset: 13,
      endOffset: 35,
      createdFromUrl: 'https://example.com/pricing',
    }

    function postBody(overrides: Record<string, unknown> = {}) {
      return {
        projectKey: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'section.plans > p.disclaimer',
        x: 10,
        y: 20,
        body: 'Soften this copy',
        ...overrides,
      }
    }

    it('creates a text_range comment with a sanitized anchor', async () => {
      vi.mocked(ensurePublicProject).mockResolvedValue({
        publicKey: 'demo-project',
        slug: 'demo-project',
        name: 'Demo',
        allowedOrigins: [],
        createdAt: '',
        updatedAt: '',
      })
      vi.mocked(createPublicComment).mockResolvedValue({
        id: 'comment-2',
        projectId: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'section.plans > p.disclaimer',
        x: 10,
        y: 20,
        body: 'Soften this copy',
        reviewStatus: 'open',
        implementationStatus: 'unassigned',
        claimedByAgentId: null,
        imageUrl: null,
        authorName: null,
        targetType: 'text_range' as const,
        anchor: validAnchor,
        createdAt: '',
        updatedAt: '',
      })

      const res = mockRes()
      await call(mockReq({
        body: postBody({
          targetType: 'text_range',
          anchor: { ...validAnchor, junkKey: 'dropped' },
        }),
      }), res)

      expect(res.statusCode).toBe(201)
      const input = vi.mocked(createPublicComment).mock.calls[0]?.[0]
      expect(input?.targetType).toBe('text_range')
      expect(input?.anchor).toEqual(validAnchor)
    })

    it('rejects an unknown targetType', async () => {
      const res = mockRes()
      await call(mockReq({ body: postBody({ targetType: 'pixel_blob' }) }), res)
      expect(res.statusCode).toBe(400)
      expect(createPublicComment).not.toHaveBeenCalled()
    })

    it('rejects text_range without an anchor', async () => {
      const res = mockRes()
      await call(mockReq({ body: postBody({ targetType: 'text_range' }) }), res)
      expect(res.statusCode).toBe(400)
      expect(createPublicComment).not.toHaveBeenCalled()
    })

    it('rejects an anchor without an explicit target type', async () => {
      const res = mockRes()
      await call(mockReq({ body: postBody({ anchor: validAnchor }) }), res)
      expect(res.statusCode).toBe(400)
      expect(createPublicComment).not.toHaveBeenCalled()
    })

    it('persists element offsets separately from the selector', async () => {
      const anchor = { elementX: .2, elementY: .8 }
      vi.mocked(ensurePublicProject).mockResolvedValue({ publicKey: 'demo-project', name: 'Demo', allowedOrigins: [] } as never)
      vi.mocked(createPublicComment).mockResolvedValue({ id: 'point', targetType: 'element_point', anchor } as never)
      const res = mockRes()
      await call(mockReq({ body: postBody({ selector: '#buy', targetType: 'element_point', anchor }) }), res)
      expect(res.statusCode).toBe(201)
      expect(createPublicComment).toHaveBeenCalledWith(expect.objectContaining({ selector: '#buy', targetType: 'element_point', anchor }))
    })

    it('rejects extra element anchor keys at the write endpoint', async () => {
      const res = mockRes()
      await call(mockReq({ body: postBody({ targetType: 'element_point', anchor: { elementX: .5, elementY: .5, selectedText: 'extra' } }) }), res)
      expect(res.statusCode).toBe(400)
      expect(createPublicComment).not.toHaveBeenCalled()
    })
  })

  describe('origin allowlist', () => {
    const project = {
      publicKey: 'demo-project',
      slug: 'demo-project',
      name: 'Demo',
      allowedOrigins: ['example.com'],
      createdAt: '',
      updatedAt: '',
    }
    const postBody = {
      projectKey: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
    }

    it('rejects POSTs from origins outside the allowlist', async () => {
      vi.mocked(ensurePublicProject).mockResolvedValue(project)

      const res = mockRes()
      await call(mockReq({ headers: { origin: 'https://evil.com' }, body: postBody }), res)

      expect(res.statusCode).toBe(403)
      expect(createPublicComment).not.toHaveBeenCalled()
    })

    it('rejects POSTs without an Origin or Referer when the allowlist is set', async () => {
      vi.mocked(ensurePublicProject).mockResolvedValue(project)

      const res = mockRes()
      await call(mockReq({ headers: {}, body: postBody }), res)

      expect(res.statusCode).toBe(403)
      expect(createPublicComment).not.toHaveBeenCalled()
    })

    it('accepts POSTs from an allowed subdomain', async () => {
      vi.mocked(ensurePublicProject).mockResolvedValue(project)
      vi.mocked(createPublicComment).mockResolvedValue({
        id: 'comment-1',
        projectId: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
        reviewStatus: 'open',
        implementationStatus: 'unassigned',
        claimedByAgentId: null,
        imageUrl: null,
        authorName: null,
        targetType: 'element_point' as const,
        anchor: null,
        createdAt: '',
        updatedAt: '',
      })

      const res = mockRes()
      await call(mockReq({ headers: { origin: 'https://app.example.com' }, body: postBody }), res)

      expect(res.statusCode).toBe(201)
      expect(createPublicComment).toHaveBeenCalledOnce()
    })
  })

  describe('DELETE (smoke cleanup)', () => {
    it('returns 405 when cleanup is not configured on the server', async () => {
      const res = mockRes()
      await call(mockReq({ method: 'DELETE', query: { projectKey: 'smoke' }, headers: { 'x-smoke-cleanup-token': 'tok' } }), res)
      expect(res.statusCode).toBe(405)
      expect(deleteCommentsForProject).not.toHaveBeenCalled()
    })

    it('returns 401 when token is missing or wrong', async () => {
      process.env.SMOKE_CLEANUP_TOKEN = 'expected'
      process.env.SMOKE_PROJECT_KEY = 'smoke'

      const noTokenRes = mockRes()
      await call(mockReq({ method: 'DELETE', query: { projectKey: 'smoke' }, headers: {} }), noTokenRes)
      expect(noTokenRes.statusCode).toBe(401)

      const wrongTokenRes = mockRes()
      await call(mockReq({ method: 'DELETE', query: { projectKey: 'smoke' }, headers: { 'x-smoke-cleanup-token': 'wrong' } }), wrongTokenRes)
      expect(wrongTokenRes.statusCode).toBe(401)

      expect(deleteCommentsForProject).not.toHaveBeenCalled()
    })

    it('returns 403 when projectKey does not match the configured smoke project', async () => {
      process.env.SMOKE_CLEANUP_TOKEN = 'expected'
      process.env.SMOKE_PROJECT_KEY = 'smoke'

      const res = mockRes()
      await call(mockReq({
        method: 'DELETE',
        query: { projectKey: 'demo-project' },
        headers: { 'x-smoke-cleanup-token': 'expected' },
      }), res)

      expect(res.statusCode).toBe(403)
      expect(deleteCommentsForProject).not.toHaveBeenCalled()
    })

    it('deletes comments for the smoke project when token and key match', async () => {
      process.env.SMOKE_CLEANUP_TOKEN = 'expected'
      process.env.SMOKE_PROJECT_KEY = 'smoke'
      vi.mocked(deleteCommentsForProject).mockResolvedValue(undefined)

      const res = mockRes()
      await call(mockReq({
        method: 'DELETE',
        query: { projectKey: 'smoke' },
        headers: { 'x-smoke-cleanup-token': 'expected' },
      }), res)

      expect(res.statusCode).toBe(204)
      expect(deleteCommentsForProject).toHaveBeenCalledWith('smoke')
    })
  })

  it('updates a comment review status for widget compatibility', async () => {
    vi.mocked(getComment).mockResolvedValue({ id: 'comment-1', projectId: 'demo-project' } as never)
    vi.mocked(updatePublicReviewStatus).mockResolvedValue({
      id: 'comment-1',
      projectId: 'demo-project',
      pageUrl: 'https://example.com',
      selector: 'body',
      x: 10,
      y: 20,
      body: 'Hello',
      reviewStatus: 'accepted',
      implementationStatus: 'unassigned',
      claimedByAgentId: null,
      imageUrl: null,
      authorName: null,
      targetType: 'element_point' as const,
      anchor: null,
      createdAt: '',
      updatedAt: '',
    })

    const res = mockRes()
    await call(mockReq({
      method: 'PATCH',
      headers: { origin: 'https://example.com' },
      body: { id: 'comment-1', reviewStatus: 'accepted' },
    }), res)

    expect(updatePublicReviewStatus).toHaveBeenCalledWith('demo-project', 'comment-1', 'accepted')
    expect(res.statusCode).toBe(200)
    expect((res.body as Record<string, unknown>).reviewStatus).toBe('accepted')
    expect(res.headers['Access-Control-Allow-Origin']).toBe('*')
  })

  it('does not expose internal feedback through the public mutation route', async () => {
    vi.mocked(getComment).mockResolvedValue({
      id: 'internal-comment', projectId: 'demo-project', visibility: 'internal',
    } as never)
    const res = mockRes()
    await call(mockReq({
      method: 'PATCH',
      body: { id: 'internal-comment', reviewStatus: 'accepted' },
    }), res)

    expect(res.statusCode).toBe(404)
    expect(updatePublicReviewStatus).not.toHaveBeenCalled()
  })

  it('normalizes widget review status aliases on PATCH', async () => {
    vi.mocked(getComment).mockResolvedValue({ id: 'comment-1', projectId: 'demo-project' } as never)
    vi.mocked(updatePublicReviewStatus)
      .mockResolvedValueOnce({
        id: 'comment-1',
        projectId: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
        reviewStatus: 'rejected',
        implementationStatus: 'unassigned',
        claimedByAgentId: null,
        imageUrl: null,
        authorName: null,
        targetType: 'element_point' as const,
        anchor: null,
        createdAt: '',
        updatedAt: '',
      })
      .mockResolvedValueOnce({
        id: 'comment-1',
        projectId: 'demo-project',
        pageUrl: 'https://example.com',
        selector: 'body',
        x: 10,
        y: 20,
        body: 'Hello',
        reviewStatus: 'open',
        implementationStatus: 'unassigned',
        claimedByAgentId: null,
        imageUrl: null,
        authorName: null,
        targetType: 'element_point' as const,
        anchor: null,
        createdAt: '',
        updatedAt: '',
      })

    const rejectedRes = mockRes()
    await call(mockReq({
      method: 'PATCH',
      body: { id: 'comment-1', reviewStatus: 'rejected' },
    }), rejectedRes)

    const pendingRes = mockRes()
    await call(mockReq({
      method: 'PATCH',
      body: { id: 'comment-1', reviewStatus: 'pending' },
    }), pendingRes)

    expect(updatePublicReviewStatus).toHaveBeenNthCalledWith(1, 'demo-project', 'comment-1', 'rejected')
    expect(updatePublicReviewStatus).toHaveBeenNthCalledWith(2, 'demo-project', 'comment-1', 'open')
    expect(rejectedRes.statusCode).toBe(200)
    expect(pendingRes.statusCode).toBe(200)
  })

  it('rejects invalid widget review status values on PATCH', async () => {
    const res = mockRes()
    await call(mockReq({
      method: 'PATCH',
      body: { id: 'comment-1', reviewStatus: 'done' },
    }), res)

    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ error: 'reviewStatus must be open, accepted, or rejected' })
    expect(updatePublicReviewStatus).not.toHaveBeenCalled()
  })

  it('returns 404 when a PATCH comment no longer exists', async () => {
    vi.mocked(getComment).mockResolvedValue(null)
    const res = mockRes()
    await call(mockReq({
      method: 'PATCH',
      body: { id: 'missing', reviewStatus: 'accepted' },
    }), res)

    expect(res.statusCode).toBe(404)
    expect(updatePublicReviewStatus).not.toHaveBeenCalled()
  })
})

it('returns login required when privacy changes while a guest submission is in flight', async () => {
  vi.mocked(ensurePublicProject).mockResolvedValue({ publicKey: 'p', allowedOrigins: [], widgetPrivate: false } as never)
  vi.mocked(createPublicComment).mockRejectedValue(new Error('private_feedback_login_required'))
  const res = mockRes()
  await call(mockReq({ body: { projectKey: 'p', pageUrl: 'https://example.com', selector: '#hero', x: 10, y: 20, body: 'Race' } }), res)
  expect(res.statusCode).toBe(401)
})

it('allows public projects through the anonymous read and delete privacy gates', async () => {
  vi.mocked(getProject).mockResolvedValueOnce({ widgetPrivate: false } as any)
  await call(mockReq({ method: 'GET', query: { projectKey: 'p' } }), mockRes())
  vi.mocked(getProject).mockResolvedValueOnce({ widgetPrivate: false } as any)
  await call(mockReq({ method: 'DELETE', query: { projectKey: 'p', id: 'c' } }), mockRes())
})

it('blocks anonymous reads and mutations for private projects', async () => {
  vi.mocked(getProject).mockResolvedValue({ widgetPrivate: true } as never)
  for (const method of ['GET', 'DELETE', 'PATCH']) {
    vi.mocked(getComment).mockResolvedValue({ projectId: 'p', visibility: 'shared' } as never)
    const res = mockRes()
    await call(mockReq({ method, query: { projectKey: 'p', id: 'c' }, body: { id: 'c', reviewStatus: 'accepted' } }), res)
    expect(res.statusCode).toBe(method === 'PATCH' ? 404 : 401)
  }
  vi.mocked(ensurePublicProject).mockResolvedValue({ widgetPrivate: true } as never)
  const res = mockRes()
  await call(mockReq({ body: { projectKey: 'p', pageUrl: 'https://site.test', selector: 'body', x: 1, y: 2, body: 'Feedback' } }), res)
  expect(res.statusCode).toBe(401)
  expect(createPublicComment).not.toHaveBeenCalled()
})

it('uses the unfiltered atomic public read when no page URL is supplied', async () => {
  vi.mocked(listPublicComments).mockResolvedValue([])
  const res = mockRes()
  await call(mockReq({ method: 'GET', query: { projectKey: 'p' } }), res)
  expect(res.statusCode).toBe(200)
  expect(listPublicComments).toHaveBeenCalledWith('p', {})
  await call(mockReq({ method: 'GET', query: { projectKey: 'p', pageUrl: 'https://example.test/page' } }), mockRes())
  expect(listPublicComments).toHaveBeenCalledWith('p', { pageUrl: 'https://example.test/page' })
})
it.each([
  [new Error('private_feedback_login_required'), 401],
  [new Error('feedback_delivery_in_progress'), 409],
  [new Error('database unavailable'), 500],
  ['unexpected rejection', 500],
])('maps atomic database failures to HTTP responses', async (error, status) => {
  vi.mocked(listPublicComments).mockRejectedValue(error)
  const res = mockRes()
  await call(mockReq({ method: 'GET', query: { projectKey: 'p' } }), res)
  expect(res.statusCode).toBe(status)
})
it('returns 404 if the atomic guest update no longer matches an accessible comment', async () => {
  vi.mocked(getComment).mockResolvedValue({ id: 'c', projectId: 'p', visibility: 'shared' } as never)
  vi.mocked(updatePublicReviewStatus).mockResolvedValue(null)
  const res = mockRes()
  await call(mockReq({ method: 'PATCH', body: { id: 'c', reviewStatus: 'accepted' } }), res)
  expect(res.statusCode).toBe(404)
})

it('handles failures from atomic delete, update, and authorized smoke cleanup', async () => {
  vi.mocked(deleteCommentById).mockRejectedValue(new Error('feedback_delivery_in_progress'))
  const deletion = mockRes()
  await call(mockReq({ method: 'DELETE', query: { id: 'c', projectKey: 'p' } }), deletion)
  expect(deletion.statusCode).toBe(409)
  vi.mocked(getComment).mockResolvedValue({ id: 'c', projectId: 'p', visibility: 'shared' } as never)
  vi.mocked(updatePublicReviewStatus).mockRejectedValue(new Error('private_feedback_login_required'))
  const update = mockRes()
  await call(mockReq({ method: 'PATCH', body: { id: 'c', reviewStatus: 'accepted' } }), update)
  expect(update.statusCode).toBe(401)
  vi.stubEnv('SMOKE_CLEANUP_TOKEN', 'test-token')
  vi.stubEnv('SMOKE_PROJECT_KEY', 'p')
  try {
    vi.mocked(deleteCommentsForProject).mockRejectedValue(new Error('database unavailable'))
    const cleanup = mockRes()
    await call(mockReq({ method: 'DELETE', query: { projectKey: 'p' }, headers: { 'x-smoke-cleanup-token': 'test-token' } }), cleanup)
    expect(cleanup.statusCode).toBe(500)
  } finally { vi.unstubAllEnvs() }
})
