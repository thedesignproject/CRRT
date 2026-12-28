import { useCallback, useEffect, useState } from 'react'
import { getStorybookIntegration } from '../api'
import { mocksEnabled } from '../lib/mocks'
import { createReadOrder } from './readOrder'

/**
 * Whether the project already has a connected Storybook: true or false once known, null
 * while loading, when disabled, or when the check fails. Read-only: it never starts a pairing.
 * The second value takes what the open Storybook panel just learned, until the next check.
 */
export function useStorybookConnected(apiBase: string, accessToken: string, projectKey: string, enabled: boolean) {
  const [connected, setConnected] = useState<boolean | null>(null)
  const [reads] = useState(createReadOrder)
  useEffect(() => {
    setConnected(null)
    return () => reads.supersede()
  }, [apiBase, projectKey, enabled, reads])
  useEffect(() => {
    if (!enabled || !projectKey || mocksEnabled) return
    const read = reads.start()
    getStorybookIntegration(apiBase, accessToken, projectKey).then(
      (integration) => { if (reads.accept(read)) setConnected(integration.state === 'connected') },
      () => { /* Unknown stays null: the row and checklist fall back to "not connected" wording. */ },
    )
  }, [apiBase, accessToken, projectKey, enabled, reads])
  const report = useCallback((next: boolean) => {
    reads.supersede()
    setConnected(next)
  }, [reads])
  return [connected, report] as const
}
