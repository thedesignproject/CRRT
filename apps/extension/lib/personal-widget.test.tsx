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
let client: ReturnType<typeof createExtensionSupabase>
let writes: string[]
const saveSession = (sub: string, email = `${sub}@example.test`) => client.auth.setSession({ access_token: token(sub, email), refresh_token: sub })
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(50) })
const draft = () => document.querySelector('textarea')?.value ?? null

beforeEach(async () => {
  vi.useFakeTimers()
  stored.clear(); writes = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input), { sub, email } = reader(new Headers(init?.headers).get('Authorization')!)
    if (url.includes('/auth/v1/logout')) return new Response(null, { status: 204 })
    if (url.includes('/auth/v1/user')) return Response.json({ id: sub, email })
    if (init?.method === 'POST') { writes.push(sub); return Response.json(feedback) }
    if (url.endsWith('/v1/projects')) return Response.json([{ publicKey: 'p', name: 'Shop', allowedOrigins: ['shop.test'] }])
    return Response.json({ items: sub === 'ada' ? [feedback] : [], total: 0 })
  }))
  client = createExtensionSupabase()
  // The background's real sign-in handler, lock and Supabase client answer the widget.
  sendMessage.mockImplementation(async (message) => {
    try { return { ok: true, data: await handleAuthMessage(client, message) } }
    catch (error) { return { ok: false, error: (error as Error).message } }
  })
  await saveSession('ada')
  const view = render(<ExtensionWidget activate={false} page={page as never} />)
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
