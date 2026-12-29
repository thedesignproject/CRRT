import { publicScreenshotPath } from './private-project.js'
import { getServiceSupabase } from './supabase.js'

type CleanupJob = { storage_path: string; attempts: number }
type PublicCleanupJob = { id: string; project_id: string; image_url: string; attempts: number }

// Storage removal is idempotent, so overlapping cron/immediate workers may
// safely retry the same durable job.
async function runJobs<Job extends { attempts: number }>(table: string, key: string, jobs: Job[], remove: (job: Job) => Promise<void>) {
  const client = getServiceSupabase()
  for (let offset = 0; offset < jobs.length; offset += 20) {
    await Promise.all(jobs.slice(offset, offset + 20).map(async (job) => {
      try {
        await remove(job)
        const { error: deleteError } = await client.from(table)
          .delete().eq(key, job[key as keyof Job]).eq('attempts', job.attempts)
        if (deleteError) throw new Error(deleteError.message)
      } catch (error) {
        console.error('Extension image cleanup deferred', error)
        const delay = Math.min(3600, 60 * 2 ** Math.min(job.attempts, 6))
        const { error: retryError } = await client.from(table).update({
          attempts: job.attempts + 1, next_attempt_at: new Date(Date.now() + delay * 1000).toISOString(),
        }).eq(key, job[key as keyof Job]).eq('attempts', job.attempts)
        if (retryError) throw new Error(retryError.message)
      }
    }))
  }
}

async function removeFile(bucket: string, path: string) {
  const { error } = await getServiceSupabase().storage.from(bucket).remove([path])
  if (error) throw new Error(error.message)
}

export async function processExtensionImageCleanup(paths?: string[]) {
  let query = getServiceSupabase().from('extension_image_cleanup_jobs').select('storage_path,attempts')
  if (paths) query = query.in('storage_path', paths)
  else query = query.lte('next_attempt_at', new Date().toISOString())
  const { data, error } = await query.order('next_attempt_at').limit(100)
  if (error) throw new Error(error.message)
  await runJobs('extension_image_cleanup_jobs', 'storage_path', (data as CleanupJob[] | null) ?? [],
    (job) => removeFile('extension-feedback-images', job.storage_path))
}

/** The project's own public file behind an image URL, or null for anything else. */
function ownPublicPath(projectKey: string, imageUrl: string) {
  try {
    return publicScreenshotPath(projectKey, imageUrl)
  } catch {
    return null
  }
}

async function isStillUsed(job: PublicCleanupJob, path: string) {
  // A URL may percent-encode any character, so match each one both ways, then compare the parsed paths.
  // 60 characters keep the request short; a longer name only matches more rows.
  const pattern = [...path.slice(job.project_id.length + 1)].slice(0, 60).map((char) =>
    `(?:\\U${char.codePointAt(0)!.toString(16).padStart(8, '0')}|${Buffer.from(char).toString('hex').replace(/../g, '%$&')})`).join('')
  const { data, error } = await getServiceSupabase().from('comments').select('image_url').filter('image_url', 'imatch', pattern)
  if (error) throw new Error(error.message)
  return data.some((row) => ownPublicPath(job.project_id, row.image_url) === path)
}

export async function processPublicImageCleanup() {
  const { data, error } = await getServiceSupabase().from('public_image_cleanup_jobs').select('id,project_id,image_url,attempts')
    .lte('next_attempt_at', new Date().toISOString()).order('next_attempt_at').limit(100)
  if (error) throw new Error(error.message)
  await runJobs('public_image_cleanup_jobs', 'id', data as PublicCleanupJob[], async (job) => {
    const path = ownPublicPath(job.project_id, job.image_url)
    if (path && !await isStillUsed(job, path)) await removeFile('feedback-images', path)
  })
}
