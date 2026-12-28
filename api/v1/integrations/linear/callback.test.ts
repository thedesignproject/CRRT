import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../_lib/linear.js', () => ({ verifyLinearOAuthState: vi.fn() }))

import handler from './callback.js'
import { verifyLinearOAuthState } from '../../../_lib/linear.js'

async function call(method: string, query: Record<string, string>) {
  const res = {
    statusCode: 200, headers: {} as Record<string, string>,
    status(code: number) { this.statusCode = code; return this },
    json() { return this },
    end() { return this },
    setHeader(key: string, value: string) { this.headers[key] = value },
  }
  await (handler as unknown as (req: unknown, res: unknown) => Promise<unknown>)({ method, query, headers: {} }, res)
  return res
}

beforeEach(() => {
  vi.stubEnv('APP_URL', 'https://app.crrt.test')
  vi.stubEnv('MCP_DASHBOARD_URL', undefined)
  vi.mocked(verifyLinearOAuthState).mockReset().mockReturnValue(null)
})
afterEach(() => vi.unstubAllEnvs())

describe('Linear OAuth callback', () => {
  it('only accepts GET', async () => {
    expect((await call('POST', {})).statusCode).toBe(405)
  })

  it('hands the result to the dashboard that started the connection', async () => {
    vi.mocked(verifyLinearOAuthState).mockReturnValue({ returnUrl: 'https://preview.crrt.test/dashboard/connect' } as never)
    const res = await call('GET', { code: 'code', state: 'signed' })
    expect(res.statusCode).toBe(302)
    expect(res.headers.Location).toBe('https://preview.crrt.test/dashboard/connect?provider=linear&connectCode=code&connectState=signed')
  })

  it('returns to the configured dashboard when the state cannot be read', async () => {
    expect((await call('GET', { code: 'code', state: 'old' })).headers.Location)
      .toBe('https://app.crrt.test/dashboard/connect?provider=linear&connectCode=code&connectState=old')
    expect((await call('GET', {})).headers.Location).toBe('https://app.crrt.test/dashboard/connect?provider=linear')
  })
})
