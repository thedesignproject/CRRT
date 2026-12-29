import { publicScreenshotPath } from './private-project.js'
import { getServiceSupabase } from './supabase.js'

type CleanupJob = { storage_path: string; attempts: number }
type PublicCleanupJob = { id: string; project_id: string; image_url: string; attempts: number }

// Storage removal is idempotent, so overlapping cron/immediate workers may
// safely retry the same durable job.
async function runJobs<Job extends { attempts: number }>(table: string, key: string, jobs: Job[], remove: (job: Job) => Promise<void>, signal?: AbortSignal) {
  const client = getServiceSupabase()
  for (let offset = 0; offset < jobs.length && !signal?.aborted; offset += 20) {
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

/** Which of these files the project's remaining comments show. Throws rather than return a partial answer. */
async function readUsedPaths(projectKey: string, paths: Set<string | null>, signal: AbortSignal) {
  const used = new Set<string | null>()
  // shortcut: a project whose comments can't be read in one run starts over on each retry, store the cursor when that happens.
  for (let last = ''; ;) {
    let query = getServiceSupabase().from('comments').select('id,image_url').eq('project_id', projectKey).not('image_url', 'is', null)
    if (last) query = query.gt('id', last)
    const { data, error } = await query.order('id').limit(1000).abortSignal(signal)
    if (error) throw new Error(error.message)
    // The server may return fewer rows than asked for, so only an empty page is the end.
    if (!data.length) return used
    for (const row of data) {
      const path = ownPublicPath(projectKey, row.image_url)
      if (paths.has(path)) used.add(path)
    }
    last = data[data.length - 1].id
  }
}

/** Handles up to 100 due jobs. Once the signal aborts, the rest wait for the next run. */
export async function processPublicImageCleanup(signal: AbortSignal) {
  const { data, error } = await getServiceSupabase().from('public_image_cleanup_jobs').select('id,project_id,image_url,attempts')
    .lte('next_attempt_at', new Date().toISOString()).order('next_attempt_at').limit(100).abortSignal(signal)
  if (error) throw new Error(error.message)
  const jobs = data as PublicCleanupJob[]
  const paths = new Set(jobs.map((job) => ownPublicPath(job.project_id, job.image_url)))
  const usedPaths = new Map<string, ReturnType<typeof readUsedPaths>>()
  await runJobs('public_image_cleanup_jobs', 'id', jobs, async (job) => {
    const path = ownPublicPath(job.project_id, job.image_url)
    if (!path) return
    // Read a project's comments once per run, however many of its files are due.
    const used = usedPaths.get(job.project_id) ?? readUsedPaths(job.project_id, paths, signal)
    usedPaths.set(job.project_id, used)
    if (!(await used).has(path)) await removeFile('feedback-images', path)
  }, signal)
}
