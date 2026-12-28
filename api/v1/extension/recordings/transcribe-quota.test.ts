import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ rpc: vi.fn(), transcribe: vi.fn() }))
vi.mock('../../../_lib/supabase.js', () => ({ getServiceSupabase: () => ({ rpc: m.rpc }) }))
vi.mock('../../../_lib/recording-transcription.js', async original => ({
  ...await original<typeof import('../../../_lib/recording-transcription.js')>(), transcribeRecordingAudio: m.transcribe,
}))

import handler from './transcribe.js'

const extensionId = 'abcdefghijklmnopabcdefghijklmnop'
const used = new Map<string, number>()

async function transcribe(forwarded: unknown, remoteAddress?: string) {
  const res = {
    statusCode: 200, setHeader() {},
    status(code: number) { this.statusCode = code; return this },
    json() { return this },
  }
  await handler({
    method: 'POST', query: {}, body: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1]), socket: { remoteAddress },
    headers: { origin: `chrome-extension://${extensionId}`, 'content-type': 'application/octet-stream', 'x-forwarded-for': forwarded },
  } as never, res as never)
  return res.statusCode
}

beforeEach(() => {
  used.clear()
  vi.stubEnv('EXTENSION_ALLOWED_IDS', extensionId)
  vi.stubEnv('RECORD_DEMO_TRANSCRIPTION_ENABLED', 'true')
  vi.stubEnv('RECORD_TRANSCRIPTION_CLIENT_REQUESTS_PER_HOUR', '3')
  vi.stubEnv('SHARE_TOKEN_SECRET', 'local-quota-test-secret-long-enough')
  vi.stubEnv('VERCEL', '1')
  vi.stubEnv('VERCEL_ENV', 'production')
  m.transcribe.mockReset().mockResolvedValue({ source: 'deepgram:nova-3', language: 'en', segments: [] })
  m.rpc.mockReset().mockImplementation(async (_name, { p_client, p_client_requests }) => {
    const count = (used.get(p_client) ?? 0) + 1
    used.set(p_client, count)
    return { data: count <= p_client_requests, error: null }
  })
})
afterEach(() => vi.unstubAllEnvs())

it.each([
  ['2001:db8::c000:201', '2001:db8::192.0.2.1', '2001:DB8:0:0:0:0:192.0.2.1', '2001:0db8:0:0:0:0:c000:0201'],
  ['64:ff9b::192.0.2.1', '64:ff9b::c000:201', '64:ff9b:0:0:0:0:192.0.2.1', '0064:FF9B::C000:0201'],
  ['2001:db8:1:2::192.0.2.1', '2001:db8:1:2::c000:201', '2001:DB8:1:2:0:0:192.0.2.1', '2001:0db8:1:2:0:0:c000:0201'],
  ['0:0:0::ffff:192.0.2.1', '192.0.2.1', '::ffff:c000:201', '0:0:0::FFFF:C000:201'],
  ['192.0.2.1', '::ffff:192.0.2.1', '::ffff:c000:201', '0:0:0:0:0:FFFF:192.0.2.1'],
])('counts every spelling of %s against one transcription quota', async (...spellings) => {
  for (const hosted of [true, false]) {
    used.clear()
    m.transcribe.mockClear()
    vi.stubEnv('VERCEL', hosted ? '1' : '')
    const codes: number[] = []
    for (const ip of spellings) codes.push(hosted ? await transcribe(ip, '203.0.113.1') : await transcribe(undefined, ip))
    expect(codes).toEqual([200, 200, 200, 429])
    expect(used.size).toBe(1)
    expect(m.transcribe).toHaveBeenCalledTimes(3)
  }
})

it.each([undefined, ['192.0.2.1'], '192.0.2.1, 192.0.2.2', 'bad', '010.0.0.1', 'fe80::1%en0', '2001:db8::192.0.2.256', '[2001:db8::1]:443', ''])(
  'refuses an unusable hosted address without reserving or transcribing (%j)', async value => {
    expect(await transcribe(value, '203.0.113.1')).toBe(503)
    expect(m.rpc).not.toHaveBeenCalled()
    expect(m.transcribe).not.toHaveBeenCalled()
  },
)

it.each(['development', undefined])('shares the socket quota on Vercel when VERCEL_ENV is %s', async environment => {
  vi.stubEnv('VERCEL_ENV', environment)
  const codes: number[] = []
  for (const last of [1, 2, 3, 4]) codes.push(await transcribe(`198.51.100.${last}`, '127.0.0.1'))
  expect(codes).toEqual([200, 200, 200, 429])
  expect(await transcribe('198.51.100.4', '127.0.0.2')).toBe(200)
  m.rpc.mockClear()
  expect(await transcribe('198.51.100.1')).toBe(503)
  expect(m.rpc).not.toHaveBeenCalled()
})
