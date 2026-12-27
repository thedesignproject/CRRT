import type { VercelRequest, VercelResponse } from '@vercel/node'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('./supabase.js', () => ({ getServiceSupabase: () => ({ rpc }) }))
import { allowRequest, ipNetwork } from './rate-limit.js'

function call(method: string, path: string, ip: string | undefined = '203.0.113.7') {
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
  const req = { method, headers: { 'x-forwarded-for': ip } }
  return { res, allowed: allowRequest(req as unknown as VercelRequest, res as unknown as VercelResponse, path) }
}

beforeEach(() => { rpc.mockReset().mockResolvedValue({ data: true, error: null }) })

describe('allowRequest', () => {
  it.each([
    ['POST', '/api/v1/audits', 'audits', 5],
    ['POST', '/api/v1/projects/acme/invites', 'invites', 20],
    ['POST', '/api/v1/projects/acme/access-requests', 'invites', 20],
    ['POST', '/api/v1/extension/import', 'import', 80],
    ['POST', '/api/comments', 'feedback', 30],
    ['PATCH', '/api/v1/public/comments/', 'feedback', 30],
    ['DELETE', '/api/v1/public/comments', 'feedback', 30],
    ['POST', '/api/v1/storybook/connections/abc/comments', 'feedback', 30],
    ['GET', '/api/v1/public/comments', 'api', 600],
    ['POST', '/api/v1/widget/auth/exchange', 'api', 600],
  ])('%s %s uses the %s budget', async (method, path, name, limit) => {
    expect(await call(method, path).allowed).toBe(true)
    expect(rpc).toHaveBeenCalledWith('mcp_reserve', { p_key: expect.stringMatching(new RegExp(`^ip:${name}:[a-f0-9]{64}$`)), p_limit: limit })
  })

  it('shares one budget across an IPv6 /64', async () => {
    await call('GET', '/api/v1/projects', '2001:db8:1:1::1').allowed
    await call('GET', '/api/v1/projects', '2001:db8:1:1:ffff::2').allowed
    await call('GET', '/api/v1/projects', '2001:db8:1:2::1').allowed
    const [first, second, other] = rpc.mock.calls.map(([, args]) => args.p_key)
    expect(second).toBe(first)
    expect(other).not.toBe(first)
  })

  it('answers 429 with Retry-After once the budget is spent', async () => {
    rpc.mockResolvedValue({ data: false, error: null })
    const { res, allowed } = call('POST', '/api/v1/public/comments')
    expect(await allowed).toBe(false)
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '60')
    expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Origin', '*')
    expect(res.status).toHaveBeenCalledWith(429)
  })

  it('skips preflights, per-user limited MCP calls, and requests without an address', async () => {
    expect(await call('OPTIONS', '/api/v1/projects').allowed).toBe(true)
    expect(await call('POST', '/api/mcp/v1').allowed).toBe(true)
    expect(await call('GET', '/api/v1/projects', '').allowed).toBe(true)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('stays available when the limiter fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } })
    expect(await call('GET', '/api/v1/projects').allowed).toBe(true)
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })
})

it('groups IPv6 by /64 and leaves other addresses alone', () => {
  expect(ipNetwork('2001:db8:1:1::1')).toBe(ipNetwork('2001:0DB8:1:1:ffff::2'))
  expect(ipNetwork('2001:db8:1:1::1')).not.toBe(ipNetwork('2001:db8:1:2::1'))
  expect(ipNetwork('::ffff:203.0.113.7')).toBe('203.0.113.7')
  expect(ipNetwork('unknown')).toBe('unknown')
})
