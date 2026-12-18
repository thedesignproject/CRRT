import type { VercelRequest, VercelResponse } from '@vercel/node'
import { isBearerSecret } from '../../_lib/http.js'
import { checked } from '../../../server/mcp/auth.js'
import { getServiceSupabase } from '../../_lib/supabase.js'
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })
  const secret = process.env.CRON_SECRET
  if (!secret) return res.status(503).json({ error: 'Cleanup unavailable' })
  if (!isBearerSecret(req.headers.authorization, secret)) return res.status(401).json({ error: 'Unauthorized' })
  try { await checked(await getServiceSupabase().rpc('mcp_cleanup')); return res.status(204).end() }
  catch { return res.status(503).json({ error: 'Cleanup unavailable' }) }
}
