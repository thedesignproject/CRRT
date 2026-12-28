import { useCallback, useEffect, useState } from 'react'
import {
  checkProjectKeyAvailability as apiCheckAvailability,
  claimProject as apiClaimProject,
  listProjects,
  type Project,
  type ProjectKeyAvailability,
} from '../api'
import { getMockProjects, mocksEnabled } from '../lib/mocks'
import { slugify } from '../lib/utils'
import type { ProjectUpdate } from './useProjectSettings'
import { createReadOrder } from './readOrder'
import { useLatestToken } from './useLatestToken'

export interface UseProjectsResult {
  projects: Project[]
  loading: boolean
  error: string | null
  /** Reloads the list, showing `updated` (a change the server just saved) right away. */
  refresh: (updated?: ProjectUpdate) => Promise<void>
  claimProject: (projectKey: string, name: string) => Promise<Project>
  checkAvailability: (key: string) => Promise<ProjectKeyAvailability>
}

export function useProjects(apiBase: string, accessToken: string): UseProjectsResult {
  const [projects, setProjects] = useState<Project[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const token = useLatestToken(accessToken)
  const [reads] = useState(createReadOrder)

  const refresh = useCallback(async (updated?: ProjectUpdate) => {
    if (!token.current) return
    if (updated) {
      // An older read may predate this save, so it no longer counts.
      reads.supersede()
      setProjects((prev) => prev.map((project) => project.publicKey === updated.publicKey ? { ...project, ...updated } : project))
    }
    const read = reads.start()
    setLoading(true)
    setError(null)
    if (mocksEnabled) {
      setProjects(getMockProjects())
      setLoading(false)
      return
    }
    try {
      const data = await listProjects(apiBase, token.current)
      if (!reads.accept(read)) return
      setProjects(data)
      setError(null)
      setLoading(false)
    } catch (err) {
      if (!reads.failed(read, err)) return
      setError(err instanceof Error ? err.message : 'Failed to load projects')
      setLoading(false)
    }
  }, [apiBase, token, reads])

  useEffect(() => {
    refresh()
  }, [refresh, accessToken])

  const checkAvailability = useCallback(async (key: string): Promise<ProjectKeyAvailability> => {
    if (mocksEnabled) {
      return { key, available: true, suggestion: key }
    }
    return apiCheckAvailability(apiBase, accessToken, key)
  }, [apiBase, accessToken])

  const claimProject = useCallback(async (projectKey: string, name: string) => {
    if (mocksEnabled) {
      const project: Project = {
        publicKey: projectKey,
        slug: slugify(name) || projectKey,
        name,
        allowedOrigins: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      setProjects((prev) => [...prev, project])
      return project
    }
    // The claim returns the owner's role and capabilities, so owner-only controls show right away.
    const project = await apiClaimProject(apiBase, accessToken, projectKey, name)
    setProjects((prev) => [...prev, project])
    return project
  }, [apiBase, accessToken])

  return { projects, loading, error, refresh, claimProject, checkAvailability }
}
