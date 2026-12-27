import type { VercelRequest, VercelResponse } from '@vercel/node'
import ipaddr from 'ipaddr.js'
import { firstHeaderValue, jsonError } from './http.js'
import { getServiceSupabase } from './supabase.js'
import { hashToken } from './tokens.js'

// Requests per minute per network. First match wins; everything else shares DEFAULT.
const DEFAULT = { name: 'api', limit: 600 }
const WRITES = [
  { name: 'audits', limit: 5, path: /^\/api\/v1\/audits\/?$/ },
  { name: 'invites', limit: 20, path: /^\/api\/v1\/projects\/[^/]+\/(invites|access-requests)\/?$/ },
  // The extension imports up to 50 comments, one request each; leave room for a retry.
  { name: 'import', limit: 80, path: /^\/api\/v1\/extension\/import\/?$/ },
  { name: 'feedback', limit: 30, path: /^\/api\/(comments|v1\/public\/comments|v1\/storybook\/connections\/[^/]+\/comments)\/?$/ },
]

/** One IPv6 customer controls a whole /64, so count the block rather than each address. */
export function ipNetwork(address: string) {
  if (!ipaddr.isValid(address)) return address
  const parsed = ipaddr.process(address)
  return parsed instanceof ipaddr.IPv6
    ? `${parsed.parts.slice(0, 4).map((part) => part.toString(16)).join(':')}::/64`
    : parsed.toString()
}

/** Called by the generated Vercel router before every API handler. Writes the 429 itself. */
export async function allowRequest(req: VercelRequest, res: VercelResponse, path: string): Promise<boolean> {
  // Hosted MCP clients share egress IPs; server/mcp limits those per user instead.
  if (req.method === 'OPTIONS' || path.startsWith('/api/mcp/')) return true
  // Vercel overwrites this header at ingress, so callers cannot choose their identity.
  const address = firstHeaderValue(req.headers['x-forwarded-for'])
  if (!address) return true
  const rule = (req.method !== 'GET' && WRITES.find((candidate) => candidate.path.test(path))) || DEFAULT
  try {
    const { data, error } = await getServiceSupabase().rpc('mcp_reserve', {
      p_key: `ip:${rule.name}:${hashToken(ipNetwork(address))}`, p_limit: rule.limit,
    })
    if (error) throw new Error(error.message)
    if (data) return true
  } catch (error) {
    // Fail open: a limiter fault must not take the whole API down.
    console.error('[rate-limit] unavailable', error)
    return true
  }
  res.setHeader('Retry-After', '60')
  jsonError(req, res, 429, 'Too many requests. Try again in a minute.')
  return false
}
