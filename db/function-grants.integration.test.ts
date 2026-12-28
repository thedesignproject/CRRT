// @vitest-environment node
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { afterAll, describe, expect, it } from 'vitest'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'
import { backendFunctionGrantsSql } from './schema'

// Functions the client roles may execute. Add one only when a browser client or a row-level rule needs it.
const allowed = ['project_feedback_allowed(text) anon', 'project_feedback_allowed(text) authenticated']

it('ships the backend function grants from the schema source', () => {
  expect(readFileSync('db/migrations/0060_backend_function_grants.sql', 'utf8').trim()).toBe(backendFunctionGrantsSql.trim())
})

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('function grants on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused')
  afterAll(() => sql.end())

  // Trigger functions are left out because they cannot be called directly.
  const clientGrants = async (db: postgres.Sql) => (await db<{ grant: string }[]>`
    select p.oid::regprocedure || ' ' || r.role as grant
    from pg_proc p cross join (values ('anon'), ('authenticated')) r(role)
    where p.pronamespace = 'public'::regnamespace and p.prorettype <> 'trigger'::regtype
      and has_function_privilege(r.role, p.oid, 'EXECUTE')
    order by 1`).map((row) => row.grant)

  it('limits functions to the service role unless listed', async () => {
    // Also fails if the stack was migrated before local:up set the default grants; run local:reset.
    expect(await clientGrants(sql)).toEqual(allowed)
  })

  it('detects a new function that only revokes PUBLIC', async () => {
    const rollback = new Error('rollback')
    await expect(sql.begin(async (tx) => {
      await tx`create function public.grant_probe() returns int language sql security definer as 'select 1'`
      await tx`revoke all on function public.grant_probe() from public`
      expect(await clientGrants(tx)).toEqual(['grant_probe() anon', 'grant_probe() authenticated', ...allowed])
      throw rollback
    })).rejects.toBe(rollback)
  })
})
