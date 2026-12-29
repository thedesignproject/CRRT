import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { listeners, stored, sendMessage } = vi.hoisted(() => {
  vi.stubEnv('WXT_SUPABASE_URL', 'https://project.supabase.test')
  vi.stubEnv('WXT_SUPABASE_ANON_KEY', 'anon')
  vi.stubEnv('WXT_API_BASE', 'https://api.test')
  return { listeners: new Set<(changes: object, area: string) => void>(), stored: new Map<string, unknown>(), sendMessage: vi.fn() }
})
vi.mock('wxt/browser', () => {
  const write = (key: string, newValue: unknown) => {
    const change = { [key]: { oldValue: stored.get(key), newValue } }
    if (newValue === undefined) stored.delete(key); else stored.set(key, newValue)
    for (const listener of [...listeners]) listener(change, 'local')
  }
  return { browser: { runtime: { sendMessage }, storage: {
    onChanged: { addListener: (listener: never) => listeners.add(listener), removeListener: (listener: never) => listeners.delete(listener) },
    local: {
      get: async (key: string) => ({ [key]: stored.get(key) }),
      set: async (values: object) => { for (const [key, value] of Object.entries(values)) write(key, value) },
      remove: async (key: string) => write(key, undefined),
    },
  } } }
})
import { createExtensionSupabase, handleAuthMessage, withExclusiveAuth } from './auth'
import { ExtensionWidget } from './personal-widget'

const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '')
const token = (sub: string, email: string) => `${encode({ alg: 'HS256' })}.${encode({ sub, email, exp: 4e9 })}.${sub}`
const reader = (authorization: string) => JSON.parse(atob(authorization.split('.')[1])) as { sub: string; email: string }
const page = { url: 'https://shop.test/', width: 800, height: 600, scrollX: 0, scrollY: 0, liveIds: [], capture: vi.fn(), selecting: vi.fn(), track: vi.fn(), highlight: vi.fn() }
const feedback = { id: 'c', projectId: 'p', pageUrl: page.url, selector: 'body', x: 1, y: 1, body: 'Ada feedback', authorName: 'Ada', createdAt: '2026-12-27T00:00:00Z' }
let view: ReturnType<typeof render>
let client: ReturnType<typeof createExtensionSupabase>
let writes: string[]
let posts: { visibility: string; projectId: string }[]
let held: Promise<void> | undefined
let project: { publicKey: string; name: string; allowedOrigins: string[]; role: string }
const saveSession = (sub: string, email = `${sub}@example.test`) => client.auth.setSession({ access_token: token(sub, email), refresh_token: sub })
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(50) })
const draft = () => document.querySelector('textarea')?.value ?? null

beforeEach(async () => {
  vi.useFakeTimers()
  stored.clear(); writes = []; posts = []; held = undefined
  project = { publicKey: 'p', name: 'Shop', allowedOrigins: ['shop.test'], role: 'member' }
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input), { sub, email } = reader(new Headers(init?.headers).get('Authorization')!)
    if (url.includes('/auth/v1/logout')) return new Response(null, { status: 204 })
    if (url.includes('/auth/v1/user')) return Response.json({ id: sub, email })
    if (init?.method === 'POST') {
      const post = JSON.parse(String(init.body))
      writes.push(sub); posts.push(post)
      await held
      return post.visibility === 'internal' && project.role === 'guest'
        ? Response.json({ error: 'Nothing was sent. Choose Shared to send it to everyone in the project.' }, { status: 403 })
        : Response.json(feedback)
    }
    await held
    if (url.endsWith('/v1/projects')) return Response.json([project])
    return Response.json({ items: sub === 'ada' ? [feedback] : [], total: 0 })
  }))
  client = createExtensionSupabase()
  // The background's real sign-in handler, lock and Supabase client answer the widget.
  sendMessage.mockImplementation(async (message) => {
    try { return { ok: true, data: await handleAuthMessage(client, message) } }
    catch (error) { return { ok: false, error: (error as Error).message } }
  })
  await saveSession('ada')
  view = render(<ExtensionWidget activate={false} page={page as never} />)
  await flush()
  view.rerender(<ExtensionWidget activate={false} page={{ ...page, target: { url: page.url, x: 5, y: 4, selector: 'body' } } as never} />)
  await flush()
  fireEvent.keyDown(window, { key: 'f' })
  fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Ada draft' } })
  expect(document.body).toHaveTextContent('Ada feedback')
})
afterEach(async () => { cleanup(); await client.auth.stopAutoRefresh(); vi.useRealTimers(); vi.unstubAllGlobals() })

it.each(['signs out', 'is replaced by another'])('removes an account’s widget as soon as it %s, then finds the new one', async (change) => {
  await act(async () => {
    if (change === 'signs out') await handleAuthMessage(client, { type: 'auth:sign-out' })
    else await withExclusiveAuth(client, () => saveSession('bea'))
  })
  expect(draft()).toBeNull()
  expect(document.body).not.toHaveTextContent('Ada feedback')
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
  expect(screen.getByRole('button', { name: 'Open CRRT menu' })).toBeInTheDocument()
  expect(document.body).not.toHaveTextContent('Ada feedback')
  expect(writes).toEqual([])
})

it('keeps the draft for the same person through a token refresh, a new email and failed lookups', async () => {
  await act(async () => { await withExclusiveAuth(client, () => saveSession('ada', 'renamed@example.test')) })
  await flush()
  expect(draft()).toBe('Ada draft')
  await act(async () => { await saveSession('ada', 'renamed@example.test') })
  await flush()
  expect(draft()).toBe('Ada draft')
  expect(screen.getByTitle('Signed in as renamed@example.test')).toBeInTheDocument()
  sendMessage.mockResolvedValue({ ok: false, error: 'offline' })
  await act(async () => { for (const listener of [...listeners]) listener({}, 'local') })
  await flush()
  expect(draft()).toBe('Ada draft')
  expect(document.body).toHaveTextContent('Ada feedback')
})

it('sends nothing when another account answers before the widget hears about it', async () => {
  sendMessage.mockResolvedValue({ ok: true, data: { accessToken: token('bea', 'ada@example.test'), email: 'ada@example.test', userId: 'bea' } })
  await act(async () => { fireEvent.click(screen.getByLabelText('Send')) })
  await flush()
  expect(writes).toEqual([])
  expect(draft()).toBe('Ada draft')
})

const audience = () => screen.queryByLabelText<HTMLSelectElement>('Feedback audience')?.value
const chooseInternal = () => act(async () => { fireEvent.change(screen.getByLabelText('Feedback audience'), { target: { value: 'internal' } }) })
const send = async () => { await act(async () => { fireEvent.click(screen.getByLabelText('Send')) }); await flush() }

it.each(['token refresh', 'new email', 'unrelated storage change'])('keeps Internal and the list scope for the same person and project after a %s', async (change) => {
  await chooseInternal()
  fireEvent.click(screen.getByRole('button', { name: /All feedback/ }))
  await act(async () => {
    if (change === 'unrelated storage change') for (const listener of [...listeners]) listener({}, 'local')
    else await saveSession('ada', change === 'new email' ? 'renamed@example.test' : undefined)
  })
  await flush()
  expect(audience()).toBe('internal')
  expect(screen.getByRole('button', { name: /All feedback/ }).style.color).toBe('var(--fw-active-label)')
  await send()
  expect(posts).toMatchObject([{ body: 'Ada draft', visibility: 'internal' }])
})

it('starts again at Shared in another project', async () => {
  await chooseInternal()
  project = { ...project, publicKey: 'q' }
  await act(async () => { for (const listener of [...listeners]) listener({}, 'local') })
  await flush()
  view.rerender(<ExtensionWidget activate={false} page={{ ...page, target: { url: page.url, x: 6, y: 4, selector: 'body' } } as never} />)
  await flush()
  expect(audience()).toBe('shared')
})

const reload = () => act(async () => { for (const listener of [...listeners]) listener({}, 'local') })

it.each(['known', 'unknown'])('keeps an Internal draft Internal until the person picks Shared when the lost permission is %s to the widget', async (state) => {
  await chooseInternal()
  project = { ...project, role: 'guest' }
  if (state === 'known') await reload()
  await flush()
  await send()
  expect(posts).toMatchObject([{ visibility: 'internal' }])
  expect(screen.getByRole('alert')).toHaveTextContent('Nothing was sent. Choose Shared')
  expect(draft()).toBe('Ada draft')
  expect(audience()).toBe('internal')
  await act(async () => { fireEvent.change(screen.getByLabelText('Feedback audience'), { target: { value: 'shared' } }) })
  expect(audience()).toBe(state === 'known' ? undefined : 'shared')
  await send()
  expect(posts).toMatchObject([{ visibility: 'internal' }, { body: 'Ada draft', visibility: 'shared' }])
  expect(draft()).toBeNull()
})

it('sends the audience it shows after the permission is lost and restored', async () => {
  await chooseInternal()
  project = { ...project, role: 'guest' }
  await reload(); await flush()
  project = { ...project, role: 'member' }
  expect(audience()).toBe('internal')
  await send()
  expect(posts).toMatchObject([{ visibility: 'internal' }])
  expect(draft()).toBeNull()
})

it('sends once for a double click, never as Shared', async () => {
  await chooseInternal()
  project = { ...project, role: 'guest' }
  for (const detail of [1, 2]) {
    await act(async () => { fireEvent.click(screen.getByLabelText('Send'), { detail }) })
    await flush()
  }
  expect(posts).toMatchObject([{ visibility: 'internal' }])
  expect(draft()).toBe('Ada draft')
})

it.each(['person', 'project'])('leaves the choice for the next %s alone when an earlier send is refused late', async (change) => {
  await chooseInternal()
  let release!: () => void
  held = new Promise<void>((resolve) => { release = resolve })
  await send()
  const answered = held
  held = undefined
  if (change === 'project') project = { ...project, publicKey: 'q' }
  await act(async () => { await saveSession(change === 'person' ? 'bea' : 'ada') })
  await flush()
  view.rerender(<ExtensionWidget activate={false} page={{ ...page, target: { url: page.url, x: 6, y: 4, selector: 'body' } } as never} />)
  await flush()
  await chooseInternal()
  project = { ...project, role: 'guest' }
  release()
  await act(async () => { await answered }); await flush()
  expect(audience()).toBe('internal')
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['the account leaves', 'the widget is removed'])('sends nothing when %s while the screenshot is prepared', async (what) => {
  fireEvent.click(screen.getByLabelText('Send'))
  if (what === 'the widget is removed') view.unmount()
  else act(() => {
    const [key, oldValue] = [...stored][0]
    stored.clear()
    for (const listener of [...listeners]) listener({ [key]: { oldValue } }, 'local')
  })
  expect(draft()).toBeNull()
  await flush()
  expect(writes).toEqual([])
})
