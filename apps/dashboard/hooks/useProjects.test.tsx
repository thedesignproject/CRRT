import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({ claimProject: vi.fn(), listProjects: vi.fn(), checkProjectKeyAvailability: vi.fn() }))
vi.mock('../lib/mocks', () => ({ mocksEnabled: false, getMockProjects: () => [] }))

import { claimProject, listProjects, type Project } from '../api'
import { useProjects } from './useProjects'

const claimed = { publicKey: 'new', slug: 'new', name: 'New', allowedOrigins: [], createdAt: '', updatedAt: '' } as Project

beforeEach(() => {
  vi.mocked(listProjects).mockReset().mockResolvedValue([])
  vi.mocked(claimProject).mockReset().mockResolvedValue(claimed)
})

async function claim() {
  const hook = renderHook(() => useProjects('/api', 'token'))
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  let project: Project | undefined
  await act(async () => { project = await hook.result.current.claimProject('new', 'New') })
  return { hook, project: project! }
}

it('shows a claimed project with the owner role and capabilities the claim returned', async () => {
  const owned = { ...claimed, role: 'owner', capabilities: ['project:manage'] } as Project
  vi.mocked(claimProject).mockResolvedValue(owned)
  const { hook, project } = await claim()
  expect(claimProject).toHaveBeenCalledWith('/api', 'token', 'new', 'New')
  expect(project.role).toBe('owner')
  expect(hook.result.current.projects).toEqual([owned])
  expect(listProjects).toHaveBeenCalledOnce()
})

it('shows a saved change at once and lets only the newest read replace the list', async () => {
  const before = { ...claimed, publicKey: 'a', name: 'Before', role: 'owner' } as Project
  const other = { ...claimed, publicKey: 'b' } as Project
  vi.mocked(listProjects).mockResolvedValueOnce([before, other])
  const { result, rerender } = renderHook(({ token }) => useProjects('/api', token), { initialProps: { token: 'token' } })
  await waitFor(() => expect(result.current.projects).toEqual([before, other]))

  let finishOld!: (projects: Project[]) => void
  let failOlder!: (cause: unknown) => void
  vi.mocked(listProjects)
    .mockReturnValueOnce(new Promise((_, reject) => { failOlder = reject }))
    .mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve }))
    .mockRejectedValueOnce(new Error('offline'))
  act(() => { void result.current.refresh() })
  rerender({ token: 'refreshed' })
  await act(() => result.current.refresh({ publicKey: 'a', name: 'After' }))
  const saved = [{ ...before, name: 'After' }, other]
  expect(result.current).toMatchObject({ projects: saved, loading: false, error: 'offline' })
  expect(listProjects).toHaveBeenLastCalledWith('/api', 'refreshed')

  await act(async () => { finishOld([before, other]); failOlder(new Error('older failure')) })
  expect(result.current).toMatchObject({ projects: saved, loading: false, error: 'offline' })
})

it('reports a failure that is not an Error', async () => {
  vi.mocked(listProjects).mockRejectedValueOnce('offline')
  const { result } = renderHook(() => useProjects('/api', 'token'))
  await waitFor(() => expect(result.current.error).toBe('Failed to load projects'))
})

it('requests nothing once the dashboard is gone', async () => {
  const { hook } = await claim()
  const { refresh } = hook.result.current
  hook.unmount()
  await refresh({ publicKey: 'new', name: 'Late' })
  expect(listProjects).toHaveBeenCalledOnce()
})
