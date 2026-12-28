import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStorybookPairing, getStorybookIntegration } from './api'

const code = 'AB_-'.repeat(10) + 'CD0'

afterEach(() => vi.unstubAllGlobals())

describe('Storybook integration API', () => {
  it('loads the encoded project connections without caching', async () => {
    const payload = { connections: [] }
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getStorybookIntegration('/api', 'session', 'project/key')).resolves.toEqual({ state: 'not_connected' })
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/storybook/connections?projectKey=project%2Fkey', {
      cache: 'no-store',
      headers: { Authorization: 'Bearer session' },
    })
  })

  it('treats a malformed connection collection as empty', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ connections: null }), { status: 200 }),
    ))

    await expect(getStorybookIntegration('/api', 'session', 'demo')).resolves.toEqual({ state: 'not_connected' })
  })

  it('prefers an active claimed connection over newer abandoned attempts', async () => {
    const payload = {
      connections: [
        { id: 'waiting', project_key: 'demo', created_by: 'owner', expires_at: '2099-01-01T00:00:00.000Z', claimed_at: null, revoked_at: null },
        { id: 'connected', project_key: 'demo', created_by: 'owner', expires_at: '2026-10-15T00:00:00.000Z', claimed_at: '2026-10-15T00:01:00.000Z', revoked_at: null },
      ],
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 })))

    await expect(getStorybookIntegration('/api', 'session', 'demo')).resolves.toEqual({
      state: 'connected',
      connectionId: 'connected',
      connectedAt: '2026-10-15T00:01:00.000Z',
    })
  })

  it('maps expired and unrecoverable pairing attempts without exposing a secret', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ connections: [
        { id: 'expired', project_key: 'demo', created_by: 'owner', expires_at: '2000-01-01T00:00:00.000Z', claimed_at: null, revoked_at: null },
      ] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ connections: [
        { id: 'waiting', project_key: 'demo', created_by: 'owner', expires_at: '2099-01-01T00:00:00.000Z', claimed_at: null, revoked_at: null },
      ] }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getStorybookIntegration('/api', 'session', 'demo')).resolves.toMatchObject({
      state: 'expired',
      connectionId: 'expired',
    })
    await expect(getStorybookIntegration('/api', 'session', 'demo')).resolves.toEqual({
      state: 'not_connected',
      message: 'Generate a fresh command to continue. Pairing codes are never stored by CRRT.',
    })
  })

  it('creates a short-lived pairing with session authorization', async () => {
    const payload = {
      code,
      expiresAt: '2026-10-14T19:00:00.000Z',
      connectionId: 'connection-1',
    }
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(createStorybookPairing('/api', 'session', 'project/key')).resolves.toEqual({
      state: 'waiting',
      command: `npx @thedesignproject/crrt-storybook connect --code ${code}`,
      expiresAt: payload.expiresAt,
      connectionId: payload.connectionId,
    })
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/storybook/pairings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer session' },
      body: JSON.stringify({ projectKey: 'project/key' }),
    })
  })

  it.each([...'AEIMQUYcgkosw048'])('accepts a pairing code ending in %s', async (last) => {
    const validCode = code.slice(0, -1) + last
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: validCode }), { status: 201 })))

    await expect(createStorybookPairing('/api', 'session', 'project')).resolves.toMatchObject({
      command: `npx @thedesignproject/crrt-storybook connect --code ${validCode}`,
    })
  })

  it.each([
    { label: 'empty response', payload: null },
    { label: 'missing code', payload: {} },
    { label: 'number', payload: { code: 123 } },
    { label: 'array', payload: { code: [code] } },
    { label: 'truncated code', payload: { code: code.slice(1) } },
    { label: '44-character code', payload: { code: `A${code}` } },
    { label: 'text before a valid code', payload: { code: `code ${code}` } },
    { label: 'impossible last character', payload: { code: `${code.slice(0, -1)}B` } },
    { label: 'extra whitespace', payload: { code: `${code} ` } },
    { label: 'trailing newline', payload: { code: `${code}\n` } },
    { label: 'shell punctuation within 43 characters', payload: { code: `${code.slice(1)};` } },
    { label: 'embedded whitespace within 43 characters', payload: { code: `${code.slice(1)} ` } },
    { label: 'option-like prefix', payload: { code: `--${code.slice(2)}` } },
  ])('rejects a pairing response with $label before constructing a command', async ({ payload }) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 201 })))

    await expect(createStorybookPairing('/api', 'session', 'project'))
      .rejects.toThrow('CRRT returned an unusable Storybook pairing code. Generate a new command.')
  })
})
