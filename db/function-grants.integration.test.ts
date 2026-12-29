// @vitest-environment node
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { afterAll, describe, expect, it } from 'vitest'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'
import { backendFunctionGrantsCheckSql, backendFunctionGrantsSql, projectEmailGrantsSql } from './schema'

// Functions the client roles may execute. Add one only when a browser client or a row-level rule needs it.
const required = ['project_feedback_allowed(text) authenticated']
// Some databases also have this grant. Either way is fine.
const optional = ['project_feedback_allowed(text) anon']

it('ships the grants from the schema source', () => {
  for (const [file, source] of [
    ['0060_backend_function_grants', backendFunctionGrantsSql],
    ['0061_backend_function_grants_check', backendFunctionGrantsCheckSql],
    ['0072_project_email_grants', projectEmailGrantsSql],
  ]) expect(readFileSync(`db/migrations/${file}.sql`, 'utf8').trim()).toBe(source.trim())
})

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('function and table grants on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused', { onnotice: () => {} })
  const rollback = new Error('rollback')
  afterAll(() => sql.end())

  // Trigger functions are left out because they cannot be called directly.
  const clientGrants = async (db: postgres.ISql) => (await db<{ grant: string }[]>`
    select p.oid::regprocedure || ' ' || r.role as grant
    from pg_proc p cross join (values ('anon'), ('authenticated')) r(role)
    where p.pronamespace = 'public'::regnamespace and p.prorettype <> 'trigger'::regtype
      and has_function_privilege(r.role, p.oid, 'EXECUTE')
    order by 1`).map((row) => row.grant)

  it('limits functions to the service role unless listed', async () => {
    expect((await clientGrants(sql)).filter((grant) => !optional.includes(grant))).toEqual(required)
  })

  it('limits the invite and limiter tables to the service role', async () => {
    const tableGrants = async (db: postgres.ISql) => (await db<{ grant: string }[]>`
      select t.name || ' ' || r.role || ' ' || count(*) as grant
      from (values ('project_invites'), ('mcp_limits')) t(name) cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
        cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(privilege)
      where has_table_privilege(r.role, 'public.' || t.name, p.privilege)
      group by t.name, r.role order by 1`).map((row) => row.grant)
    const limited = ['mcp_limits service_role 7', 'project_invites service_role 7']
    expect(await tableGrants(sql)).toEqual(limited)

    await expect(sql.begin(async (tx) => {
      await tx`grant all on table public.project_invites, public.mcp_limits to anon, authenticated`
      await tx`grant select (email) on table public.project_invites to anon`
      expect(await tableGrants(tx)).toHaveLength(6)
      await tx.unsafe(projectEmailGrantsSql)
      expect(await tableGrants(tx)).toEqual(limited)
      expect(await tx`select has_any_column_privilege('anon', 'public.project_invites', 'SELECT') as allowed`).toEqual([{ allowed: false }])
      throw rollback
    })).rejects.toBe(rollback)
  })

  it('detects a new function that only revokes PUBLIC', async () => {
    await expect(sql.begin(async (tx) => {
      const before = await clientGrants(tx)
      await tx`alter default privileges in schema public grant execute on functions to anon, authenticated`
      await tx`create function public.grant_probe() returns int language sql security definer as 'select 1'`
      await tx`revoke all on function public.grant_probe() from public`
      expect((await clientGrants(tx)).filter((grant) => !before.includes(grant)))
        .toEqual(['grant_probe() anon', 'grant_probe() authenticated'])
      throw rollback
    })).rejects.toBe(rollback)
  })

  it('stops the migration when another role owns a function', async () => {
    await expect(sql.begin(async (tx) => {
      await tx`create role grant_probe_owner`
      // Name the role: Supabase's Postgres crashes on current_user here.
      await tx`grant grant_probe_owner to postgres with inherit false, set true`
      await tx`grant create on schema public to grant_probe_owner`
      await tx`grant execute on function public.admin_user_project_counts() to public`
      await tx`alter function public.admin_user_project_counts() owner to grant_probe_owner`
      await tx.unsafe(backendFunctionGrantsSql)
      await tx.unsafe(backendFunctionGrantsCheckSql)
    })).rejects.toThrow(/admin_user_project_counts\(\) owned by grant_probe_owner: anon can execute; .*authenticated can execute; .*public can execute\. As the owner/)
  })

  it('stops the migration when the service role cannot execute a function', async () => {
    await expect(sql.begin(async (tx) => {
      await tx`revoke execute on function public.update_comment_review_status(uuid, text, text) from service_role`
      await tx.unsafe(backendFunctionGrantsCheckSql)
    })).rejects.toThrow('update_comment_review_status(uuid,text,text) owned by postgres: service_role cannot execute.')
  })

  it('accepts missing roles and functions', async () => {
    await expect(sql.begin(async (tx) => {
      // Stand in for absent names; the real roles are shared by the whole local stack.
      const absent = [backendFunctionGrantsSql, backendFunctionGrantsCheckSql].map((source) => source
        .replaceAll(/'(anon|authenticated|service_role)'/g, "'absent_$1'").replaceAll("'public.admin_", "'public.absent_"))
      for (const source of absent) await tx.unsafe(source)
      throw rollback
    })).rejects.toBe(rollback)
  })
})
