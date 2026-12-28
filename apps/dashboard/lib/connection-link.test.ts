import { afterEach, expect, it, vi } from 'vitest'
import { connectRecoveryDestination, heldConnection, readConnectionLink, takeConnection } from './connection-link'

const link = (provider = 'linear') => `?${new URLSearchParams({ provider, connectCode: 'one-time', connectState: 'signed' })}`
afterEach(() => { window.history.replaceState(null, '', '/'); readConnectionLink() })

it('clears the address before anything else on the page can read it, and gives the result out once', async () => {
  window.history.replaceState({ from: link() }, '', `/connect${link()}`)
  vi.resetModules()
  const fresh = await import('./connection-link')
  expect(window.location.href).toBe(`${window.location.origin}/connect`)
  expect(window.history.state).toBeNull()
  const grant = { provider: 'linear', code: 'one-time', state: 'signed' }
  expect(fresh.heldConnection()).toEqual(grant)
  expect(fresh.takeConnection()).toEqual(grant)
  expect(fresh.heldConnection()).toBeNull()
  expect(fresh.takeConnection()).toBeNull()
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/one-time|signed/)
})

it.each(['', '?provider=github', '?provider=github&connectCode=c', link('other')])('clears an unusable link and holds nothing %#', (search) => {
  window.history.replaceState(null, '', `/connect${search}`)
  readConnectionLink()
  expect(window.location.search).toBe('')
  expect(heldConnection()).toBeNull()
})

it('leaves other pages alone', () => {
  window.history.replaceState(null, '', `/documents${link()}`)
  readConnectionLink()
  expect(window.location.search).toBe(link())
  expect(takeConnection()).toBeNull()
})

it('returns to the connect page after a password reset, and nowhere else', () => {
  expect(connectRecoveryDestination('?continue=%2Fconnect')).toBe('/connect')
  for (const search of ['', '?continue=%2Fconnect%3FconnectCode%3Dx', '?continue=https%3A%2F%2Fsite.test%2Fconnect']) {
    expect(connectRecoveryDestination(search)).toBeNull()
  }
})
