import { isIP } from 'node:net'
import type { VercelRequest } from '@vercel/node'
import ipaddr from 'ipaddr.js'

export function trustedClientIp(req: Pick<VercelRequest, 'headers' | 'socket'>): string | null {
  const environment = process.env.VERCEL_ENV
  const hostedOnVercel = process.env.VERCEL === '1' && (environment === 'production' || environment === 'preview')
  // Hosted Vercel supplies X-Forwarded-For at ingress. Outside hosted
  // deployments, including vercel dev, only the socket peer is trusted.
  const address = hostedOnVercel ? req.headers['x-forwarded-for'] : req.socket?.remoteAddress
  if (typeof address !== 'string') return null
  const ip = address.trim()
  if (!isIP(ip)) return null
  try {
    // ipaddr.js rejects some valid IPv6 spellings, so URL rewrites them to plain hex first. It throws on zone IDs.
    const plain = ip.includes(':') ? new URL(`http://[${ip}]`).hostname.slice(1, -1) : ip
    return ipaddr.process(plain).toNormalizedString()
  } catch {
    return null
  }
}
