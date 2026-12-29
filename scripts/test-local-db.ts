// Runs the database test files that need a database they can empty, one file at a time.
import { existsSync } from 'node:fs'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets.js'

// Most of these files don't check their target themselves.
assertLocalMcpTargets(process.env)
if (process.env.LOCAL_DB_DISPOSABLE !== '1') {
  throw new Error('These tests delete every user and project in the local database. Set LOCAL_DB_DISPOSABLE=1 to run them.')
}

const files = [
  'api/_lib/billing/schema.integration.test.ts',
  'api/_lib/store.github-issue.integration.test.ts',
  'api/_lib/tracker-dispatch-recovery.integration.test.ts',
  'db/appsumo.integration.test.ts',
  'db/cloud-plans.integration.test.ts',
  'db/domain-access-notifications.integration.test.ts',
  'db/legacy-billing-race.integration.test.ts',
  'db/project-privacy.integration.test.ts',
  'db/record-v1.integration.test.ts',
  'db/widget-agent-workflow.integration.test.ts',
  'db/widget-share-review-events.integration.test.ts',
  'db/yearly-billing.integration.test.ts',
]
// Vitest treats these paths as filters, so it would silently skip a renamed file.
const missing = files.filter(file => !existsSync(file))
if (missing.length) throw new Error(`Missing test files: ${missing.join(', ')}`)

const url = process.env.DATABASE_URL
const result = Bun.spawnSync([
  'node_modules/.bin/vitest', 'run',
  // Some files turn Cloud limits on or empty shared tables, so they can't overlap.
  '--no-file-parallelism',
  ...files,
], {
  env: {
    ...process.env,
    APPSUMO_TEST_DATABASE_URL: url,
    BILLING_TEST_DATABASE_URL: url,
    CLOUD_PLANS_TEST_DATABASE_URL: url,
    LEGACY_BILLING_RACE_TEST_DATABASE_URL: url,
    YEARLY_BILLING_TEST_DATABASE_URL: url,
    DOMAIN_ACCESS_DB_TEST: 'true',
    RECORD_TEST_LOCAL: '1',
    WIDGET_AGENT_DB_TEST: 'true',
  },
  stdout: 'inherit',
  stderr: 'inherit',
})
process.exit(result.exitCode ?? 1)
