import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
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
import { createReadOrder, lostAccess } from './readOrder'

export interface UseProjectSettingsResult {
  members: ProjectMember[]
  invites: ProjectInvite[]
  repoConfig: RepoConfig | null
  repoConfigError: string | null
  /** Nothing has loaded for this person and project yet. Later reloads keep the last result. */
  loading: boolean
  error: string | null
  isAdmin: boolean
  isOwner: boolean
  /** An allowed-domains save is still open, possibly from a panel that has since closed. */
  savingDomains: boolean
  refresh: () => Promise<void>
  rename: (name: string) => Promise<Project>
  updateAllowedOrigins: (domains: string[]) => Promise<Project>
  /** The saved config, or undefined once this panel shows another person or project. */
  saveAgentInstructions: (value: string) => Promise<RepoConfig | null | undefined>
  invite: (email: string, role?: 'admin' | 'member' | 'guest') => Promise<void>
  changeRole: (userId: string, role: ProjectMemberRole) => Promise<void>
  removeMember: (userId: string) => Promise<void>
  cancelInvite: (email: string) => Promise<void>
}

/** The saved fields of a project, for the project list. */
export type ProjectUpdate = Pick<Project, 'publicKey'> & Partial<Project>

interface LoadedSettings {
  key: string
  members: ProjectMember[]
  invites: ProjectInvite[]
  /** Null can also mean the server has none; `repoConfigKnown` tells it was read or saved. */
  repoConfig: RepoConfig | null
  repoConfigKnown: boolean
  repoConfigError: string | null
  error: string | null
}

interface Panel {
  key: string
  reload: () => Promise<void>
  configSaved: (config: RepoConfig | null) => void
  domainSaveChanged: () => void
}

// A save can outlive the panel it started in, so its result goes to every panel open for the same person and project.
const panels = new Set<Panel>()
const openPanels = (key: string) => [...panels].filter((panel) => panel.key === key)
// Each domain save replaces the whole list, so a second one must wait for the first.
const domainSaves = new Set<string>()

// Saves of one value can be answered in any order. Only the newest one shows its answer; the read that follows each save settles the rest.
const newestSave = new Map<string, symbol>()
function startSave(value: string) {
  const save = Symbol(value)
  newestSave.set(value, save)
  return () => newestSave.get(value) === save
}

const PARTLY_LOADED = 'Some settings could not be refreshed and may be out of date.'

/**
 * Loads a project's members + pending invites and exposes admin-gated
 * mutations. Each mutation refetches on success so the panel reflects server
 * state. Project mutations (rename, allowlist) also bubble up via
 * `onProjectUpdated` so the project list (driven by useProjects) refreshes,
 * even when the panel has closed by then.
 *
 * Settings belong to an API base, person and project. A new token for the same
 * person only reloads them in the background.
 */
export function useProjectSettings(
  apiBase: string,
  accessToken: string,
  projectKey: string,
  currentUserId: string,
  onProjectUpdated?: (updated: ProjectUpdate) => void,
): UseProjectSettingsResult {
  const person = JSON.stringify([apiBase, currentUserId])
  const key = JSON.stringify([apiBase, currentUserId, projectKey])
  const latest = useRef({ person, accessToken, onProjectUpdated })
  latest.current = { person, accessToken, onProjectUpdated }
  const currentKey = useRef<string | null>(null)
  const [reads] = useState(createReadOrder)
  const [loaded, setLoaded] = useState<LoadedSettings | null>(null)
  const [, domainSaveChanged] = useReducer((n: number) => n + 1, 0)

  const refresh = useCallback(async () => {
    if (!projectKey || currentKey.current !== key) return
    const token = latest.current.accessToken
    const read = reads.start()
    const empty: LoadedSettings = { key, members: [], invites: [], repoConfig: null, repoConfigKnown: false, repoConfigError: null, error: null }
    if (mocksEnabled) {
      setLoaded({ ...empty, members: [{ userId: currentUserId, email: 'you@example.com', role: 'owner', createdAt: new Date().toISOString() }] })
      return
    }
    try {
      // Only a passing failure keeps what an earlier read showed.
      let invitesStale = false
      const [members, invites] = await Promise.all([
        listProjectMembers(apiBase, token, projectKey),
        listProjectInvites(apiBase, token, projectKey).catch((err: unknown) => {
          invitesStale = !lostAccess(err)
          return [] as ProjectInvite[]
        }),
      ])

      let repoConfig: RepoConfig | null = null
      let repoConfigError: string | null = null
      let repoConfigStale = false
      const isProjectAdmin = members.some((member) => member.userId === currentUserId && (member.role === 'owner' || member.role === 'admin'))
      if (isProjectAdmin) {
        try {
          repoConfig = await getProjectRepoConfig(apiBase, token, projectKey)
        } catch (err) {
          repoConfigError = err instanceof Error ? err.message : 'Failed to load repository configuration'
          repoConfigStale = !lostAccess(err)
        }
      }
      if (currentKey.current !== key || !reads.accept(read)) return
      setLoaded((previous) => {
        const next: LoadedSettings = { ...empty, members, invites, repoConfig, repoConfigKnown: isProjectAdmin && !repoConfigError, repoConfigError }
        if (previous?.key !== key || !isProjectAdmin) return next
        if (invitesStale) Object.assign(next, { invites: previous.invites, error: PARTLY_LOADED })
        if (repoConfigStale && previous.repoConfigKnown) Object.assign(next, { repoConfig: previous.repoConfig, repoConfigKnown: true, repoConfigError: null, error: PARTLY_LOADED })
        return next
      })
    } catch (err) {
      if (currentKey.current !== key || !reads.failed(read, err)) return
      const message = err instanceof Error ? err.message : 'Failed to load project settings'
      // A failed reload keeps what is on screen unless the person no longer has access.
      setLoaded((previous) => ({ ...(previous?.key === key && !lostAccess(err) ? previous : empty), error: message }))
    }
  }, [apiBase, projectKey, currentUserId, key, reads])

  useLayoutEffect(() => {
    currentKey.current = key
    const panel: Panel = {
      key,
      reload: () => {
        reads.supersede()
        return refresh()
      },
      configSaved: (config) => setLoaded((previous) => previous?.key === key ? { ...previous, repoConfig: config, repoConfigKnown: true, repoConfigError: null } : previous),
      domainSaveChanged,
    }
    panels.add(panel)
    return () => {
      currentKey.current = null
      reads.supersede()
      panels.delete(panel)
    }
  }, [key, refresh, reads])

  useEffect(() => { refresh() }, [refresh, accessToken])

  const reload = useCallback(async () => { await Promise.all(openPanels(key).map((panel) => panel.reload())) }, [key])

  // The project list outlives this panel, so it hears about a save even after the panel closed.
  const projectSaved = useCallback((updated: ProjectUpdate) => {
    if (latest.current.person === person) latest.current.onProjectUpdated?.(updated)
  }, [person])

  const rename = useCallback(async (name: string) => {
    const isNewest = startSave(`${key}:name`)
    const project = await apiRename(apiBase, accessToken, projectKey, name)
    projectSaved({ publicKey: projectKey, ...(isNewest() && { name: project.name }) })
    return project
  }, [apiBase, accessToken, projectKey, key, projectSaved])

  const updateAllowedOrigins = useCallback(async (domains: string[]) => {
    const changed = () => openPanels(key).forEach((panel) => panel.domainSaveChanged())
    domainSaves.add(key)
    changed()
    try {
      const project = await apiUpdateAllowedOrigins(apiBase, accessToken, projectKey, domains)
      projectSaved({ publicKey: projectKey, allowedOrigins: project.allowedOrigins })
      return project
    } finally {
      domainSaves.delete(key)
      changed()
    }
  }, [apiBase, accessToken, projectKey, key, projectSaved])

  const saveAgentInstructions = useCallback(async (value: string) => {
    const isNewest = startSave(`${key}:instructions`)
    // '' clears the field server-side; the response is the fresh config.
    const config = await updateProjectRepoConfig(apiBase, accessToken, projectKey, { agentInstructions: value })
    if (isNewest()) openPanels(key).forEach((panel) => panel.configSaved(config))
    void reload()
    return currentKey.current === key && isNewest() ? config : undefined
  }, [apiBase, accessToken, projectKey, key, reload])

  const invite = useCallback(async (email: string, role: 'admin' | 'member' | 'guest' = 'member') => {
    await apiInvite(apiBase, accessToken, projectKey, email, role)
    await reload()
  }, [apiBase, accessToken, projectKey, reload])

  const removeMember = useCallback(async (userId: string) => {
    await apiRemoveMember(apiBase, accessToken, projectKey, userId)
    await reload()
  }, [apiBase, accessToken, projectKey, reload])

  const changeRole = useCallback(async (userId: string, role: ProjectMemberRole) => {
    await apiChangeRole(apiBase, accessToken, projectKey, userId, role)
    await reload()
  }, [apiBase, accessToken, projectKey, reload])

  const cancelInvite = useCallback(async (email: string) => {
    await apiCancelInvite(apiBase, accessToken, projectKey, email)
    await reload()
  }, [apiBase, accessToken, projectKey, reload])

  const current = loaded?.key === key ? loaded : null
  const members = current?.members ?? []
  const role = members.find((m) => m.userId === currentUserId)?.role

  return {
    members,
    invites: current?.invites ?? [],
    repoConfig: current?.repoConfig ?? null,
    repoConfigError: current?.repoConfigError ?? null,
    loading: current === null,
    error: current?.error ?? null,
    isAdmin: role === 'owner' || role === 'admin',
    isOwner: role === 'owner',
    savingDomains: domainSaves.has(key),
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
