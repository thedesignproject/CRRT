import { useCallback, useEffect, useMemo, useState } from 'react'
import { createReadOrder } from './readOrder'

/**
 * Refresh on focus, serialize actions, and discard responses from obsolete screens.
 * A new `reloadKey` reads again behind what is on screen; a new `load` starts over.
 */
export function useAccessResource<T>(load: () => Promise<T>, reloadKey?: string) {
  const scope = useMemo(() => ({ active: true, reads: createReadOrder(), busy: false }), [load])
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const refresh = useCallback(async (background = false) => {
    const read = scope.reads.start()
    if (!background) {
      setLoading(true)
      setError(null)
    }
    try {
      const result = await load()
      if (!scope.active || !scope.reads.accept(read)) return
      setData(result)
      setError(null)
      setLoading(false)
    } catch (err) {
      if (!scope.active || !scope.reads.failed(read, err)) return
      setError(err instanceof Error ? err.message : 'Unable to load project access')
      setLoading(false)
    }
  }, [load, scope])
  useEffect(() => {
    scope.active = true
    setData(null)
    setBusy(false)
    setLoading(true)
    setError(null)
    const onFocus = () => { void refresh() }
    window.addEventListener('focus', onFocus)
    return () => { scope.active = false; window.removeEventListener('focus', onFocus) }
  }, [refresh, scope])
  useEffect(() => { void refresh(true) }, [refresh, reloadKey])
  const run = async (action: () => Promise<unknown>) => {
    if (scope.busy) return false
    scope.busy = true
    setBusy(true)
    setError(null)
    try {
      await action()
      if (!scope.active) return false
      scope.reads.supersede()
      await refresh()
      return scope.active
    } catch (err) {
      if (scope.active) setError(err instanceof Error ? err.message : 'Unable to update project access')
      return false
    } finally {
      scope.busy = false
      if (scope.active) setBusy(false)
    }
  }
  return { data, loading, busy, error, refresh, run }
}
