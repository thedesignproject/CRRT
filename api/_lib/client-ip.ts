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
  // ipaddr.js rejects some valid IPv6 dotted tails, so write the tail as two hex groups.
  const plain = ip.replace(/(?<=:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
    `${(a << 8 | b).toString(16)}:${(c << 8 | d).toString(16)}`)
  if (!isIP(ip) || ip.includes('%') || !ipaddr.isValid(plain)) return null
  return ipaddr.process(plain).toNormalizedString()
}
