// @vitest-environment node
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { routeDefinition, routerSource } from './api-router-source.js'

let directory: string
let router: (req: unknown, res: unknown) => Promise<unknown>

beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'crrt-router-')))
  await mkdir(join(directory, '_lib'))
  await mkdir(join(directory, 'items'))
  await writeFile(join(directory, 'package.json'), '{"type":"module"}')
  await writeFile(join(directory, '_lib/rate-limit.js'), 'export const allowRequest = async (req, res, path) => { req.limited = path; return req.allow }')
  await writeFile(join(directory, 'items/[id].js'), 'export default (req) => `item ${req.query.id}`')
  await writeFile(join(directory, 'router.ts'), routerSource([routeDefinition('api/items/[id].ts')]))
  router = (await import(/* @vite-ignore */ join(directory, 'router.ts'))).default
})
afterAll(() => rm(directory, { recursive: true, force: true }))

it('runs a handler only when the rate limiter allows the request', async () => {
  const request = (allow: boolean) => ({ allow, limited: '', url: '/api/items/a%20b', query: {} })
  const allowed = request(true)
  expect(await router(allowed, {})).toBe('item a b')
  expect(allowed.limited).toBe('/api/items/a%20b')
  expect(await router(request(false), {})).toBeUndefined()
})

it('answers 404 for unknown paths', async () => {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
  await router({ url: '/api/nope', query: {} }, res)
  expect(res.status).toHaveBeenCalledWith(404)
})
