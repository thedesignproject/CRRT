import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockFlags = vi.hoisted(() => ({ mocksEnabled: false }))
vi.mock('../lib/mocks', () => ({ get mocksEnabled() { return mockFlags.mocksEnabled } }))
vi.mock('../api', () => ({
  cancelProjectInvite: vi.fn(),
  changeProjectMemberRole: vi.fn(),
  getProjectRepoConfig: vi.fn(),
  inviteProjectMember: vi.fn(),
  listProjectInvites: vi.fn(),
  listProjectMembers: vi.fn(),
  removeProjectMember: vi.fn(),
  renameProject: vi.fn(),
  updateProjectAllowedOrigins: vi.fn(),
  updateProjectRepoConfig: vi.fn(),
}))

import {
  cancelProjectInvite,
  changeProjectMemberRole,
  getProjectRepoConfig,
  inviteProjectMember,
  listProjectInvites,
  listProjectMembers,
  removeProjectMember,
  updateProjectRepoConfig,
  renameProject,
  updateProjectAllowedOrigins,
  type Project,
  type ProjectInvite,
  type ProjectMember,
  type RepoConfig,
} from '../api'
import { useProjectSettings } from './useProjectSettings'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((res, fail) => { resolve = res; reject = fail })
  return { promise, resolve, reject }
}

function admin(projectKey: string): ProjectMember {
  return {
    userId: `admin-${projectKey}`,
    email: `${projectKey}@example.com`,
    role: 'admin',
    createdAt: '2026-01-01T00:00:00Z',
  }
}

function repoConfig(projectKey: string, agentInstructions: string): RepoConfig {
  return {
    projectKey,
    repoUrl: null,
  githubOwner: null,
  githubRepo: null,
  githubConnectionStatus: 'disconnected',
    localPath: null,
    defaultBranch: 'main',
    installCommand: null,
    devCommand: null,
    testCommand: null,
    buildCommand: null,
    agentInstructions,
  }
}

beforeEach(() => {
  mockFlags.mocksEnabled = false
  vi.mocked(changeProjectMemberRole).mockReset()
  vi.mocked(listProjectMembers).mockReset()
  vi.mocked(listProjectInvites).mockReset().mockResolvedValue([])
  vi.mocked(getProjectRepoConfig).mockReset()
  vi.mocked(inviteProjectMember).mockReset().mockResolvedValue({} as never)
  vi.mocked(updateProjectRepoConfig).mockReset()
  vi.mocked(renameProject).mockReset()
  vi.mocked(updateProjectAllowedOrigins).mockReset()
})

describe('useProjectSettings repo config', () => {
  it('invites a guest and refreshes project access', async () => {
    vi.mocked(listProjectMembers).mockResolvedValue([admin('a')])
    vi.mocked(getProjectRepoConfig).mockResolvedValue(repoConfig('a', ''))
    const { result } = renderHook(() => useProjectSettings('/api', 'token', 'a', 'admin-a'))
    await waitFor(() => expect(result.current.loading).toBe(false))

    await act(() => result.current.invite('guest@example.com', 'guest'))
    expect(inviteProjectMember).toHaveBeenCalledWith('/api', 'token', 'a', 'guest@example.com', 'guest')
    expect(listProjectMembers).toHaveBeenCalledTimes(2)
  })

  it('reloads the team after removals, and shows it even when invites cannot be read', async () => {
    vi.mocked(listProjectMembers).mockResolvedValue([admin('a')])
    vi.mocked(listProjectInvites).mockRejectedValue(new Error('forbidden'))
    const { result } = renderHook(() => useProjectSettings('/api', 'token', 'a', 'admin-a'))
    await waitFor(() => expect(result.current).toMatchObject({ members: [admin('a')], invites: [], error: null }))

    await act(() => result.current.removeMember('target'))
    expect(removeProjectMember).toHaveBeenCalledWith('/api', 'token', 'a', 'target')
    await act(() => result.current.cancelInvite('guest@example.com'))
    expect(cancelProjectInvite).toHaveBeenCalledWith('/api', 'token', 'a', 'guest@example.com')
    expect(listProjectMembers).toHaveBeenCalledTimes(3)
  })

  it('represents the current user as owner in mock mode', async () => {
    mockFlags.mocksEnabled = true
    const { result } = renderHook(() => useProjectSettings('/api', 'token', 'mock', 'mock-user'))

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.isOwner).toBe(true)
    expect(result.current.members).toEqual([
      expect.objectContaining({ userId: 'mock-user', role: 'owner' }),
    ])
  })

  it('recognizes owners and refreshes after a role change', async () => {
    const owner: ProjectMember = { ...admin('a'), role: 'owner' }
    vi.mocked(listProjectMembers).mockResolvedValue([owner])
    vi.mocked(getProjectRepoConfig).mockResolvedValue(repoConfig('a', ''))
    vi.mocked(changeProjectMemberRole).mockResolvedValue({
      projectKey: 'a', userId: 'target', previousRole: 'member', role: 'admin', changed: true,
    })
    const { result } = renderHook(() => useProjectSettings('/api', 'token', 'a', owner.userId))

    await waitFor(() => expect(result.current.isOwner).toBe(true))
    await act(() => result.current.changeRole('target', 'admin'))

    expect(result.current.isAdmin).toBe(true)
    expect(changeProjectMemberRole).toHaveBeenCalledWith('/api', 'token', 'a', 'target', 'admin')
    expect(listProjectMembers).toHaveBeenCalledTimes(2)
  })

  it('ignores a stale response after switching projects', async () => {
    const projectA = deferred<ProjectMember[]>()
    vi.mocked(listProjectMembers).mockImplementation((_api, _token, projectKey) => (
      projectKey === 'a' ? projectA.promise : Promise.resolve([admin('b')])
    ))
    vi.mocked(getProjectRepoConfig).mockImplementation((_api, _token, projectKey) => (
      Promise.resolve(repoConfig(projectKey, `instructions-${projectKey}`))
    ))

    const { result, rerender } = renderHook(
      ({ projectKey, userId }) => useProjectSettings('/api', 'token', projectKey, userId),
      { initialProps: { projectKey: 'a', userId: 'admin-a' } },
    )
    await waitFor(() => expect(listProjectMembers).toHaveBeenCalledWith('/api', 'token', 'a'))

    rerender({ projectKey: 'b', userId: 'admin-b' })
    await waitFor(() => expect(result.current.repoConfig?.agentInstructions).toBe('instructions-b'))

    await act(async () => { projectA.resolve([admin('a')]); await projectA.promise })
    expect(result.current.repoConfig?.projectKey).toBe('b')
    expect(result.current.members).toEqual([admin('b')])
  })

  it('does not let an old project mutation invalidate the current refresh', async () => {
    const mutationA = deferred<Awaited<ReturnType<typeof changeProjectMemberRole>>>()
    vi.mocked(listProjectMembers).mockImplementation((_api, _token, projectKey) => (
      Promise.resolve([admin(projectKey)])
    ))
    vi.mocked(getProjectRepoConfig).mockImplementation((_api, _token, projectKey) => (
      Promise.resolve(repoConfig(projectKey, `instructions-${projectKey}`))
    ))
    vi.mocked(changeProjectMemberRole).mockImplementation((_api, _token, projectKey) => (
      projectKey === 'a'
        ? mutationA.promise
        : Promise.resolve({ projectKey, userId: 'target', previousRole: 'member', role: 'admin', changed: true })
    ))

    const { result, rerender } = renderHook(
      ({ projectKey, userId }) => useProjectSettings('/api', 'token', projectKey, userId),
      { initialProps: { projectKey: 'a', userId: 'admin-a' } },
    )
    await waitFor(() => expect(result.current.loading).toBe(false))

    const pendingMutation = result.current.changeRole('target', 'admin')
    rerender({ projectKey: 'b', userId: 'admin-b' })
    await waitFor(() => expect(result.current.repoConfig?.projectKey).toBe('b'))

    await act(async () => {
      mutationA.resolve({ projectKey: 'a', userId: 'target', previousRole: 'member', role: 'admin', changed: true })
      await pendingMutation
    })

    expect(result.current.loading).toBe(false)
    expect(result.current.members).toEqual([admin('b')])
    expect(listProjectMembers).toHaveBeenCalledTimes(2)
  })

  it('exposes an admin repo-config load failure instead of treating it as empty', async () => {
    vi.mocked(listProjectMembers).mockResolvedValue([admin('a')])
    vi.mocked(getProjectRepoConfig).mockRejectedValue(new Error('repo config unavailable'))

    const { result } = renderHook(() => useProjectSettings('/api', 'token', 'a', 'admin-a'))

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.isAdmin).toBe(true)
    expect(result.current.repoConfig).toBeNull()
    expect(result.current.repoConfigError).toBe('repo config unavailable')
  })

  it('does not apply a completed save to a different project', async () => {
    const saveA = deferred<RepoConfig | null>()
    vi.mocked(listProjectMembers).mockImplementation((_api, _token, projectKey) => (
      Promise.resolve([admin(projectKey)])
    ))
    vi.mocked(getProjectRepoConfig).mockImplementation((_api, _token, projectKey) => (
      Promise.resolve(repoConfig(projectKey, `instructions-${projectKey}`))
    ))
    vi.mocked(updateProjectRepoConfig).mockImplementation((_api, _token, projectKey) => (
      projectKey === 'a' ? saveA.promise : Promise.resolve(repoConfig('b', 'saved-b'))
    ))

    const { result, rerender } = renderHook(
      ({ projectKey, userId }) => useProjectSettings('/api', 'token', projectKey, userId),
      { initialProps: { projectKey: 'a', userId: 'admin-a' } },
    )
    await waitFor(() => expect(result.current.repoConfig?.projectKey).toBe('a'))

    const pendingSave = result.current.saveAgentInstructions('saved-a')
    rerender({ projectKey: 'b', userId: 'admin-b' })
    await waitFor(() => expect(result.current.repoConfig?.projectKey).toBe('b'))

    await act(async () => { saveA.resolve(repoConfig('a', 'saved-a')); await pendingSave })
    expect(result.current.repoConfig?.projectKey).toBe('b')
    expect(result.current.repoConfig?.agentInstructions).toBe('instructions-b')
  })
})

const initialScope = { apiBase: '/api', token: 'account-a', userId: 'admin-a' }
const adminInvite: ProjectInvite = {
  projectKey: 'a', email: 'pending@example.com', role: 'guest', invitedBy: 'admin-a', createdAt: '2026-01-01',
}

function renderSettings(onProjectUpdated?: () => void) {
  return renderHook(
    ({ apiBase, token, userId }) => useProjectSettings(apiBase, token, 'a', userId, onProjectUpdated),
    { initialProps: initialScope },
  )
}

it.each([
  { apiBase: '/alternate' },
  { userId: 'member-a' },
])('hides current settings while a new scope loads after %j changes', async (change) => {
  const next = deferred<ProjectMember[]>()
  vi.mocked(listProjectMembers).mockResolvedValueOnce([admin('a')]).mockReturnValueOnce(next.promise)
  vi.mocked(listProjectInvites).mockResolvedValueOnce([adminInvite])
  vi.mocked(getProjectRepoConfig).mockResolvedValueOnce(repoConfig('a', 'previous instructions'))
  const { result, rerender } = renderSettings()
  await waitFor(() => expect(result.current.repoConfig?.agentInstructions).toBe('previous instructions'))
  expect(result.current.invites).toEqual([adminInvite])

  const scope = { ...initialScope, ...change }
  rerender(scope)
  expect(result.current).toMatchObject({
    members: [], invites: [], repoConfig: null, repoConfigError: null, error: null, loading: true, isAdmin: false,
  })

  const member = { ...admin('a'), userId: scope.userId, role: 'guest' } as const
  await act(async () => { next.resolve([member]); await next.promise })
  expect(result.current).toMatchObject({ members: [member], invites: [], repoConfig: null, loading: false, isAdmin: false })
  expect(getProjectRepoConfig).toHaveBeenCalledTimes(1)
})

it('prevents a prior account mutation from starting a refresh after an account switch on the same project', async () => {
  const mutation = deferred<Awaited<ReturnType<typeof changeProjectMemberRole>>>()
  const next = deferred<ProjectMember[]>()
  vi.mocked(listProjectMembers).mockResolvedValueOnce([admin('a')]).mockReturnValueOnce(next.promise)
  vi.mocked(listProjectInvites).mockResolvedValueOnce([adminInvite])
  vi.mocked(getProjectRepoConfig).mockResolvedValueOnce(repoConfig('a', 'admin-only'))
  vi.mocked(changeProjectMemberRole).mockReturnValueOnce(mutation.promise)
  const { result, rerender } = renderSettings()
  await waitFor(() => expect(result.current.isAdmin).toBe(true))
  const saving = result.current.changeRole('target', 'admin')

  rerender({ ...initialScope, userId: 'member-a', token: 'account-b' })
  await act(async () => {
    mutation.resolve({ projectKey: 'a', userId: 'target', previousRole: 'member', role: 'admin', changed: true })
    await saving
  })
  expect(result.current.loading).toBe(true)
  expect(listProjectMembers).toHaveBeenCalledTimes(2)

  const member = { ...admin('a'), userId: 'member-a', role: 'member' } as const
  await act(async () => { next.resolve([member]); await next.promise })
  expect(result.current).toMatchObject({ members: [member], invites: [], repoConfig: null, loading: false })
})

it.each(['fulfilled', 'rejected'] as const)('drops a %s repository response from the previous account on the same project', async (completion) => {
  const pending = deferred<RepoConfig>()
  vi.mocked(listProjectMembers).mockResolvedValueOnce([admin('a')]).mockResolvedValueOnce([])
  vi.mocked(listProjectInvites).mockResolvedValueOnce([adminInvite])
  vi.mocked(getProjectRepoConfig).mockReturnValueOnce(pending.promise)
  const { result, rerender } = renderSettings()
  await waitFor(() => expect(getProjectRepoConfig).toHaveBeenCalledTimes(1))

  rerender({ ...initialScope, token: 'account-b', userId: 'member-a' })
  await waitFor(() => expect(result.current.loading).toBe(false))
  await act(async () => {
    if (completion === 'fulfilled') pending.resolve(repoConfig('a', 'admin-only'))
    else pending.reject(new Error('admin-only failure'))
    await pending.promise.catch(() => {})
  })
  expect(result.current).toMatchObject({
    members: [], invites: [], repoConfig: null, repoConfigError: null, loading: false, error: null,
  })
})

it('drops a save result after switching accounts on the same project', async () => {
  const pending = deferred<RepoConfig>()
  vi.mocked(listProjectMembers).mockResolvedValueOnce([admin('a')]).mockResolvedValueOnce([])
  vi.mocked(getProjectRepoConfig).mockResolvedValueOnce(repoConfig('a', 'admin-only'))
  vi.mocked(updateProjectRepoConfig).mockReturnValueOnce(pending.promise)
  const { result, rerender } = renderSettings()
  await waitFor(() => expect(result.current.isAdmin).toBe(true))
  const saving = result.current.saveAgentInstructions('new instructions')

  rerender({ ...initialScope, token: 'account-b', userId: 'member-a' })
  await waitFor(() => expect(result.current.loading).toBe(false))
  await act(async () => {
    pending.resolve(repoConfig('a', 'new instructions'))
    await expect(saving).resolves.toBeUndefined()
  })
  expect(result.current.repoConfig).toBeNull()
})

it.each(['fulfilled', 'rejected'])('keeps a newer refresh when an older one is %s after it', async (outcome) => {
  const old = deferred<ProjectMember[]>()
  vi.mocked(listProjectMembers).mockReturnValueOnce(old.promise).mockResolvedValueOnce([])
  const { result } = renderSettings()
  await act(() => result.current.refresh())
  await act(async () => {
    if (outcome === 'fulfilled') old.resolve([admin('a')])
    else old.reject(new Error('offline'))
    await old.promise.catch(() => {})
  })
  expect(result.current).toMatchObject({ members: [], isAdmin: false, loading: false, error: null })
})

it('does not request settings without a project', () => {
  const { result } = renderHook(() => useProjectSettings('/api', 'account-a', '', 'admin-a'))
  expect(result.current.loading).toBe(true)
  expect(listProjectMembers).not.toHaveBeenCalled()
})

it('only exposes a settings load error for the scope that received it', async () => {
  const next = deferred<ProjectMember[]>()
  vi.mocked(listProjectMembers).mockRejectedValueOnce(new Error('Project settings unavailable')).mockReturnValueOnce(next.promise)
  const { result, rerender } = renderSettings()
  await waitFor(() => expect(result.current.error).toBe('Project settings unavailable'))
  rerender({ ...initialScope, token: 'account-b', userId: 'member-a' })
  expect(result.current.error).toBeNull()
  await act(async () => { next.resolve([]); await next.promise })
  expect(result.current).toMatchObject({ error: null, loading: false })
})

describe('when the same person gets a new token', () => {
  const refreshed = { ...initialScope, token: 'account-a-refreshed' }

  async function openSettings(onProjectUpdated?: () => void) {
    vi.mocked(listProjectMembers).mockResolvedValue([admin('a')])
    vi.mocked(getProjectRepoConfig).mockResolvedValue(repoConfig('a', 'before'))
    const hook = renderSettings(onProjectUpdated)
    await waitFor(() => expect(hook.result.current.isAdmin).toBe(true))
    return hook
  }

  it('keeps showing the loaded settings and reloads them with the new token', async () => {
    vi.mocked(listProjectInvites).mockResolvedValueOnce([adminInvite])
    const { result, rerender } = await openSettings()
    const next = deferred<ProjectMember[]>()
    vi.mocked(listProjectMembers).mockReturnValueOnce(next.promise)
    vi.mocked(getProjectRepoConfig).mockResolvedValueOnce(repoConfig('a', 'after'))

    rerender(refreshed)
    expect(result.current).toMatchObject({ loading: false, isAdmin: true, invites: [adminInvite], repoConfig: { agentInstructions: 'before' } })
    await act(async () => { next.resolve([admin('a')]); await next.promise })
    expect(result.current).toMatchObject({ isAdmin: true, invites: [], repoConfig: { agentInstructions: 'after' } })
    expect(listProjectMembers).toHaveBeenLastCalledWith('/api', 'account-a-refreshed', 'a')
    expect(getProjectRepoConfig).toHaveBeenLastCalledWith('/api', 'account-a-refreshed', 'a')
  })

  it.each([
    ['keeps them on screen when the reload fails', new Error('offline'), true],
    ['keeps them on screen when the server fails', Object.assign(new Error('offline'), { status: 500 }), true],
    ['hides them when access is gone', Object.assign(new Error('offline'), { status: 403 }), false],
    ['reports a failure that is not an Error', 'offline', true],
  ])('%s', async (_name, failure, kept) => {
    const { result, rerender } = await openSettings()
    vi.mocked(listProjectMembers).mockRejectedValueOnce(failure)
    rerender(refreshed)
    await waitFor(() => expect(result.current.error).toBe(failure instanceof Error ? 'offline' : 'Failed to load project settings'))
    expect(result.current).toMatchObject({ isAdmin: kept, repoConfig: kept ? { agentInstructions: 'before' } : null })
  })

  it.each(['a token refresh', 'another reload'])('shows saved instructions that finish after %s', async (event) => {
    const { result, rerender } = await openSettings()
    const pending = deferred<RepoConfig>()
    vi.mocked(updateProjectRepoConfig).mockReturnValueOnce(pending.promise)
    const saving = result.current.saveAgentInstructions('saved')
    if (event === 'a token refresh') rerender(refreshed)
    else await act(() => result.current.invite('new@example.com'))
    vi.mocked(getProjectRepoConfig).mockResolvedValue(repoConfig('a', 'saved'))
    await act(async () => { pending.resolve(repoConfig('a', 'saved')); await saving })
    await expect(saving).resolves.toMatchObject({ agentInstructions: 'saved' })
    expect(result.current.repoConfig?.agentInstructions).toBe('saved')
  })

  it.each(['fulfilled', 'rejected'])('prefers a save over an older read that is %s later', async (outcome) => {
    const { result, rerender } = await openSettings()
    const read = deferred<RepoConfig>()
    vi.mocked(getProjectRepoConfig).mockReturnValueOnce(read.promise)
    vi.mocked(updateProjectRepoConfig).mockResolvedValueOnce(repoConfig('a', 'saved'))
    rerender(refreshed)
    await waitFor(() => expect(getProjectRepoConfig).toHaveBeenCalledTimes(2))
    vi.mocked(getProjectRepoConfig).mockResolvedValueOnce(repoConfig('a', 'saved'))
    await act(async () => { await result.current.saveAgentInstructions('saved') })
    await act(async () => {
      if (outcome === 'fulfilled') read.resolve(repoConfig('a', 'before'))
      else read.reject('offline')
      await read.promise.catch(() => {})
    })
    expect(result.current).toMatchObject({ repoConfig: { agentInstructions: 'saved' }, repoConfigError: null, error: null })
  })

  it.each([
    ['keeps the config and invites', 'offline', { repoConfig: { agentInstructions: 'before' }, repoConfigError: null, invites: [adminInvite], error: expect.stringContaining('out of date') }],
    ['clears the config and invites', Object.assign(new Error('gone'), { status: 403 }), { repoConfig: null, repoConfigError: 'gone', invites: [], error: null }],
  ])('%s when only those reads fail with %s', async (_name, failure, expected) => {
    vi.mocked(listProjectInvites).mockResolvedValueOnce([adminInvite])
    const { result, rerender } = await openSettings()
    vi.mocked(listProjectInvites).mockRejectedValueOnce(failure)
    vi.mocked(getProjectRepoConfig).mockRejectedValueOnce(failure)
    rerender(refreshed)
    await waitFor(() => expect(getProjectRepoConfig).toHaveBeenCalledTimes(2))
    await act(async () => {})
    expect(result.current).toMatchObject(expected)
  })

  it('stays locked while the config has never loaded, and keeps no invites after a demotion', async () => {
    vi.mocked(listProjectInvites).mockResolvedValueOnce([adminInvite]).mockRejectedValue('offline')
    vi.mocked(listProjectMembers).mockResolvedValue([admin('a')])
    vi.mocked(getProjectRepoConfig).mockRejectedValue('offline')
    const { result } = renderSettings()
    await waitFor(() => expect(result.current.repoConfigError).toBe('Failed to load repository configuration'))
    await act(() => result.current.refresh())
    expect(result.current).toMatchObject({ repoConfigError: 'Failed to load repository configuration', invites: [adminInvite] })
    vi.mocked(listProjectMembers).mockResolvedValue([{ ...admin('a'), role: 'member' }])
    await act(() => result.current.refresh())
    expect(result.current).toMatchObject({ isAdmin: false, invites: [], repoConfig: null })
  })

  it.each([
    ['nothing had loaded', () => vi.mocked(listProjectMembers).mockRejectedValueOnce(new Error('offline')).mockResolvedValue([admin('a')])],
    ['the person was not an admin', () => vi.mocked(listProjectMembers).mockResolvedValueOnce([{ ...admin('a'), role: 'member' }]).mockResolvedValue([admin('a')])],
  ])('keeps the editor locked when the config read fails after %s', async (_name, prepare) => {
    prepare()
    vi.mocked(getProjectRepoConfig).mockRejectedValue(new Error('offline'))
    const { result } = renderSettings()
    await waitFor(() => expect(result.current.loading).toBe(false))
    await act(() => result.current.refresh())
    expect(result.current).toMatchObject({ isAdmin: true, repoConfig: null, repoConfigError: 'offline' })
  })

  it('uses the first answer when a newer read fails before anything has loaded', async () => {
    const first = deferred<ProjectMember[]>()
    vi.mocked(listProjectMembers).mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('offline'))
    const { result, rerender } = renderSettings()
    rerender(refreshed)
    await waitFor(() => expect(result.current.error).toBe('offline'))
    await act(async () => { first.resolve([admin('a')]); await first.promise })
    expect(result.current).toMatchObject({ isAdmin: true, error: null })
  })

  it('tells an emptied config apart from a save that no longer belongs here', async () => {
    const { result } = await openSettings()
    vi.mocked(updateProjectRepoConfig).mockResolvedValueOnce(null)
    vi.mocked(getProjectRepoConfig).mockResolvedValueOnce(null)
    await act(async () => { await expect(result.current.saveAgentInstructions('')).resolves.toBeNull() })
    expect(result.current.repoConfig).toBeNull()
  })

  it.each([
    ['invite', inviteProjectMember, (state: ReturnType<typeof useProjectSettings>) => state.invite('new@example.com')],
    ['role change', changeProjectMemberRole, (state: ReturnType<typeof useProjectSettings>) => state.changeRole('target', 'admin')],
  ])('reloads the team after an %s that finishes later', async (_name, api, run) => {
    const { result, rerender } = await openSettings()
    const pending = deferred<never>()
    vi.mocked(api).mockReturnValueOnce(pending.promise)
    const saving = run(result.current)
    rerender(refreshed)
    await waitFor(() => expect(listProjectMembers).toHaveBeenCalledTimes(2))
    const target: ProjectMember = { ...admin('a'), userId: 'target' }
    vi.mocked(listProjectMembers).mockResolvedValue([admin('a'), target])
    vi.mocked(listProjectInvites).mockResolvedValue([adminInvite])
    await act(async () => { pending.resolve({} as never); await saving })
    expect(result.current).toMatchObject({ members: [admin('a'), target], invites: [adminInvite] })
    expect(listProjectMembers).toHaveBeenLastCalledWith('/api', 'account-a-refreshed', 'a')
  })

  it('brings saves from a closed panel to the panel open now', async () => {
    const first = await openSettings()
    const instructions = deferred<RepoConfig>()
    const invited = deferred<never>()
    vi.mocked(updateProjectRepoConfig).mockReturnValueOnce(instructions.promise)
    vi.mocked(inviteProjectMember).mockReturnValueOnce(invited.promise)
    const saving = Promise.all([first.result.current.saveAgentInstructions('saved'), first.result.current.invite('new@example.com')])
    first.unmount()
    const { result } = await openSettings()
    vi.mocked(getProjectRepoConfig).mockResolvedValue(repoConfig('a', 'saved'))
    await act(async () => { instructions.resolve(repoConfig('a', 'saved')); await instructions.promise })
    expect(result.current.repoConfig?.agentInstructions).toBe('saved')

    vi.mocked(listProjectInvites).mockResolvedValue([adminInvite])
    await act(async () => { invited.resolve({} as never); await saving })
    expect(result.current.invites).toEqual([adminInvite])
  })

  it('takes a save that lands while the reopened panel is still loading', async () => {
    const first = await openSettings()
    const save = deferred<RepoConfig>()
    vi.mocked(updateProjectRepoConfig).mockReturnValueOnce(save.promise)
    const saving = first.result.current.saveAgentInstructions('saved')
    first.unmount()
    const read = deferred<RepoConfig>()
    vi.mocked(getProjectRepoConfig).mockReturnValueOnce(read.promise)
    const { result } = renderSettings()
    await waitFor(() => expect(getProjectRepoConfig).toHaveBeenCalledTimes(2))
    vi.mocked(getProjectRepoConfig).mockResolvedValue(repoConfig('a', 'saved'))
    await act(async () => { save.resolve(repoConfig('a', 'saved')); await saving })
    await act(async () => { read.resolve(repoConfig('a', 'before')); await read.promise })
    expect(result.current.repoConfig?.agentInstructions).toBe('saved')
  })
})

describe.each([
  { method: 'rename', api: renameProject, run: (state: ReturnType<typeof useProjectSettings>) => state.rename('Updated'), update: { publicKey: 'a', name: 'Updated' } },
  { method: 'updateAllowedOrigins', api: updateProjectAllowedOrigins, run: (state: ReturnType<typeof useProjectSettings>) => state.updateAllowedOrigins(['one.example']), update: { publicKey: 'a', allowedOrigins: ['one.example'] } },
])('project list after $method', ({ api, run, update }) => {
  const project: Project = { publicKey: 'a', slug: 'a', name: 'Updated', allowedOrigins: ['one.example'], createdAt: '', updatedAt: '' }
  beforeEach(() => { vi.mocked(listProjectMembers).mockResolvedValue([]) })

  it.each(['stays open', 'gets a new token', 'closes'])('hears about the save when Settings %s', async (event) => {
    const updated = vi.fn()
    const pending = deferred<Project>()
    vi.mocked(api).mockReturnValueOnce(pending.promise)
    const hook = renderSettings(updated)
    const saving = run(hook.result.current)
    if (event === 'gets a new token') hook.rerender({ ...initialScope, token: 'account-a-refreshed' })
    if (event === 'closes') hook.unmount()
    await act(async () => { pending.resolve(project); await saving })
    expect(updated).toHaveBeenCalledExactlyOnceWith(update)
  })

  it('does not hear about a save by the previous person', async () => {
    const updated = vi.fn()
    const pending = deferred<Project>()
    vi.mocked(api).mockReturnValueOnce(pending.promise)
    const hook = renderSettings(updated)
    const saving = run(hook.result.current)
    hook.rerender({ ...initialScope, token: 'account-b', userId: 'member-a' })
    await act(async () => { pending.resolve(project); await saving })
    expect(updated).not.toHaveBeenCalled()
  })

  it('is optional', async () => {
    vi.mocked(api).mockResolvedValueOnce(project)
    const hook = renderSettings()
    await act(async () => { await expect(run(hook.result.current)).resolves.toBe(project) })
  })
})

it('reports a domain save as open, also to a panel opened later by the same person only', async () => {
  vi.mocked(listProjectMembers).mockResolvedValue([])
  const pending = deferred<Project>()
  vi.mocked(updateProjectAllowedOrigins).mockReturnValueOnce(pending.promise)
  const first = renderSettings()
  let saving!: Promise<unknown>
  act(() => { saving = first.result.current.updateAllowedOrigins(['one.example']) })
  expect(first.result.current.savingDomains).toBe(true)
  first.unmount()
  const reopened = renderSettings()
  const other = renderHook(() => useProjectSettings('/api', 'account-b', 'a', 'member-a'))
  expect(reopened.result.current.savingDomains).toBe(true)
  expect(other.result.current.savingDomains).toBe(false)
  await act(async () => { pending.reject(new Error('offline')); await expect(saving).rejects.toThrow('offline') })
  expect(reopened.result.current.savingDomains).toBe(false)
})
