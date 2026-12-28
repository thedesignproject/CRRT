import type { SupabaseClient } from '@supabase/supabase-js'

/** True when a stored path is unchanged after URL parsing. */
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
  // Older paths can hold a literal %20, which addresses the same object as a space.
  const plainPath = path.replace(/%20/g, ' ')
  if (!isPlainStoragePath(plainPath)) return { data: null, error: { message: 'Object not found' } }
  return client.storage.from('extension-feedback-images').createSignedUrl(plainPath, 300)
}
