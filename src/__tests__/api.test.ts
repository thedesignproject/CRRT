import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  createWidgetAgentSession,
  fetchAgentEligibility,
  fetchProjectComments,
  fetchWidgetAgentEligibility,
  mutateWidgetFeedback,
  normalizeCommentAnchor,
  patchReviewStatus,
  postComment,
  deleteComment,
  startWidgetAgentUpgrade,
} from '../components/FeedbackWidget/api'

const API = 'https://api.example.com'
const widgetSession = { accessToken: `crrt_widget_${'a'.repeat(43)}`, displayName: 'Ada', expiresAt: '2099-01-01T00:00:00Z' }

it('normalizes only anchors that match the comment target type', () => {
  const base = { id: 'point', projectId: 'project', pageUrl: API, selector: '#buy', x: 1, y: 2, body: 'Note', reviewStatus: 'open' as const, createdAt: '2026-11-27' }
  const anchor = { elementX: .2, elementY: .8 }
  expect(normalizeCommentAnchor({ ...base, targetType: 'element_point', anchor }))
    .toEqual({ ...base, targetType: 'element_point', ...anchor, anchor: null })
  expect(normalizeCommentAnchor({ ...base, targetType: 'text_range', anchor }))
    .toEqual({ ...base, targetType: 'text_range', anchor: null })
  expect(normalizeCommentAnchor({ ...base, targetType: 'text_range', anchor: null }))
    .toEqual({ ...base, targetType: 'text_range', anchor: null })
})

function mockFetch(impl: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const spy = vi.fn(impl)
  vi.stubGlobal('fetch', spy)
  return spy
}

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
}

describe('fetchProjectComments', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('GETs the comments endpoint with URL-encoded projectId', async () => {
    const spy = mockFetch(() => jsonResponse([]))
    await fetchProjectComments(API, 'acme/internal')
    expect(spy).toHaveBeenCalledWith(`${API}/v1/public/comments?projectKey=acme%2Finternal&elementPointAnchors=1`, { signal: undefined })
  })

  it('normalizes reviewStatus on each comment', async () => {
    mockFetch(() => jsonResponse([
      { id: 'a', reviewStatus: 'accepted' },
      { id: 'b', reviewStatus: 'banana' },
      { id: 'c' },
    ]))
    const out = await fetchProjectComments(API, 'p')
    expect(out.map((c) => c.reviewStatus)).toEqual(['accepted', 'open', 'open'])
  })

  it('rejects transient errors so refresh preserves loaded feedback', async () => {
    mockFetch(() => new Response('boom', { status: 500 }))
    await expect(fetchProjectComments(API, 'p')).rejects.toThrow('Could not refresh feedback')
  })

  it('rejects malformed responses', async () => {
    mockFetch(() => jsonResponse({ items: [] }))
    await expect(fetchProjectComments(API, 'p')).rejects.toThrow('Invalid feedback response')
  })

  it('propagates network errors', async () => {
    mockFetch(() => { throw new Error('offline') })
    await expect(fetchProjectComments(API, 'p')).rejects.toThrow('offline')
  })
})

describe('fetchAgentEligibility', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('hits /v1/agent/eligibility with the project_id query param', async () => {
    const spy = mockFetch(() => jsonResponse({}))
    await fetchAgentEligibility(API, 'acme/internal')
    const calledUrl = spy.mock.calls[0]![0] as string
    expect(calledUrl).toContain('/v1/agent/eligibility')
    expect(calledUrl).toContain('project_id=acme%2Finternal')
  })

  it('maps the camelCase response shape', async () => {
    mockFetch(() => jsonResponse({
      canRequest: true,
      mustSignUp: true,
      isProjectMember: true,
      currentTier: 'pro',
    }))
    expect(await fetchAgentEligibility(API, 'p')).toEqual({
      canRequest: true,
      mustSignUp: true,
      isProjectMember: true,
      currentTier: 'pro',
    })
  })

  it('maps the snake_case response shape', async () => {
    mockFetch(() => jsonResponse({
      can_request: true,
      must_sign_up: true,
      is_project_member: true,
      current_tier: 'free',
    }))
    expect(await fetchAgentEligibility(API, 'p')).toEqual({
      canRequest: true,
      mustSignUp: true,
      isProjectMember: true,
      currentTier: 'free',
    })
  })

  it('defaults missing fields to false / null', async () => {
    mockFetch(() => jsonResponse({}))
    expect(await fetchAgentEligibility(API, 'p')).toEqual({
      canRequest: false,
      mustSignUp: false,
      isProjectMember: false,
      currentTier: null,
    })
  })

  it('returns null for non-OK responses', async () => {
    mockFetch(() => new Response('nope', { status: 404 }))
    expect(await fetchAgentEligibility(API, 'p')).toBeNull()
  })

  it('returns null when fetch throws', async () => {
    mockFetch(() => { throw new Error('offline') })
    expect(await fetchAgentEligibility(API, 'p')).toBeNull()
  })
})

describe('premium widget Agent API', () => {
  beforeEach(() => { vi.unstubAllGlobals() })
  afterEach(() => { vi.unstubAllGlobals() })

  it('checks eligibility with encoded page scope and widget authorization', async () => {
    const spy = mockFetch(() => jsonResponse({ state: 'ready', comments: [] }))
    await fetchWidgetAgentEligibility(API, 'acme/internal', 'https://site.test/a b', widgetSession)
    const [url, init] = spy.mock.calls[0]!
    expect(url).toContain('/v1/widget/agent/eligibility?')
    expect(new URL(url as string).searchParams.get('projectKey')).toBe('acme/internal')
    expect(new URL(url as string).searchParams.get('pageUrl')).toBe('https://site.test/a b')
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json', Authorization: `Bearer ${widgetSession.accessToken}` })
  })

  it('creates exact sessions and lifecycle mutations through authenticated widget endpoints', async () => {
    const spy = mockFetch(() => jsonResponse({ slug: 's', token: 't' }))
    const handoff = { projectKey: 'p', pageUrl: 'https://site.test', commentIds: ['c1'], idempotencyKey: 'idem' }
    const lifecycle = { projectKey: 'p', pageUrl: 'https://site.test', commentIds: ['c1'], action: 'accept' as const }
    await createWidgetAgentSession(API, handoff, widgetSession)
    await mutateWidgetFeedback(API, lifecycle, widgetSession)
    await startWidgetAgentUpgrade(API, { projectKey: 'p', pageUrl: 'https://site.test' }, widgetSession)

    expect(spy.mock.calls.map(([url]) => url)).toEqual([
      `${API}/v1/widget/agent/session`,
      `${API}/v1/widget/feedback`,
      `${API}/v1/widget/agent/upgrade`,
    ])
    expect(spy.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'POST', 'POST'])
    expect(JSON.parse(spy.mock.calls[0]![1]!.body as string)).toEqual(handoff)
    expect(JSON.parse(spy.mock.calls[1]![1]!.body as string)).toEqual(lifecycle)
    for (const [, init] of spy.mock.calls) {
      expect(init?.headers).toEqual({ 'Content-Type': 'application/json', Authorization: `Bearer ${widgetSession.accessToken}` })
    }
  })
})

describe('postComment', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('POSTs JSON and returns the parsed body on success', async () => {
    const spy = mockFetch(() => jsonResponse({ id: '1', body: 'hi' }))
    const result = await postComment(API, { body: 'hi' })
    expect(result).toEqual({ id: '1', body: 'hi' })
    const init = spy.mock.calls[0]![1]!
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ body: 'hi' })
  })

  it('throws a user-facing error and warns on non-OK response', async () => {
    mockFetch(() => new Response('nope', { status: 500 }))
    await expect(postComment(API, { body: 'hi' })).rejects.toThrow('Could not send feedback. Try again.')
    expect(console.warn).toHaveBeenCalledOnce()
  })
})

describe('patchReviewStatus', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('PATCHes id + reviewStatus as JSON', async () => {
    const spy = mockFetch(() => jsonResponse({}))
    await patchReviewStatus(API, 'abc', 'accepted')
    const [, init] = spy.mock.calls[0]!
    expect(init!.method).toBe('PATCH')
    expect(JSON.parse(init!.body as string)).toEqual({ id: 'abc', reviewStatus: 'accepted' })
  })

  it('throws a user-facing error when the request fails or the server refuses', async () => {
    mockFetch(() => { throw new Error('boom') })
    await expect(patchReviewStatus(API, 'abc', 'accepted')).rejects.toThrow('Could not update feedback. Try again.')
    mockFetch(() => new Response('{}', { status: 500 }))
    await expect(patchReviewStatus(API, 'abc', 'accepted')).rejects.toThrow('Could not update feedback. Try again.')
    expect(console.warn).toHaveBeenCalledTimes(2)
  })
})

describe('deleteComment', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('DELETEs by id and projectKey and resolves on success or when already gone', async () => {
    for (const status of [204, 404]) {
      const spy = mockFetch(() => new Response(null, { status }))
      await expect(deleteComment(API, 'abc', 'proj')).resolves.toBeUndefined()
      const [url, init] = spy.mock.calls[0]!
      expect(init!.method).toBe('DELETE')
      expect(String(url)).toContain('id=abc')
      expect(String(url)).toContain('projectKey=proj')
    }
  })

  it('throws a user-facing error when the request fails or the server refuses', async () => {
    mockFetch(() => { throw new Error('boom') })
    await expect(deleteComment(API, 'abc', 'proj')).rejects.toThrow('Could not delete feedback. Try again.')
    mockFetch(() => new Response('{}', { status: 500 }))
    await expect(deleteComment(API, 'abc', 'proj')).rejects.toThrow('Could not delete feedback. Try again.')
    expect(console.warn).toHaveBeenCalledTimes(2)
  })
})

it('reports private mode and requests login after an anonymous submit is rejected', async () => {
  mockFetch(() => new Response('{}', { status: 401 }))
  const privacy = vi.fn(), login = vi.fn()
  expect(await fetchProjectComments(API, 'private', privacy)).toEqual([])
  expect(privacy).toHaveBeenCalledWith(true)
  expect(await postComment(API, {}, login)).toBeNull()
  expect(login).toHaveBeenCalledOnce()
  await postComment(API, {})
})

it('surfaces Cloud plan errors from public widgets instead of silently dropping submissions', async () => {
  for (const status of [402,409]) {
    mockFetch(() => new Response(JSON.stringify({code:'plan_limit',error:'Owner allowance exhausted. Usage: 2000/2000.'}),{status}))
    await expect(postComment(API,{body:'feedback'})).rejects.toThrow('Usage: 2000/2000')
  }
  mockFetch(() => new Response(JSON.stringify({code:'plan_limit'}),{status:409}))
  await expect(postComment(API,{})).rejects.toThrow('Cloud plan limit')
  mockFetch(() => new Response('{}',{status:409}));await expect(postComment(API,{})).rejects.toThrow('Could not send feedback')
  mockFetch(() => new Response('invalid',{status:409}));await expect(postComment(API,{})).rejects.toThrow('Could not send feedback')
})
