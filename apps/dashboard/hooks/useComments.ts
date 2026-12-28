import { useCallback, useEffect, useRef, useState } from 'react'
import { listComments, type CommentRecord } from '../api'
import { getMockComments, mocksEnabled } from '../lib/mocks'
import { useLatestToken } from './useLatestToken'

export interface UseCommentsResult {
  comments: CommentRecord[]
  commentsProjectId: string | null
  loading: boolean
  error: string | null
  refresh: (canApply?: () => boolean) => Promise<void>
  /** Reloads without the loading state, e.g. to renew signed screenshot links in place. */
  refreshInBackground: () => Promise<void>
}

// Refresh before the five-minute signed screenshot links expire.
export const SCREENSHOT_REFRESH_MS = 240_000

export function useComments(apiBase: string, accessToken: string, projectId: string | null): UseCommentsResult {
  const [comments, setComments] = useState<CommentRecord[]>([])
  const [commentsProjectId, setCommentsProjectId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const activeProjectRef = useRef<string | null>(null)
  const refreshSequence = useRef(0)
  const token = useLatestToken(accessToken)

  const loadComments = useCallback(async (background = false, canApply: () => boolean = () => true) => {
    if (!token.current) return
    const sequence = ++refreshSequence.current
    activeProjectRef.current = projectId

    if (!projectId) {
      setComments([])
      setCommentsProjectId(null)
      setLoading(false)
      return
    }
    if (!background) setLoading(true)
    setError(null)
    if (mocksEnabled) {
      setComments(getMockComments(projectId))
      setCommentsProjectId(projectId)
      setLoading(false)
      return
    }
    try {
      const data = await listComments(apiBase, token.current, projectId)
      // Race guard: drop response if user switched projects mid-flight.
      if (activeProjectRef.current !== projectId || refreshSequence.current !== sequence || !canApply()) return
      setComments(data)
      setCommentsProjectId(projectId)
    } catch (err) {
      if (activeProjectRef.current !== projectId || refreshSequence.current !== sequence || !canApply()) return
      if (err instanceof Error && 'status' in err && (err.status === 401 || err.status === 403)) {
        setComments([])
        setCommentsProjectId(null)
      }
      setError(err instanceof Error ? err.message : 'Failed to load comments')
    } finally {
      if (activeProjectRef.current === projectId && refreshSequence.current === sequence) setLoading(false)
    }
  }, [apiBase, accessToken, projectId, token])

  const refresh = useCallback((canApply?: () => boolean) => loadComments(false, canApply), [loadComments])
  const refreshInBackground = useCallback(() => loadComments(true), [loadComments])

  // Clear previous project's data before the next fetch lands.
  useEffect(() => {
    setComments([])
    setCommentsProjectId(null)
    setLoading(!!projectId)
  }, [projectId])

  useEffect(() => {
    refresh()
  }, [refresh])

  // Returning to an open dashboard must recheck current membership/privacy.
  useEffect(() => {
    const onFocus = () => { void loadComments(true) }
    const onVisibility = () => { if (document.visibilityState === 'visible') onFocus() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [loadComments])

  // Screenshot links are signed for five minutes. Renew them while the page stays
  // open and focused, which the focus refresh above does not cover.
  useEffect(() => {
    if (!projectId) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadComments(true)
    }, SCREENSHOT_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [loadComments, projectId])

  // Provider closure runs in the background after feedback is rejected. Poll
  // only while a link is transitional so the buttons settle without a reload.
  // A one-shot timer avoids overlapping requests; the next response schedules
  // another poll only when it still contains a `closing` link.
  useEffect(() => {
    const closing = comments.some((comment) => comment.externalWork?.some((work) => work.lifecycleStatus === 'closing'))
    if (!closing) return
    const timer = window.setTimeout(() => { void loadComments(true) }, 1_000)
    return () => window.clearTimeout(timer)
  }, [comments, loadComments])

  return { comments, commentsProjectId, loading, error, refresh, refreshInBackground }
}
