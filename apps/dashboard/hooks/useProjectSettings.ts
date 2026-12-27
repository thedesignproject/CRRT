import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  cancelProjectInvite as apiCancelInvite,
  changeProjectMemberRole as apiChangeRole,
  getProjectRepoConfig,
  inviteProjectMember as apiInvite,
  listProjectInvites,
  listProjectMembers,
  removeProjectMember as apiRemoveMember,
  renameProject as apiRename,
  updateProjectAllowedOrigins as apiUpdateAllowedOrigins,
  updateProjectRepoConfig,
  type Project,
  type ProjectInvite,
  type ProjectMember,
  type ProjectMemberRole,
  type RepoConfig,
} from '../api'
import { mocksEnabled } from '../lib/mocks'

export interface UseProjectSettingsResult {
  members: ProjectMember[]
  invites: ProjectInvite[]
  repoConfig: RepoConfig | null
  repoConfigError: string | null
  loading: boolean
  error: string | null
  isAdmin: boolean
  isOwner: boolean
  refresh: () => Promise<void>
  rename: (name: string) => Promise<Project>
  updateAllowedOrigins: (domains: string[]) => Promise<Project>
  saveAgentInstructions: (value: string) => Promise<RepoConfig | null>
  invite: (email: string, role?: 'admin' | 'member' | 'guest') => Promise<void>
  changeRole: (userId: string, role: ProjectMemberRole) => Promise<void>
  removeMember: (userId: string) => Promise<void>
  cancelInvite: (email: string) => Promise<void>
}

/**
 * Loads a project's members + pending invites and exposes admin-gated
 * mutations. Each mutation refetches on success so the panel reflects server
 * state. Project mutations (rename, allowlist) also bubble up via
 * `onProjectUpdated` so the project list (driven by useProjects) refreshes.
 */
export function useProjectSettings(
  apiBase: string,
  accessToken: string,
  projectKey: string,
  currentUserId: string,
  onProjectUpdated?: () => void,
): UseProjectSettingsResult {
  const scope = useMemo(
    () => ({ apiBase, accessToken, projectKey, currentUserId }),
    [apiBase, accessToken, projectKey, currentUserId],
  )
  const currentScope = useRef<typeof scope | null>(null)
  const refreshSequence = useRef(0)
  useLayoutEffect(() => {
    currentScope.current = scope
    return () => { currentScope.current = null }
  }, [scope])

  const [members, setMembers] = useState<ProjectMember[]>([])
  const [invites, setInvites] = useState<ProjectInvite[]>([])
  const [repoConfig, setRepoConfig] = useState<RepoConfig | null>(null)
  const [repoConfigError, setRepoConfigError] = useState<string | null>(null)
  const [loadedScope, setLoadedScope] = useState<typeof scope | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (!scope.projectKey || currentScope.current !== scope) return
    const { apiBase, accessToken, projectKey, currentUserId } = scope
    const sequence = ++refreshSequence.current
    const isCurrent = () => currentScope.current === scope && refreshSequence.current === sequence
    setLoading(true)
    setError(null)
    setRepoConfigError(null)
    if (mocksEnabled) {
      if (!isCurrent()) return
      setMembers([{ userId: currentUserId, email: 'you@example.com', role: 'owner', createdAt: new Date().toISOString() }])
      setInvites([])
      setRepoConfig(null)
      setLoadedScope(scope)
      setLoading(false)
      return
    }
    try {
      const [m, i] = await Promise.all([
        listProjectMembers(apiBase, accessToken, projectKey),
        listProjectInvites(apiBase, accessToken, projectKey).catch(() => [] as ProjectInvite[]),
      ])
      if (!isCurrent()) return

      let rc: RepoConfig | null = null
      let rcError: string | null = null
      const isProjectAdmin = m.some((member) => member.userId === currentUserId && (member.role === 'owner' || member.role === 'admin'))
      if (isProjectAdmin) {
        try {
          rc = await getProjectRepoConfig(apiBase, accessToken, projectKey)
        } catch (err) {
          rcError = err instanceof Error ? err.message : 'Failed to load repository configuration'
        }
      }
      if (!isCurrent()) return

      setMembers(m)
      setInvites(i)
      setRepoConfig(rc)
      setRepoConfigError(rcError)
      setLoadedScope(scope)
    } catch (err) {
      if (!isCurrent()) return
      setMembers([])
      setInvites([])
      setRepoConfig(null)
      setRepoConfigError(null)
      setLoadedScope(scope)
      setError(err instanceof Error ? err.message : 'Failed to load project settings')
    } finally {
      if (isCurrent()) setLoading(false)
    }
  }, [scope])

  useEffect(() => { refresh() }, [refresh])

  const rename = useCallback(async (name: string) => {
    const project = await apiRename(apiBase, accessToken, projectKey, name)
    if (currentScope.current === scope) onProjectUpdated?.()
    return project
  }, [apiBase, accessToken, projectKey, onProjectUpdated, scope])

  const updateAllowedOrigins = useCallback(async (domains: string[]) => {
    const project = await apiUpdateAllowedOrigins(apiBase, accessToken, projectKey, domains)
    if (currentScope.current === scope) onProjectUpdated?.()
    return project
  }, [apiBase, accessToken, projectKey, onProjectUpdated, scope])

  const saveAgentInstructions = useCallback(async (value: string) => {
    const sequence = refreshSequence.current
    // '' clears the field server-side; the response is the fresh config.
    const config = await updateProjectRepoConfig(apiBase, accessToken, projectKey, { agentInstructions: value })
    if (currentScope.current !== scope || refreshSequence.current !== sequence) return null
    setRepoConfig(config)
    setRepoConfigError(null)
    return config
  }, [apiBase, accessToken, projectKey, scope])

  const invite = useCallback(async (email: string, role: 'admin' | 'member' | 'guest' = 'member') => {
    await apiInvite(apiBase, accessToken, projectKey, email, role)
    await refresh()
  }, [apiBase, accessToken, projectKey, refresh])

  const removeMember = useCallback(async (userId: string) => {
    await apiRemoveMember(apiBase, accessToken, projectKey, userId)
    await refresh()
  }, [apiBase, accessToken, projectKey, refresh])

  const changeRole = useCallback(async (userId: string, role: ProjectMemberRole) => {
    await apiChangeRole(apiBase, accessToken, projectKey, userId, role)
    await refresh()
  }, [apiBase, accessToken, projectKey, refresh])

  const cancelInvite = useCallback(async (email: string) => {
    await apiCancelInvite(apiBase, accessToken, projectKey, email)
    await refresh()
  }, [apiBase, accessToken, projectKey, refresh])

  const hasCurrentScope = loadedScope === scope
  const currentMembers = hasCurrentScope ? members : []
  const currentInvites = hasCurrentScope ? invites : []
  const currentRepoConfig = hasCurrentScope ? repoConfig : null
  const currentRepoConfigError = hasCurrentScope ? repoConfigError : null
  const currentError = hasCurrentScope ? error : null
  const currentMember = currentMembers.find((m) => m.userId === currentUserId)
  const currentIsAdmin = currentMember?.role === 'owner' || currentMember?.role === 'admin'
  const currentIsOwner = currentMember?.role === 'owner'

  return {
    members: currentMembers,
    invites: currentInvites,
    repoConfig: currentRepoConfig,
    repoConfigError: currentRepoConfigError,
    loading: hasCurrentScope ? loading : true,
    error: currentError,
    isAdmin: currentIsAdmin,
    isOwner: currentIsOwner,
    refresh,
    rename,
    updateAllowedOrigins,
    saveAgentInstructions,
    invite,
    changeRole,
    removeMember,
    cancelInvite,
  }
}
