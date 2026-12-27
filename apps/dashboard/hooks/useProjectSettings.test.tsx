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
  changeProjectMemberRole,
  getProjectRepoConfig,
  inviteProjectMember,
  listProjectInvites,
  listProjectMembers,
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
  { token: 'account-b' },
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
    await expect(saving).resolves.toBeNull()
  })
  expect(result.current.repoConfig).toBeNull()
})

it('updates instructions in the current scope and ignores an older save when a new refresh wins', async () => {
  vi.mocked(listProjectMembers).mockResolvedValue([admin('a')])
  vi.mocked(getProjectRepoConfig).mockResolvedValueOnce(repoConfig('a', 'initial'))
    .mockResolvedValueOnce(repoConfig('a', 'refreshed'))
  vi.mocked(updateProjectRepoConfig).mockResolvedValueOnce(repoConfig('a', 'saved'))
  const { result } = renderSettings()
  await waitFor(() => expect(result.current.loading).toBe(false))

  await act(() => result.current.saveAgentInstructions('saved'))
  expect(result.current.repoConfig?.agentInstructions).toBe('saved')

  const pending = deferred<RepoConfig>()
  vi.mocked(updateProjectRepoConfig).mockReturnValueOnce(pending.promise)
  const saving = result.current.saveAgentInstructions('obsolete')
  await act(() => result.current.refresh())
  await act(async () => {
    pending.resolve(repoConfig('a', 'obsolete'))
    await expect(saving).resolves.toBeNull()
  })
  expect(result.current.repoConfig?.agentInstructions).toBe('refreshed')
})

it('keeps a newer refresh when two same-scope refreshes complete out of order', async () => {
  const old = deferred<ProjectMember[]>()
  vi.mocked(listProjectMembers).mockReturnValueOnce(old.promise).mockResolvedValueOnce([])
  const { result } = renderSettings()
  await act(() => result.current.refresh())
  await act(async () => { old.resolve([admin('a')]); await old.promise })
  expect(result.current).toMatchObject({ members: [], isAdmin: false, loading: false })
})

it('does not request settings without a project', () => {
  const { result } = renderHook(() => useProjectSettings('/api', 'account-a', '', 'admin-a'))
  expect(result.current.loading).toBe(true)
  expect(listProjectMembers).not.toHaveBeenCalled()
})

it.each([
  { method: 'rename', setup: renameProject, run: (state: ReturnType<typeof useProjectSettings>) => state.rename('Updated') },
  { method: 'updateAllowedOrigins', setup: updateProjectAllowedOrigins, run: (state: ReturnType<typeof useProjectSettings>) => state.updateAllowedOrigins([]) },
])('only notifies the current project list after $method', async ({ setup, run }) => {
  const project: Project = { publicKey: 'a', slug: 'a', name: 'Updated', allowedOrigins: [], createdAt: '', updatedAt: '' }
  vi.mocked(listProjectMembers).mockResolvedValue([])
  const updated = vi.fn()
  const pending = deferred<Project>()
  vi.mocked(setup).mockResolvedValueOnce(project).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(project)
  const { result, rerender } = renderSettings(updated)
  await act(() => run(result.current))
  expect(updated).toHaveBeenCalledOnce()
  const saving = run(result.current)
  rerender({ ...initialScope, token: 'account-b' })
  await act(async () => { pending.resolve(project); await saving })
  expect(updated).toHaveBeenCalledOnce()

  const withoutCallback = renderSettings()
  await act(() => run(withoutCallback.result.current))
})

it('only exposes a settings load error for the scope that received it', async () => {
  const next = deferred<ProjectMember[]>()
  vi.mocked(listProjectMembers).mockRejectedValueOnce(new Error('Project settings unavailable')).mockReturnValueOnce(next.promise)
  const { result, rerender } = renderSettings()
  await waitFor(() => expect(result.current.error).toBe('Project settings unavailable'))
  rerender({ ...initialScope, token: 'account-b' })
  expect(result.current.error).toBeNull()
  await act(async () => { next.resolve([]); await next.promise })
  expect(result.current).toMatchObject({ error: null, loading: false })
})
