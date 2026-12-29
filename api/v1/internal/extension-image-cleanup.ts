import type { VercelRequest, VercelResponse } from '@vercel/node'
import {cleanupDeletedExtensionScreenshots} from '../../_lib/extension-screenshot-cleanup.js'
import { processExtensionImageCleanup, processPublicImageCleanup } from '../../_lib/extension-image-cleanup.js'
import { isBearerSecret } from '../../_lib/http.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })
  const secret = process.env.CRON_SECRET
  if (!secret) return res.status(503).json({ error: 'Cleanup unavailable' })
  if (!isBearerSecret(req.headers.authorization, secret)) return res.status(401).json({ error: 'Unauthorized' })
  try {
    // Runs start every minute and may take 60 seconds, so stop starting public work halfway.
    const signal = AbortSignal.timeout(30_000)
    await processExtensionImageCleanup()
    await cleanupDeletedExtensionScreenshots()
    await processPublicImageCleanup(signal)
    return res.status(204).end()
  } catch {
    return res.status(503).json({ error: 'Cleanup failed' })
  }
}
