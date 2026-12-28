import { beforeEach, describe, expect, it, vi } from 'vitest'

const sendMessage = vi.hoisted(() => vi.fn())
vi.mock('wxt/browser', () => ({ browser: { runtime: { sendMessage } } }))

import { importLocalProject, createPageComment, deletePageComment, extensionOwner, getExternalWorkDraft, listExtensionProjects, listPageComments, listProjectComments, sendExternalWork, updatePageComment } from './comments-api'

const comment = { id: 'a/b', projectId: null, pageUrl: 'https://example.com', pageHostname: 'example.com', x: 1, y: 2, selector: '#x', body: 'Hi', screenshotUrl: null, authorName: 'u@example.com', createdAt: 'now', updatedAt: 'now' }

beforeEach(() => {
  vi.restoreAllMocks(); sendMessage.mockReset()
  vi.stubEnv('WXT_API_BASE', 'https://crrt.ai/api/')
  sendMessage.mockResolvedValue({ ok: true, data: { accessToken: 'token', email: 'u@example.com' } })
})

describe('extension comments API client', () => {
  it('lists exact-page comments with authenticated headers', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ items: [comment] }), { status: 200 }))
    await expect(listPageComments('https://example.com/a?q=1#x')).resolves.toEqual({ items: [comment] })
    expect(fetch).toHaveBeenCalledWith('https://crrt.ai/api/v1/extension/comments?pageUrl=https%3A%2F%2Fexample.com%2Fa%3Fq%3D1%23x&limit=50&page=1&elementPointAnchors=1', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer token' }) }))
  })

  it('loads projects and scopes page comments to a selected project', async () => {
    const projects = [{ publicKey: 'p', name: 'Project', allowedOrigins: ['example.com'] }]
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(projects), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ ...comment, projectId: 'p' }] }), { status: 200 }))
    await expect(listExtensionProjects()).resolves.toEqual(projects)
    await listPageComments(comment.pageUrl, 2, 'p')
    expect(fetch.mock.calls[0]?.[0]).toBe('https://crrt.ai/api/v1/projects')
    expect(fetch.mock.calls[1]?.[0]).toContain('projectId=p')
  })

  it('loads all canonical project feedback without an exact page filter', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ items: [comment], total: 1 }), { status: 200 }))
    await listProjectComments('project', 2)
    expect(fetch).toHaveBeenCalledWith(
      'https://crrt.ai/api/v1/extension/comments?projectId=project&limit=50&page=2&elementPointAnchors=1',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer token' }) }),
    )
  })

  it('creates, updates, and deletes comments', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(comment), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(comment), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    await createPageComment({ projectId: 'p', pageUrl: comment.pageUrl, selector: '#x', x: 1, y: 2, body: 'Hi', screenshot: null })
    await updatePageComment('a/b', 'Updated')
    await expect(deletePageComment('a/b')).resolves.toBeUndefined()
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: expect.stringContaining('"projectId":"p"') })
    expect(fetch.mock.calls[1]?.[0]).toContain('/a%2Fb')
    expect(fetch.mock.calls[2]?.[1]).toMatchObject({ method: 'DELETE' })
  })

  it('prepares and confirms external work through the shared endpoint', async () => {
    const prepared = { provider: 'github', connected: true, destination: 'acme/store', existing: null, draft: { title: 'T', body: 'B' } }
    const created = { issueNumber: 1, issueUrl: 'https://github.com/acme/store/issues/1', createdAt: 'now', created: true }
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(prepared), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(created), { status: 201 }))
    await expect(getExternalWorkDraft('a/b')).resolves.toEqual(prepared)
    await expect(sendExternalWork('a/b', 'github', { title: 'Edited', body: 'Body' })).resolves.toEqual(created)
    fetch.mockResolvedValueOnce(new Response(JSON.stringify(created), { status: 201 }))
    await sendExternalWork('a/b', 'linear', { title: 'T', body: 'B' }, undefined, 'connection:workspace:team')
    expect(JSON.parse(fetch.mock.calls[2]?.[1]?.body as string)).toEqual({ provider: 'linear', draft: { title: 'T', body: 'B' }, connection: 'connection:workspace:team' })
    expect(fetch.mock.calls[0]?.[0]).toContain('/a%2Fb/external-work?provider=github')
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ provider: 'github', draft: { title: 'Edited', body: 'Body' } }) })
  })

  it('rejects missing sessions and background failures', async () => {
    sendMessage.mockResolvedValueOnce({ ok: true, data: null })
    await expect(listPageComments('https://example.com')).rejects.toThrow('Sign in')
    sendMessage.mockResolvedValueOnce({ ok: false, error: 'auth down' })
    await expect(listPageComments('https://example.com')).rejects.toThrow('auth down')
    sendMessage.mockResolvedValueOnce(undefined)
    await expect(listPageComments('https://example.com')).rejects.toThrow('authentication is unavailable')
  })

  it('uses API error messages and status fallbacks', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Nope' }), { status: 400 }))
    await expect(listPageComments('https://example.com')).rejects.toThrow('Nope')
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('not json', { status: 503 }))
    await expect(listPageComments('https://example.com')).rejects.toThrow('CRRT request failed (503)')
  })
})

it('imports local data only after an explicit authenticated request',async()=>{
 const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({projectId:'chosen',imported:0}),{status:200}))
 expect(await importLocalProject('chosen','Local',[],'token')).toEqual({projectId:'chosen',imported:0})
 expect(fetch).toHaveBeenCalledWith('https://crrt.ai/api/v1/extension/import',expect.objectContaining({method:'POST',body:JSON.stringify({projectId:'chosen',name:'Local',comments:[]})}))
})

it.each([{accessToken:'other',email:'other@example.com'},null])('never sends import data under a changed background session (%j)',async session=>{
 sendMessage.mockResolvedValue({ok:true,data:session})
 const fetch=vi.spyOn(globalThis,'fetch')
 await expect(importLocalProject('chosen','Local',[],'token')).rejects.toThrow('Sign-in changed; import stopped')
 expect(fetch).not.toHaveBeenCalled()
})
it('sends nothing for the widget once another account is signed in', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}))
  const draft = { title: 'T', body: 'B' }
  const requests = (userId: string) => [
    () => listExtensionProjects(userId), () => listPageComments(comment.pageUrl, 1, 'p', userId), () => listProjectComments('p', 1, userId),
    () => createPageComment({ projectId: 'p', pageUrl: comment.pageUrl, selector: '#x', x: 1, y: 2, body: 'Hi', screenshot: null }, userId),
    () => updatePageComment('c', 'Hi', userId), () => deletePageComment('c', userId),
    () => getExternalWorkDraft('c', 'github', userId), () => sendExternalWork('c', 'github', draft, userId),
  ]
  sendMessage.mockResolvedValue({ ok: true, data: { accessToken: 'token', email: 'u@example.com', userId: 'bea' } })
  for (const send of requests('ada')) await expect(send()).rejects.toThrow('account changed')
  expect(fetch).not.toHaveBeenCalled()
  for (const send of requests('bea')) await send()
  expect(fetch).toHaveBeenCalledTimes(8)
})
it('pins import authorization to the initiating session and forwards cancellation',async()=>{
 const controller=new AbortController()
 const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({projectId:'chosen',imported:1}),{status:200}))
 await importLocalProject('chosen','Local',[],'token',controller.signal)
 expect(fetch).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({headers:expect.objectContaining({Authorization:'Bearer token'}),signal:controller.signal}))
})

it('asks who is signed in and reports when that is unavailable', async () => {
  sendMessage.mockResolvedValueOnce({ ok: true, data: 'owner' })
  await expect(extensionOwner()).resolves.toBe('owner')
  expect(sendMessage).toHaveBeenCalledWith({ type: 'auth:owner' })
  sendMessage.mockResolvedValueOnce({ ok: false, error: 'in progress' }).mockResolvedValueOnce(undefined)
  await expect(extensionOwner()).rejects.toThrow('in progress')
  await expect(extensionOwner()).rejects.toThrow('unavailable')
})
