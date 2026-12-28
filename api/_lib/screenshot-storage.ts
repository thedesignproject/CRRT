import type { SupabaseClient } from '@supabase/supabase-js'

/** True when a stored path reads the same after URL parsing, so it names exactly one object. */
export function isPlainStoragePath(path: string) {
  try {
    const url = new URL(`http://storage/${path}`)
    return decodeURIComponent(url.pathname) === `/${path}` && !url.search && !url.hash
  } catch {
    return false
  }
}

/** Sign a stored screenshot for five minutes. Other paths have no screenshot to show. */
export async function signScreenshot(client: SupabaseClient, path: string) {
  if (!isPlainStoragePath(path)) return { data: null, error: { message: 'Object not found' } }
  return client.storage.from('extension-feedback-images').createSignedUrl(path, 300)
}
