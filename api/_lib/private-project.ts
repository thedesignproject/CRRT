import { isPlainStoragePath } from './screenshot-storage.js'
import { getServiceSupabase } from './supabase.js'

/** The file an image URL stands for in the public bucket. Throws unless it is this project's own file. */
export function publicScreenshotPath(projectKey: string, imageUrl: string) {
  const url = new URL(imageUrl)
  const base = new URL(process.env.SUPABASE_URL!)
  const prefix = '/storage/v1/object/public/feedback-images/'
  if (url.origin !== base.origin || !url.pathname.startsWith(prefix)) throw new Error('Screenshot needs manual protection before enabling privacy')
  const path = decodeURIComponent(url.pathname.slice(prefix.length))
  // Files sit directly under their project. A deeper one belongs to a project whose key starts with this one.
  if (!path.startsWith(`${projectKey}/`) || !/^[^/]+$/.test(path.slice(projectKey.length + 1)) || !isPlainStoragePath(path)) throw new Error('Screenshot is outside this project')
  return path
}

// Copy existing widget screenshots before enabling privacy. Delete their old
// public objects before reporting success; failed runs can safely be retried.
export async function protectProjectScreenshots(projectKey: string) {
  const db = getServiceSupabase()
  for (;;) {
    const { data, error } = await db.from('comments').select('id,image_url,screenshot_storage_path')
      .eq('project_id', projectKey).eq('source', 'widget').not('image_url', 'is', null).order('id').range(0, 99)
    if (error) throw new Error('Could not load project screenshots')
    for (const row of data ?? []) {
      if (!row.image_url) continue
      const path = publicScreenshotPath(projectKey, row.image_url)
      const privatePath = row.screenshot_storage_path ?? `widget/${row.id}`
      if (!row.screenshot_storage_path) {
        const download = await db.storage.from('feedback-images').download(path)
        if (download.error || !download.data) {
          // A comment deleted since the list was read takes its file with it.
          const current = await db.from('comments').select('id').eq('id', row.id)
          if (current.data?.length === 0) continue
          throw new Error('Could not read existing screenshot')
        }
        const upload = await db.storage.from('extension-feedback-images').upload(privatePath, download.data, { contentType: download.data.type, upsert: true })
        if (upload.error) throw new Error('Could not protect existing screenshot')
        const saved = await db.from('comments').update({ screenshot_storage_path: privatePath }).eq('id', row.id).eq('project_id', projectKey).select('id')
        if (saved.error) throw new Error('Could not save protected screenshot')
        if (!saved.data.length) {
          // Deleted before it pointed to the copy, so its own clean-up covers only the public file.
          const queued = await db.from('extension_image_cleanup_jobs').upsert({ storage_path: privatePath }, { ignoreDuplicates: true })
          if (queued.error) throw new Error('Could not remove copied screenshot')
          continue
        }
      }
      const removed = await db.storage.from('feedback-images').remove([path])
      if (removed.error) throw new Error('Could not remove public screenshot')
      const saved = await db.from('comments').update({ image_url: null }).eq('id', row.id).eq('project_id', projectKey)
      if (saved.error) throw new Error('Could not finish protecting screenshot')
    }
    if (!data || data.length < 100) break
  }
}
