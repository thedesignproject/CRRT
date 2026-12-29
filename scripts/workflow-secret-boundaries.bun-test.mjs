import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function workflow(name) {
  return Bun.YAML.parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8'))
}

test('Chrome Store credentials are available only to protected release, trunk access check, and cancellation jobs', () => {
  const extension = workflow('extension-package')
  const cancellation = workflow('extension-cancel-review')
  const { package: packaging, store } = extension.jobs
  expect(store.environment).toBe('chrome-web-store')
  expect(store.if.replace(/\s+/g, ' ')).toBe("always() && !cancelled() && ((github.event_name == 'workflow_dispatch' && inputs.check_store_access && github.ref == 'refs/heads/trunk') || (github.event_name == 'push' && startsWith(github.ref, 'refs/tags/extension-v') && needs.package.result == 'success'))")
  expect(store.needs).toBe('package')
  const verifyTag = packaging.steps.find(step => step.name === 'Verify extension release tag')
  expect(verifyTag.if).toBe("github.event_name == 'push'")
  expect(verifyTag.run).toContain('python3 scripts/chrome-store.py validate-tag')
  expect(verifyTag.run).toContain('git merge-base --is-ancestor "$GITHUB_SHA" refs/remotes/origin/trunk')
  expect(JSON.stringify(packaging)).not.toContain('CWS_SERVICE_ACCOUNT_KEY')
  expect(cancellation.jobs['cancel-review']).toMatchObject({
    environment: 'chrome-web-store',
    if: "github.ref == 'refs/heads/trunk'",
  })
})

test('visual checks run on every PR without any secret', () => {
  const config = workflow('chromatic')
  const { visual, comment } = config.jobs
  expect(config.on).toEqual({ pull_request: null, push: { branches: ['trunk'] }, workflow_dispatch: null })
  expect(config.permissions).toEqual({ contents: 'read' })
  expect(Object.keys(config.jobs)).toEqual(['visual', 'pr-results', 'comment'])
  expect(JSON.stringify(config)).not.toMatch(/secrets\b/)
  expect(visual.name).toBe('Visual screens')
  const capture = visual.steps.find(step => step.run === 'bun run test:visual')
  expect(capture).toBeDefined()
  for (const blocking of [visual, capture]) {
    expect(blocking).not.toHaveProperty('if')
    expect(blocking).not.toHaveProperty('continue-on-error')
  }
  expect(comment.name).toBe('PR comment')
  expect(comment.if).toBe("always() && !cancelled() && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && github.actor != 'dependabot[bot]'")
  expect(comment.permissions).toEqual({ 'pull-requests': 'write' })
})

test('required PR contexts pass only when the visual checks passed', () => {
  const gate = workflow('chromatic').jobs['pr-results']
  expect(gate).toMatchObject({ name: '${{ matrix.context }}', needs: 'visual', if: "always() && github.event_name == 'pull_request'" })
  expect(gate.permissions).toEqual({})
  expect(gate.strategy).toEqual({ 'fail-fast': false, matrix: { context: ['UI Tests', 'UI Review', 'PR result'] } })
  expect(gate).not.toHaveProperty('continue-on-error')
  expect(gate.steps).toHaveLength(1)
  expect(Object.keys(gate.steps[0])).toEqual(['name', 'env', 'run'])
  expect(gate.steps[0].env.VISUAL_RESULT).toBe('${{ needs.visual.result }}')
  for (const result of ['success', 'failure', 'cancelled', 'skipped', '']) {
    const run = spawnSync('bash', ['-c', gate.steps[0].run], { env: { VISUAL_RESULT: result } })
    expect(run.status).toBe(result === 'success' ? 0 : 1)
  }
})

test('smoke requires a successful push deployment of trunk by this repository', () => {
  const smoke = workflow('smoke')
  expect(smoke.on).toEqual({ workflow_run: { workflows: ['Vercel Deploy'], types: ['completed'], branches: ['trunk'] } })
  expect(smoke.jobs['round-trip']).toMatchObject({
    environment: 'production-smoke',
    if: "github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push' && github.event.workflow_run.head_branch == 'trunk' && github.event.workflow_run.head_repository.full_name == github.repository && github.event.workflow_run.path == '.github/workflows/vercel-deploy.yml'",
  })
})

test.each([['201', 0, '204', 0], ['302', 0, '204', 1], ['201', 0, '401', 1], ['201', 52, '401', 52], ['201', 0, '409 409 204', 0], ['201', 0, Array(10).fill('409').join(' '), 1]])('smoke pins all requests to the production API when POST returns %s, GET exits %i and cleanup returns %s', (postStatus, getExit, deleteStatus, exitCode) => {
  const deletes = deleteStatus.split(' ')
  const step = workflow('smoke').jobs['round-trip'].steps[0]
  const dir = mkdtempSync(join(tmpdir(), 'crrt-smoke-test-'))
  const log = join(dir, 'requests')
  try {
    writeFileSync(join(dir, 'curl'), `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$REQUEST_LOG"
case " $* " in
  *' -X POST '*)
    for arg in "$@"; do
      if [[ "$arg" == *'"body":'* ]]; then printf '%s' "$arg" > "$RUNNER_TEMP/payload"; fi
    done
    printf '%s' "$POST_STATUS" ;;
  *' -X DELETE '*) cut -d' ' -f"$(grep -c -- '-X DELETE' "$REQUEST_LOG")" <<< "$DELETE_STATUS" | tr -d '\\n' ;;
  *) [ "$GET_EXIT" = 0 ] || exit "$GET_EXIT"; cp "$RUNNER_TEMP/payload" "$RUNNER_TEMP/smoke-comments.json"; printf '200' ;;
esac
`, { mode: 0o700 })
    writeFileSync(join(dir, 'sleep'), '#!/usr/bin/env bash\n', { mode: 0o700 })
    const result = spawnSync('bash', ['-c', step.run], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        RUNNER_TEMP: dir,
        REQUEST_LOG: log,
        POST_STATUS: postStatus,
        DELETE_STATUS: deleteStatus,
        GET_EXIT: String(getExit),
        COMMENTS_URL: step.env.COMMENTS_URL,
        DEPLOY_URL: 'https://preview.example.test',
        PROJECT_KEY: 'smoke-fixture',
        CLEANUP_TOKEN: 'fixture-only',
        DEPLOY_SHA: '1234567890',
      },
    })
    expect(result.status, result.stderr).toBe(exitCode)
    expect(result.stdout.match(/(?<=cleanup: )\d+/g)).toEqual(deletes)
    const requests = readFileSync(log, 'utf8').trim().split('\n')
    expect(requests).toHaveLength((postStatus === '201' ? 2 : 1) + deletes.length)
    for (const request of requests) {
      expect(request).toStartWith("-q --proto =https ")
      expect(request).toContain('https://crrt.ai/api/v1/public/comments')
      expect(request).not.toMatch(/(?:--location|-L)(?: |$)|preview\.example\.test|x-vercel-protection-bypass/)
    }
    expect(requests[0]).toContain('-H Origin: https://crrt.ai')
    expect(requests.filter(request => request.includes('x-smoke-cleanup-token'))).toEqual(requests.slice(-deletes.length))
    expect(requests.at(-1)).toContain('-X DELETE')
    expect(JSON.parse(readFileSync(join(dir, 'payload'), 'utf8'))).toMatchObject({
      projectKey: 'smoke-fixture', pageUrl: 'https://crrt.ai/', selector: 'body', body: expect.stringContaining('-1234567'),
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
