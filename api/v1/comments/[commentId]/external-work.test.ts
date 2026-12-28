vi.mock('../../../_lib/tracker-dispatch-lock.js',()=>({withTrackerDispatchLock:vi.fn(async(_project:string,work:(signal:AbortSignal)=>Promise<unknown>,stopped:()=>Promise<void>)=>{try{return await work(new AbortController().signal)}finally{await stopped()}})}))
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@vercel/functions', () => ({ waitUntil: vi.fn() }))

vi.mock('../../../_lib/auth.js', () => ({ requireProjectCapability: vi.fn(), requireProjectCommentCapability: vi.fn(), requireUser: vi.fn() }))
vi.mock('../../../_lib/linear-connection.js', () => ({ getLinearAccessToken: vi.fn() }))
vi.mock('../../../_lib/linear.js', () => ({ createLinearIssue: vi.fn() }))
vi.mock('../../../_lib/jira-connection.js', () => ({ getJiraAccessToken: vi.fn() }))
vi.mock('../../../_lib/jira.js', () => ({ createJiraIssue: vi.fn(), getJiraDestinations: vi.fn() }))
vi.mock('../../../_lib/external-work-sync.js', () => ({ closeLinkedExternalWork: vi.fn() }))
vi.mock('../../../_lib/store.js', () => ({
  acceptCommentIfOpen: vi.fn(), claimCommentExternalWork: vi.fn(), finalizeCommentExternalWork: vi.fn(), getComment: vi.fn(), getCommentExternalWork: vi.fn(),
  getCommentForGithubIssue: vi.fn(), getGithubIssueConnection: vi.fn(), getProjectIntegration: vi.fn(), acknowledgeTrackerDispatchStopped: vi.fn().mockResolvedValue(undefined), beginTrackerDispatch: vi.fn(),
  releaseCommentExternalWork: vi.fn(),
}))
vi.mock('./github-issue.js', () => ({ default: vi.fn() }))
vi.mock('../../../_lib/github-app.js', () => ({ isGitHubInstallationActive: vi.fn() }))

import handler from './external-work.js'
import { isGitHubInstallationActive } from '../../../_lib/github-app.js'
import { waitUntil } from '@vercel/functions'
import githubIssueHandler from './github-issue.js'
import { closeLinkedExternalWork } from '../../../_lib/external-work-sync.js'
import { requireProjectCapability, requireProjectCommentCapability, requireUser } from '../../../_lib/auth.js'
import { getLinearAccessToken } from '../../../_lib/linear-connection.js'
import { createLinearIssue } from '../../../_lib/linear.js'
import { getJiraAccessToken } from '../../../_lib/jira-connection.js'
import { createJiraIssue, getJiraDestinations } from '../../../_lib/jira.js'
import { acceptCommentIfOpen, claimCommentExternalWork, finalizeCommentExternalWork, getComment, getCommentExternalWork, getCommentForGithubIssue, getGithubIssueConnection, getProjectIntegration, beginTrackerDispatch, releaseCommentExternalWork } from '../../../_lib/store.js'

function response() {
  return { statusCode: 200, body: null as unknown, headers: {} as Record<string, string>,
    status(code: number) { this.statusCode = code; return this }, json(body: unknown) { this.body = body; return this },
    end() { return this }, setHeader(key: string, value: string) { this.headers[key] = value } }
}
const call = (req: unknown, res: unknown) => (handler as unknown as (request: unknown, response: unknown) => Promise<unknown>)(req, res)
const post = (draft: unknown = { title: 'Title', body: 'Body' }) => ({ method: 'POST', query: { commentId: 'c' }, body: { provider: 'linear', draft }, headers: {} })

const comment = { id: 'c', projectId: 'p', body: 'Move the CTA above the fold', authorName: 'Client', pageUrl: 'https://example.com', imageUrl: null, selector: '#cta', x: 10, y: 20, targetType: 'element_point' as const, anchor: null, reviewStatus: 'accepted', updatedAt: 'version-1', githubIssue: null }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(closeLinkedExternalWork).mockResolvedValue(undefined)
  vi.mocked(requireUser).mockResolvedValue({ userId: 'u', email: 'u@example.com' })
  vi.mocked(requireProjectCommentCapability).mockResolvedValue({ role: 'member' })
  vi.mocked(requireProjectCapability).mockResolvedValue({ role: 'member' })
  vi.mocked(getComment).mockResolvedValue(comment as never)
  vi.mocked(getCommentForGithubIssue).mockResolvedValue(comment as never)
  vi.mocked(getGithubIssueConnection).mockResolvedValue({ owner: 'acme', repo: 'store', installationId: 1, connectionVersion: 'v' } as never)
  vi.mocked(isGitHubInstallationActive).mockResolvedValue(true)
  vi.mocked(getCommentExternalWork).mockResolvedValue(null)
  vi.mocked(getProjectIntegration).mockImplementation(async (_project, provider) => ({
    id: 'integration', containerId: provider === 'jira' ? '100' : 'team',
    containerName: 'WEB · Web', workspaceId: provider === 'jira' ? 'cloud' : 'workspace',
  } as never))
  vi.mocked(getLinearAccessToken).mockResolvedValue('linear-token')
  vi.mocked(getJiraAccessToken).mockResolvedValue('jira-token')
  vi.mocked(getJiraDestinations).mockResolvedValue([{
    id: 'cloud:100', cloudId: 'cloud', siteName: 'Acme Jira', siteUrl: 'https://acme.atlassian.net',
    projectId: '100', projectKey: 'WEB', projectName: 'Website',
  }])
  vi.mocked(claimCommentExternalWork).mockImplementation(async (input) => ({ id: 'work', state: 'creating', leaseToken: input.leaseToken } as never))
  vi.mocked(beginTrackerDispatch).mockResolvedValue(true)
  vi.mocked(createLinearIssue).mockResolvedValue({ externalId: 'issue', externalKey: 'WEB-1', externalUrl: 'https://linear.app/issue/WEB-1' })
  vi.mocked(createJiraIssue).mockResolvedValue({ externalId: 'jira-issue', externalKey: 'WEB-2', externalUrl: 'https://acme.atlassian.net/browse/WEB-2' })
  vi.mocked(finalizeCommentExternalWork).mockResolvedValue({ createdAt: 'now' } as never)
  vi.mocked(acceptCommentIfOpen).mockResolvedValue(comment as never)
})

describe('external work endpoint', () => {
  it('prepares a deterministic editable GitHub draft without exposing credentials', async () => {
    const res = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'github' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ provider: 'github', connected: true, destination: 'acme/store', draft: { title: expect.stringContaining('Move the CTA'), body: expect.stringContaining('Move the CTA') } })
    expect(JSON.stringify(res.body)).not.toContain('installationId')
    expect(res.body).not.toHaveProperty('reason')
    expect(isGitHubInstallationActive).toHaveBeenCalledWith(1)
  })

  it('reports a revoked GitHub installation but keeps the connection when GitHub cannot be reached', async () => {
    vi.mocked(isGitHubInstallationActive).mockResolvedValueOnce(false)
    let res = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'github' }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ provider: 'github', connected: false, reason: 'installation_revoked' })

    vi.mocked(isGitHubInstallationActive).mockRejectedValueOnce(new Error('github_installation_lookup_failed'))
    res = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'github' }, headers: {} }, res)
    expect(res.body).toMatchObject({ provider: 'github', connected: true })
    expect(res.body).not.toHaveProperty('reason')
  })

  it('dispatches sends through the provider adapter and rejects unsupported providers', async () => {
    const req = { method: 'POST', query: { commentId: 'c' }, body: { provider: 'github', draft: { title: 'T', body: 'B' } }, headers: {} }
    const res = response()
    await call(req, res)
    expect(githubIssueHandler).toHaveBeenCalledWith(req, res)

    const unsupported = response()
    await call({ ...req, body: { provider: 'asana' } }, unsupported)
    expect(unsupported.statusCode).toBe(400)
  })

  it('conceals inaccessible feedback', async () => {
    vi.mocked(requireProjectCommentCapability).mockResolvedValueOnce(null)
    const res = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'github' }, headers: {} }, res)
    expect(res.body).toBeNull()
    expect(getCommentForGithubIssue).not.toHaveBeenCalled()
  })

  it('validates methods, authentication, identifiers, and comment scope', async () => {
    let res = response()
    await call({ method: 'OPTIONS', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(204)

    res = response()
    await call({ method: 'PATCH', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(405)

    vi.mocked(requireUser).mockResolvedValueOnce(null)
    res = response()
    await call({ method: 'GET', query: { provider: 'github' }, headers: {} }, res)
    expect(res.body).toBeNull()

    res = response()
    await call({ method: 'GET', query: { provider: 'github' }, headers: {} }, res)
    expect(res.statusCode).toBe(400)

    vi.mocked(getComment).mockResolvedValueOnce(null)
    res = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'github' }, headers: {} }, res)
    expect(res.statusCode).toBe(404)

    vi.mocked(getComment).mockResolvedValueOnce({ ...comment, projectId: null } as never)
    res = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'github' }, headers: {} }, res)
    expect(res.statusCode).toBe(404)

    vi.mocked(getCommentForGithubIssue).mockResolvedValueOnce(null)
    res = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'github' }, headers: {} }, res)
    expect(res.statusCode).toBe(404)
  })

  it('reports disconnected projects, existing issues, and safe preparation failures', async () => {
    const existing = { issueNumber: 7, issueUrl: 'https://github.com/acme/store/issues/7', createdAt: 'now' }
    vi.mocked(getGithubIssueConnection).mockResolvedValueOnce(null)
    vi.mocked(getCommentForGithubIssue).mockResolvedValueOnce({ ...comment, githubIssue: existing } as never).mockResolvedValueOnce({ ...comment, githubIssue: existing } as never)
    let res = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'github' }, headers: {} }, res)
    expect(res.body).toMatchObject({ connected: false, destination: null, existing })
    expect(isGitHubInstallationActive).not.toHaveBeenCalled()

    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(getComment).mockRejectedValueOnce(new Error('database secret'))
    res = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'github' }, headers: {} }, res)
    expect(res.statusCode).toBe(500)
    expect(res.body).toEqual({ error: 'Could not prepare external work' })
  })

  it('prepares and durably creates Linear work before accepting feedback', async () => {
    const prepared = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'linear' }, headers: {} }, prepared)
    expect(prepared.body).toMatchObject({ provider: 'linear', connected: true, destination: 'WEB · Web' })

    const created = response()
    await call({ method: 'POST', query: { commentId: 'c' }, body: { provider: 'linear', draft: { title: 'Edited', body: 'Details' } }, headers: {} }, created)
    expect(created.statusCode).toBe(201)
    expect(createLinearIssue).toHaveBeenCalledWith('linear-token', { teamId: 'team', title: 'Edited', description: 'Details', signal: expect.any(AbortSignal) })
    expect(finalizeCommentExternalWork).toHaveBeenCalledWith(expect.objectContaining({
      externalKey: 'WEB-1', workspaceId: 'workspace', containerId: 'team',
    }))
  })

  it('prepares disconnected and already-created Linear work without leaking tokens', async () => {
    vi.mocked(getProjectIntegration).mockResolvedValueOnce(null)
    let res = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'linear' }, headers: {} }, res)
    expect(res.body).toMatchObject({ connected: false, destination: null, existing: null })

    vi.mocked(getCommentExternalWork).mockResolvedValueOnce({ state: 'created', externalId: 'i', externalKey: 'WEB-1', externalUrl: 'url', createdAt: 'now' } as never)
    res = response()
    await call({ method: 'GET', query: { commentId: 'c', provider: 'linear' }, headers: {} }, res)
    expect(res.body).toMatchObject({ existing: { externalKey: 'WEB-1', externalUrl: 'url' } })
    expect(JSON.stringify(res.body)).not.toContain('linear-token')
  })

  it('rejects rejected feedback, missing connections, and malformed drafts', async () => {
    vi.mocked(getCommentForGithubIssue).mockResolvedValueOnce({ ...comment, reviewStatus: 'rejected' } as never)
    let res = response()
    await call(post(), res)
    expect(res.statusCode).toBe(409)

    vi.mocked(getProjectIntegration).mockResolvedValueOnce(null)
    res = response()
    await call(post(), res)
    expect(res.statusCode).toBe(409)

    for (const draft of [{ title: 1, body: 'Body' }, { title: 'Title', body: 1 }, { title: ' ', body: 'Body' }, { title: 'Title', body: ' ' }]) {
      res = response()
      await call(post(draft), res)
      expect(res.statusCode).toBe(400)
    }
  })

  it('returns existing records and accepted claims without duplicate creation', async () => {
    const existing = { state: 'created', externalId: 'i', externalKey: 'WEB-1', externalUrl: 'url', createdAt: 'now' }
    vi.mocked(getCommentExternalWork).mockResolvedValueOnce(existing as never)
    vi.mocked(getCommentForGithubIssue).mockResolvedValueOnce({ ...comment, reviewStatus: 'open' } as never)
    let res = response()
    await call(post(), res)
    expect(res.body).toMatchObject({ created: false, externalUrl: 'url' })
    expect(acceptCommentIfOpen).toHaveBeenCalled()

    vi.mocked(getCommentExternalWork).mockResolvedValueOnce(existing as never)
    res = response()
    await call(post(), res)
    expect(res.body).toMatchObject({ created: false })

    vi.mocked(claimCommentExternalWork).mockResolvedValueOnce(existing as never)
    res = response()
    await call(post(), res)
    expect(res.body).toMatchObject({ created: false, externalUrl: 'url' })
  })

  it('reports active and uncertain competing claims', async () => {
    for (const claim of [null, { state: 'creating', leaseToken: 'other', uncertainAt: null }, { state: 'creating', leaseToken: 'other', uncertainAt: 'now' }]) {
      vi.mocked(claimCommentExternalWork).mockResolvedValueOnce(claim as never)
      const res = response()
      await call(post(), res)
      expect(res.statusCode).toBe(409)
    }
  })

  it('releases a claim when authorization changes and protects the provider call fence', async () => {
    vi.mocked(requireProjectCapability).mockResolvedValueOnce(null)
    let res = response()
    await call(post(), res)
    expect(releaseCommentExternalWork).toHaveBeenCalled()
    expect(createLinearIssue).not.toHaveBeenCalled()

    vi.mocked(beginTrackerDispatch).mockResolvedValueOnce(false)
    res = response()
    await call(post(), res)
    expect(res.statusCode).toBe(409)

    vi.mocked(finalizeCommentExternalWork).mockResolvedValueOnce(null)
    res = response()
    await call(post(), res)
    expect(res.statusCode).toBe(502)
  })

  it('releases only deterministic provider failures and returns safe creation errors', async () => {
    for (const failure of [new Error('linear_request_failed'), new Error('linear_issue_create_failed')]) {
      vi.mocked(createLinearIssue).mockRejectedValueOnce(failure)
      const res = response()
      await call(post(), res)
      expect(res.statusCode).toBe(502)
    }
    expect(releaseCommentExternalWork).toHaveBeenCalledTimes(2)

    vi.mocked(createLinearIssue).mockRejectedValueOnce(new Error('linear_result_indeterminate'))
    let res = response()
    await call(post(), res)
    expect(res.statusCode).toBe(502)
    expect(releaseCommentExternalWork).toHaveBeenCalledTimes(2)

    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(getComment).mockRejectedValueOnce('opaque')
    res = response()
    await call(post(), res)
    expect(res.statusCode).toBe(500)
    expect(res.body).toEqual({ error: 'External issue creation failed' })
  })

  it('creates Jira work in the project selected by an admin', async () => {
    const created = response()
    await call({
      method: 'POST', query: { commentId: 'c' },
      body: { provider: 'jira', draft: { title: 'Edited for Jira', body: 'Jira details' } }, headers: {},
    }, created)
    expect(created.statusCode).toBe(201)
    expect(getJiraDestinations).toHaveBeenCalledWith('jira-token')
    expect(createJiraIssue).toHaveBeenCalledWith('jira-token', {
      cloudId: 'cloud', siteUrl: 'https://acme.atlassian.net', projectId: '100',
      title: 'Edited for Jira', description: 'Jira details', signal: expect.any(AbortSignal),
    })
    expect(finalizeCommentExternalWork).toHaveBeenCalledWith(expect.objectContaining({
      externalKey: 'WEB-2', workspaceId: 'cloud', containerId: '100',
    }))
  })

  it('rejects Jira creation when the selected project is no longer available', async () => {
    vi.mocked(getJiraDestinations).mockResolvedValueOnce([])
    const res = response()
    await call({
      method: 'POST', query: { commentId: 'c' },
      body: { provider: 'jira', draft: { title: 'Edited for Jira', body: 'Jira details' } }, headers: {},
    }, res)
    expect(res.statusCode).toBe(502)
    expect(createJiraIssue).not.toHaveBeenCalled()
    expect(releaseCommentExternalWork).toHaveBeenCalled()
  })

  it('maps opaque Jira creation failures without treating them as deterministic', async () => {
    vi.mocked(createJiraIssue).mockRejectedValueOnce('opaque')
    const res = response()
    await call({
      method: 'POST', query: { commentId: 'c' },
      body: { provider: 'jira', draft: { title: 'Edited for Jira', body: 'Jira details' } }, headers: {},
    }, res)
    expect(res.statusCode).toBe(500)
    expect(releaseCommentExternalWork).not.toHaveBeenCalled()
  })

  it('preserves a concurrent rejection and schedules closure after creation is finalized', async () => {
    vi.mocked(acceptCommentIfOpen).mockImplementationOnce(async()=>{vi.mocked(getCommentForGithubIssue).mockResolvedValueOnce({ ...comment,reviewStatus:'rejected',updatedAt:'rejected-version' } as never);return null})
    const res = response()
    await call(post(), res)
    expect(res.statusCode).toBe(201)
    expect(closeLinkedExternalWork).toHaveBeenCalledWith('p', 'c', 'rejected-version')
    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise))
  })

  it('does not schedule closure when the comment disappears after creation', async () => {
    vi.mocked(acceptCommentIfOpen).mockImplementationOnce(async()=>{vi.mocked(getCommentForGithubIssue).mockResolvedValueOnce(null);return null})
    const res = response()
    await call(post(), res)
    expect(res.statusCode).toBe(201)
    expect(closeLinkedExternalWork).not.toHaveBeenCalled()
    expect(waitUntil).not.toHaveBeenCalled()
  })
})

it.each(['github','linear','jira'])('denies a %s draft after access is revoked during metadata lookup',async provider=>{
  vi.mocked(getCommentForGithubIssue).mockResolvedValueOnce(comment as never).mockRejectedValueOnce(new Error('forbidden'))
  const res=response();await call({method:'GET',query:{commentId:'c',provider},headers:{}},res)
  expect(res.statusCode).toBe(403);expect(res.body).not.toHaveProperty('draft')
  expect(getCommentForGithubIssue).toHaveBeenCalledWith('p','c','u')
  expect(isGitHubInstallationActive).not.toHaveBeenCalled()
})
it.each(['github','linear'])('returns 404 if the %s draft comment disappears during metadata lookup',async provider=>{
  vi.mocked(getCommentForGithubIssue).mockResolvedValueOnce(comment as never).mockResolvedValueOnce(null)
  const res=response();await call({method:'GET',query:{commentId:'c',provider},headers:{}},res)
  expect(res.statusCode).toBe(404)
  expect(isGitHubInstallationActive).not.toHaveBeenCalled()
})

it.each(['linear','jira'])('denies existing %s issue links and acceptance after authorization is revoked',async provider=>{
 vi.mocked(getCommentExternalWork).mockResolvedValueOnce({state:'created',externalUrl:'https://tracker.test/private'} as never)
 vi.mocked(acceptCommentIfOpen).mockRejectedValueOnce(new Error('forbidden'))
 const res=response();await call({...post(),body:{provider,draft:{title:'Title',body:'Body'}}},res)
 expect(res.statusCode).toBe(403);expect(res.body).toEqual({error:'Forbidden'})
 expect(createLinearIssue).not.toHaveBeenCalled();expect(createJiraIssue).not.toHaveBeenCalled()
})
it('denies a concurrent existing-issue claim after authorization is revoked',async()=>{
 vi.mocked(claimCommentExternalWork).mockResolvedValueOnce({state:'created',externalUrl:'https://tracker.test/private'} as never)
 vi.mocked(acceptCommentIfOpen).mockRejectedValueOnce(new Error('forbidden'))
 const res=response();await call(post(),res);expect(res.statusCode).toBe(403)
 expect(res.body).not.toHaveProperty('externalUrl')
})

it('does not dispatch Jira when access is revoked during destination preparation',async()=>{
 vi.mocked(getJiraDestinations).mockImplementationOnce(async()=>{
  vi.mocked(beginTrackerDispatch).mockRejectedValueOnce(new Error('forbidden'))
  return [{cloudId:'cloud',projectId:'100',siteUrl:'https://acme.atlassian.net'}] as never
 })
 const res=response();await call({...post(),body:{provider:'jira',draft:{title:'Title',body:'Body'}}},res)
 expect(res.statusCode).toBe(403);expect(createJiraIssue).not.toHaveBeenCalled();expect(releaseCommentExternalWork).toHaveBeenCalled()
 expect(beginTrackerDispatch).toHaveBeenCalledWith('p','c',expect.any(String),expect.any(String),'work')
})
it.each(['linear','jira'])('does not dispatch %s if the atomic actor check rejects the prepared request',async provider=>{
 vi.mocked(beginTrackerDispatch).mockRejectedValueOnce(new Error('forbidden'))
 const res=response();await call({...post(),body:{provider,draft:{title:'Title',body:'Body'}}},res)
 expect(res.statusCode).toBe(403);expect(createLinearIssue).not.toHaveBeenCalled();expect(createJiraIssue).not.toHaveBeenCalled()
 expect(releaseCommentExternalWork).toHaveBeenCalled()
})
it.each([['linear', null], ['linear', { id: 'reconnected' }], ['jira', { workspaceId: 'elsewhere' }], ['jira', { containerId: 'other' }]])('sends nothing to %s when the connection becomes %j before the send', async (provider, change) => {
  const before = await vi.mocked(getProjectIntegration)('p', provider as 'linear')
  vi.mocked(getProjectIntegration).mockResolvedValueOnce(before).mockResolvedValueOnce(change && { ...before!, ...change })
  const res = response()
  await call({ ...post(), body: { provider, draft: { title: 'Title', body: 'Body' } } }, res)
  expect(res.statusCode).toBe(409)
  expect(res.body).toEqual({ error: expect.stringContaining('no issue was created'), code: 'integration_changed' })
  expect(beginTrackerDispatch).not.toHaveBeenCalled()
  expect(createLinearIssue).not.toHaveBeenCalled()
  expect(createJiraIssue).not.toHaveBeenCalled()
  expect(releaseCommentExternalWork).toHaveBeenCalledOnce()
})

describe('the connection the sender saw', () => {
  const send = async (body: Record<string, unknown>) => {
    const res = response()
    await call({ ...post(), body: { provider: 'linear', draft: { title: 'Title', body: 'Body' }, ...body } }, res)
    return res
  }

  it('comes with Linear and Jira drafts, but not GitHub ones', async () => {
    for (const [provider, connection] of [['linear', JSON.stringify(['integration', 'workspace', 'team'])], ['jira', JSON.stringify(['integration', 'cloud', '100'])], ['github', undefined]]) {
      const res = response()
      await call({ method: 'GET', query: { commentId: 'c', provider }, headers: {} }, res)
      expect((res.body as { connection?: string }).connection).toBe(connection)
    }
  })

  it.each([['linear', JSON.stringify(['integration', 'workspace', 'team'])], ['jira', JSON.stringify(['integration', 'cloud', '100'])], ['linear', undefined]])('lets %s send with %s', async (provider, connection) => {
    expect((await send({ provider, connection })).statusCode).toBe(201)
  })

  it.each([
    ['another connection', { id: 'reconnected' }], ['another workspace', { workspaceId: 'elsewhere' }],
    ['another team in the same workspace', { containerId: 'other' }], ['no destination', { containerId: null }], ['no connection', null],
  ])('stops the send before any work when the project now has %s', async (_name, change) => {
    const before = await vi.mocked(getProjectIntegration)('p', 'linear')
    vi.mocked(getProjectIntegration).mockResolvedValue(change && { ...before!, ...change })
    const res = await send({ connection: JSON.stringify(['integration', 'workspace', 'team']) })
    expect(res.statusCode).toBe(409)
    expect(res.body).toMatchObject({ code: 'integration_changed' })
    expect(claimCommentExternalWork).not.toHaveBeenCalled()
    expect(getLinearAccessToken).not.toHaveBeenCalled()
    expect(createLinearIssue).not.toHaveBeenCalled()
  })

  it.each([null, 1, [JSON.stringify(['integration', 'workspace', 'team'])]])('rejects a malformed value (%j)', async (connection) => {
    const res = await send({ connection })
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ error: 'invalid_external_work_connection' })
    expect(claimCommentExternalWork).not.toHaveBeenCalled()
  })
})
