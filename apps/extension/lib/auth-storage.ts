import { browser } from 'wxt/browser'

export function extensionAuthStorageKey(url: string) {
  // Keep the existing Supabase namespace so upgrades keep the current session.
  return `sb-${new URL(url).hostname.split('.')[0]}-auth-token`
}

export function storedUserId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const id = JSON.parse(value)?.user?.id
    return typeof id === 'string' && id ? id : undefined
  } catch { return undefined }
}

export function watchExtensionAccount(changed: () => void) {
  const key = extensionAuthStorageKey(import.meta.env.WXT_SUPABASE_URL)
  function listener(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) {
    const change = changes[key]
    if (area === 'local' && change && storedUserId(change.oldValue) !== storedUserId(change.newValue)) changed()
  }
  browser.storage.onChanged.addListener(listener)
  return () => browser.storage.onChanged.removeListener(listener)
}
