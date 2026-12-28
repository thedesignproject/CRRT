import { useEffect, useMemo, useRef, useState } from 'react'
import { browser } from 'wxt/browser'
import { localComments } from './local-feedback'
import { FeedbackWidget } from '../../../src/components/FeedbackWidget'
import { ViewerId } from '../../../src/components/FeedbackWidget/viewerId'
import type { WireComment, PersonalComments, WidgetPage } from '../../../src/components/FeedbackWidget/types'
import { createPageComment, deletePageComment, extensionSession, getExternalWorkDraft, listExtensionProjects, listPageComments, listProjectComments, sendExternalWork, updatePageComment, type ExtensionComment } from '../lib/comments-api'
import { watchExtensionAccount } from './auth-storage'
import { resolveProjectForPage, type ExtensionProjectSelection } from './project-context'

function widgetComment(comment: ExtensionComment): WireComment {
  return {
    ...comment,
    projectId: comment.projectId ?? '',
    reviewStatus: comment.reviewStatus ?? 'open',
    imageUrl: comment.screenshotUrl,
    authorName: comment.authorName ?? 'You',
  }
}

// The latest draft asked for, which is the one an open dialog shows. Kept here because the adapter is
// rebuilt while a dialog is open, for example when the session refreshes.
let latestDraft: { key: string; connection?: string } | null = null

export function extensionComments(
  project: ExtensionProjectSelection | null = null,
  visibility: 'shared' | 'internal' = 'shared',
  onVisibilityChange?: (visibility: 'shared' | 'internal') => void,
  scope: 'page' | 'project' = 'page',
  onScopeChange?: (scope: 'page' | 'project') => void,
  userId?: string,
): PersonalComments {
  const canChooseVisibility = project
    ? project.capabilities?.includes('feedback:manage')
      ?? (project.role !== undefined && project.role !== 'guest')
    : false
  const canSendExternalWork = Boolean(project?.capabilities?.includes('integrations:send'))
  const draftKey = (provider: string, commentId: string) => `${userId}:${provider}:${commentId}`
  return {
    label: project?.name ?? 'My extension comments',
    audience: project ? {
      value: visibility,
      // Someone who lost the permission can still leave Internal; the server refuses it until they do.
      canChoose: canChooseVisibility || visibility === 'internal',
      onChange: onVisibilityChange,
    } : undefined,
    scope: project && onScopeChange ? { value: scope, onChange: onScopeChange } : undefined,
    externalWork: canSendExternalWork ? {
      providers: ['github', 'linear', 'jira'],
      async prepare(provider, commentId) {
        // Each request writes only to its own record, so a late older response changes nothing.
        const requested: NonNullable<typeof latestDraft> = { key: draftKey(provider, commentId) }
        latestDraft = requested
        const prepared = await getExternalWorkDraft(commentId, provider, userId)
        if (!prepared.connected) throw new Error(`Connect ${provider === 'github' ? 'GitHub' : provider === 'linear' ? 'Linear' : 'Jira'} from Project Settings first.`)
        if (prepared.existing) return {
          destination: prepared.destination ?? provider, title: '', body: '', existingUrl: prepared.existing.externalUrl ?? prepared.existing.issueUrl,
        }
        requested.connection = prepared.connection
        return { destination: prepared.destination ?? provider, ...prepared.draft }
      },
      async send(provider, commentId, draft) {
        const shown = latestDraft
        if (shown?.key !== draftKey(provider, commentId) || (provider !== 'github' && !shown.connection)) {
          throw new Error('This draft is out of date, so nothing was sent. Copy any edits, then close this and open it again.')
        }
        const result = await sendExternalWork(commentId, provider, draft, userId, shown.connection)
        if (latestDraft === shown) latestDraft = null
        const issueUrl = result.externalUrl ?? result.issueUrl
        if (!issueUrl) throw new Error('Tracker did not return an issue URL.')
        return { issueUrl }
      },
    } : undefined,
    async beforeOpen() {
      if (await extensionSession()) return true
      const response = await browser.runtime.sendMessage({ type: 'auth:open-popup' })
      if (!response?.ok) throw new Error('Could not open sign-in. Click CRRT in Chrome’s toolbar to sign in.')
      return false
    },
    async list(pageUrl) {
      if (!await extensionSession()) return []
      const items: WireComment[] = []
      let page = 1
      let total: number
      do {
        const result = project
          ? await listProjectComments(project.publicKey, page++, userId)
          : await listPageComments(pageUrl, page++, undefined, userId)
        items.push(...result.items.map(widgetComment)); total = result.total
        if (!result.items.length) break
      } while (items.length < total)
      return items
    },
    async create(payload) {
      return widgetComment(await createPageComment({
        ...(project ? { projectId: project.publicKey } : {}),
        ...(project ? { visibility } : {}),
        pageUrl: payload.pageUrl as string, selector: payload.selector as string,
        x: payload.x as number, y: payload.y as number, body: payload.body as string,
        targetType: payload.targetType as WireComment['targetType'], anchor: payload.anchor as WireComment['anchor'],
        screenshot: payload.imageBase64 ? { base64: payload.imageBase64 as string, mimeType: payload.imageMimeType as string } : null,
      }, userId))
    },
    update: (id, body) => updatePageComment(id, body, userId),
    remove: (id) => deletePageComment(id, userId),
  }
}

export const personalComments = extensionComments()

export function ExtensionWidget({ activate, page }: { activate: boolean; page?: WidgetPage }) {
  const [identity, setIdentity] = useState<{ userId: string; email: string } | null | undefined>(undefined)
  const [project, setProject] = useState<ExtensionProjectSelection | null>(null)
  const account = useRef<string | null | undefined>(undefined)
  const accountLeft = useRef(false)
  const choicesFor = useRef<string | undefined>(undefined)
  const [visibility, setVisibility] = useState<'shared' | 'internal'>('shared')
  const [scope, setScope] = useState<'page' | 'project'>('page')
  useEffect(() => {
    let version = 0, alive = true
    let retry: number | undefined
    function leave() {
      accountLeft.current = true
      choicesFor.current = undefined
      setIdentity(undefined)
      setProject(null)
    }
    const refresh = async () => {
      window.clearTimeout(retry)
      const current = ++version
      try {
        const session = await extensionSession()
        const userId = session?.userId ?? null
        if (alive && current === version) {
          // Remove the previous account's widget now; the project lookup below can be slow or fail.
          if (account.current !== undefined && account.current !== userId) leave()
          account.current = userId
        }
        const activeProject = session && page?.url
          ? await resolveProjectForPage(page.url, await listExtensionProjects(session.userId))
          : null
        if (alive && current === version) {
          accountLeft.current = false
          setIdentity(session)
          setProject(activeProject)
          const context = `${userId}:${activeProject?.publicKey}`
          if (choicesFor.current !== context) {
            choicesFor.current = context
            setVisibility('shared')
            setScope('page')
          }
        }
      } catch {
        if (!alive || current !== version) return
        // Sign-in and sign-out store the account before they finish, and refuse lookups until then.
        if (accountLeft.current) retry = window.setTimeout(refresh, 2_000)
        else setIdentity((previous) => previous === undefined ? null : previous)
      }
    }
    // The same storage event then reaches `refresh`, which finds the new account.
    const unwatch = watchExtensionAccount(leave)
    browser.storage.onChanged.addListener(refresh)
    void refresh()
    return () => { alive = false; window.clearTimeout(retry); unwatch(); browser.storage.onChanged.removeListener(refresh) }
  }, [page?.url])
  // A changed email is still the same person, so only the ID decides ownership.
  const userId = identity && identity.userId
  const comments = useMemo(
    () => project && userId ? extensionComments(project, visibility, setVisibility, scope, setScope, userId) : localComments,
    [userId, project, scope, visibility],
  )
  const embeddedWidget = Boolean(
    project && page?.embeddedProjectIds?.includes(project.publicKey),
  )
  useEffect(() => {
    if (userId === undefined) return
    if (!embeddedWidget || !project) {
      if (activate) window.dispatchEvent(new CustomEvent('crrt:activate'))
      return
    }
    const focusEmbedded = () => page?.focusEmbedded?.(project.publicKey)
    if (activate) focusEmbedded()
    window.addEventListener('crrt:activate', focusEmbedded)
    return () => window.removeEventListener('crrt:activate', focusEmbedded)
  }, [activate, embeddedWidget, userId, page?.focusEmbedded, project?.publicKey])
  if (identity === undefined) return null
  if (embeddedWidget) return null
  return <><style>{`button, textarea, input { font: inherit }`}</style><ViewerId.Provider value={identity?.userId}><FeedbackWidget key={`${userId ?? 'signed-out'}:${project?.publicKey ?? 'private'}`} projectId={project?.publicKey ?? ''} personalComments={comments} viewerEmail={identity?.email} page={page} onRecord={async () => {
    const response = await browser.runtime.sendMessage({ type: 'record:open' }) as { ok?: boolean; error?: string }
    if (!response?.ok) throw new Error(response?.error || 'Could not open CRRT Record')
  }} /></ViewerId.Provider></>
}
