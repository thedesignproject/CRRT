import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('../lib/widgetLogin', async (importOriginal) => ({ ...await importOriginal<typeof import('../lib/widgetLogin')>(), startWidgetLogin: vi.fn(), widgetComments: vi.fn(() => ({ label: 'mine' })), widgetRequest: vi.fn() }))
import { WidgetRequestError, startWidgetLogin, widgetRequest } from '../lib/widgetLogin'
import { useWidgetLogin } from '../components/FeedbackWidget/useWidgetLogin'
const session = { accessToken: `crrt_widget_${'a'.repeat(43)}`, displayName: 'Ada', expiresAt: '2099-01-01' }
beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); vi.mocked(startWidgetLogin).mockResolvedValue(session); vi.mocked(widgetRequest).mockResolvedValue({} as never) })
it('logs in, exposes the adapter, revokes and clears the session', async () => {
  const { result } = renderHook(() => useWidgetLogin('https://crrt.ai/api', 'p'))
  await act(() => result.current.logout()); expect(widgetRequest).not.toHaveBeenCalled()
  await act(() => result.current.login()); expect(result.current.session).toEqual(session); expect(result.current.comments).toEqual({ label: 'mine' })
  await act(() => result.current.logout()); expect(widgetRequest).toHaveBeenCalledWith('https://crrt.ai/api', '/v1/widget/auth/exchange', session, { method: 'DELETE' }); expect(result.current.session).toBeNull()
})
it('keeps errors visible and does not silently sign out on failed revocation', async () => {
  const { result } = renderHook(() => useWidgetLogin('api', 'p'))
  vi.mocked(startWidgetLogin).mockRejectedValueOnce(new Error('blocked')); await act(() => result.current.login()); expect(result.current.error).toBe('blocked')
  await act(() => result.current.login()); vi.mocked(widgetRequest).mockRejectedValueOnce(new Error('offline')); await act(() => result.current.logout()); expect(result.current.session).toEqual(session); expect(result.current.error).toBe('offline')
})
it('clears an expired session without trying to revoke it', async () => {
  vi.mocked(startWidgetLogin).mockResolvedValue({ ...session, expiresAt: '2000-01-01' })
  const { result } = renderHook(() => useWidgetLogin('api', 'p')); await act(() => result.current.login()); await act(() => result.current.logout()); expect(widgetRequest).not.toHaveBeenCalled(); expect(result.current.session).toBeNull()
})
it('deduplicates attempts and discards a late success after cancellation', async () => {
  let finish!: (value: typeof session) => void
  vi.mocked(startWidgetLogin).mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  const { result } = renderHook(() => useWidgetLogin('api', 'p'))
  let pending!: Promise<void>
  act(() => { pending = result.current.login() }); await act(() => result.current.login()); expect(startWidgetLogin).toHaveBeenCalledOnce()
  act(() => result.current.cancel()); await act(async () => { finish(session); await pending }); expect(result.current.session).toBeNull(); expect(result.current.busy).toBe(false)
  act(() => result.current.cancel())
})
it('aborts pending attempts on project changes and unmount, ignoring cancellation errors', async () => {
  vi.mocked(startWidgetLogin).mockImplementation((_api, _project, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))) }))
  const { result, rerender, unmount } = renderHook(({ project }) => useWidgetLogin('api', project), { initialProps: { project: 'a' } })
  let pending!: Promise<void>; act(() => { pending = result.current.login() })
  rerender({ project: 'b' }); await act(() => pending); expect(result.current.error).toBe(''); expect(result.current.busy).toBe(false)
  act(() => { pending = result.current.login() }); unmount(); await pending
})

it('recovers when revocation succeeded but its response was lost', async () => {
  const { result } = renderHook(() => useWidgetLogin('api', 'p'))
  await act(() => result.current.login())
  vi.mocked(widgetRequest).mockRejectedValueOnce(new Error('offline'))
  await act(() => result.current.logout())
  expect(result.current.session).toEqual(session)
  vi.mocked(widgetRequest).mockRejectedValueOnce(new WidgetRequestError(401))
  await act(() => result.current.logout())
  expect(result.current.session).toBeNull()
  expect(result.current.error).toBe('')
})
it('retains the session when revocation is forbidden', async () => {
  const { result } = renderHook(() => useWidgetLogin('api', 'p'))
  await act(() => result.current.login())
  vi.mocked(widgetRequest).mockRejectedValueOnce(new WidgetRequestError(403))
  await act(() => result.current.logout())
  expect(result.current.session).toEqual(session)
  expect(result.current.error).toContain('Could not save')
})
it.each(['success', 'failure'] as const)('ignores a stale logout %s after switching projects and logging in', async (outcome) => {
  let resolve!: (value: Response) => void
  let reject!: (cause: Error) => void
  vi.mocked(widgetRequest).mockImplementationOnce(() => new Promise((yes, no) => { resolve = yes; reject = no }))
  const { result, rerender } = renderHook(({ project }) => useWidgetLogin('api', project), { initialProps: { project: 'a' } })
  await act(() => result.current.login())
  let pending!: Promise<void>
  act(() => { pending = result.current.logout() })
  rerender({ project: 'b' })
  const next = { ...session, accessToken: 'new-token' }
  vi.mocked(startWidgetLogin).mockResolvedValueOnce(next)
  await act(() => result.current.login())
  await act(async () => { if (outcome === 'success') resolve(new Response()); else reject(new Error('offline')); await pending })
  expect(result.current.session).toEqual(next)
  expect(result.current.error).toBe('')
})


it('restores a session on remount without opening another login', async () => {
  const first = renderHook(() => useWidgetLogin('/api', 'one'))
  await act(() => first.result.current.login()); first.unmount()
  const restored = renderHook(() => useWidgetLogin('/api', 'one'))
  expect(restored.result.current.session).toEqual(session)
  expect(startWidgetLogin).toHaveBeenCalledOnce()
  const other = renderHook(() => useWidgetLogin('/api', 'two'))
  expect(other.result.current.session).toBeNull()
})

it('synchronizes storage changes and clears only the rejected current credential', async () => {
  const { widgetSessionKey, WIDGET_SESSION_REJECTED } = await import('../lib/widgetSessionStorage')
  const key = widgetSessionKey('/api', 'one')
  const hook = renderHook(() => useWidgetLogin('/api', 'one'))
  await act(() => hook.result.current.login())
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' })))
  expect(hook.result.current.session).toEqual(session)
  localStorage.removeItem(key)
  act(() => window.dispatchEvent(new StorageEvent('storage', { key })))
  expect(hook.result.current.session).toBeNull()
  await act(() => hook.result.current.login())
  const reject = (apiBase: string, token: string) => act(() => { window.dispatchEvent(new CustomEvent(WIDGET_SESSION_REJECTED, { detail: { apiBase, token } })) })
  reject('/different', session.accessToken); reject('/api', 'old-token')
  expect(hook.result.current.session).toEqual(session)
  reject('/api', session.accessToken)
  expect(hook.result.current.session).toBeNull(); expect(localStorage.getItem(key)).toBeNull()
  reject('/api', session.accessToken)
  await act(() => hook.result.current.login())
  localStorage.clear()
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: null })))
  expect(hook.result.current.session).toBeNull()
})

it.each(['rewritten', 'refused', 'signed out elsewhere'] as const)('ends signed out when the session is %s during sign-out', async (meanwhile) => {
  const { widgetSessionKey, WIDGET_SESSION_REJECTED } = await import('../lib/widgetSessionStorage')
  const key = widgetSessionKey('/api', 'one')
  let finish!: (value: Response) => void
  vi.mocked(widgetRequest).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  const { result } = renderHook(() => useWidgetLogin('/api', 'one'))
  await act(() => result.current.login())
  const { person } = result.current
  let pending!: Promise<void>
  act(() => { pending = result.current.logout() })
  act(() => {
    if (meanwhile === 'refused') { window.dispatchEvent(new CustomEvent(WIDGET_SESSION_REJECTED, { detail: { apiBase: '/api', token: session.accessToken } })); return }
    if (meanwhile === 'rewritten') localStorage.setItem(key, JSON.stringify({ ...session, expiresAt: '2099-02-01' }))
    else localStorage.removeItem(key)
    window.dispatchEvent(new StorageEvent('storage', { key }))
  })
  await act(async () => { finish(new Response()); await pending })
  expect(result.current.session).toBeNull()
  expect(result.current.person).toBe(person + 1)
  expect(localStorage.getItem(key)).toBeNull()
})
it('leaves another account signed in when an earlier sign-out or refusal answers late', async () => {
  const { widgetSessionKey, WIDGET_SESSION_REJECTED } = await import('../lib/widgetSessionStorage')
  const key = widgetSessionKey('/api', 'one')
  const other = { ...session, accessToken: `crrt_widget_${'b'.repeat(43)}`, displayName: 'Bea' }
  const { result } = renderHook(() => useWidgetLogin('/api', 'one'))
  await act(() => result.current.login())
  // Bea's session is stored, but this tab has not heard about it yet.
  localStorage.setItem(key, JSON.stringify(other))
  act(() => { window.dispatchEvent(new CustomEvent(WIDGET_SESSION_REJECTED, { detail: { apiBase: '/api', token: session.accessToken } })) })
  expect(result.current.session).toBeNull()
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key })) })
  expect(result.current.session).toEqual(other)
  let finish!: (value: Response) => void
  vi.mocked(widgetRequest).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  let pending!: Promise<void>
  act(() => { pending = result.current.logout() })
  localStorage.setItem(key, JSON.stringify(session))
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key })) })
  await act(async () => { finish(new Response()); await pending })
  expect(result.current.session).toEqual(session)
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(session)
})
it('keeps a guest sign-in open when another tab clears unrelated storage', async () => {
  vi.mocked(startWidgetLogin).mockReturnValueOnce(new Promise(() => {}))
  const { result } = renderHook(() => useWidgetLogin('/api', 'one'))
  act(() => { void result.current.login() })
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: null })) })
  expect(result.current.busy).toBe(true)
})
