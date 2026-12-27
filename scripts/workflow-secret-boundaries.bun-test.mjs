import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function workflow(name) {
  return Bun.YAML.parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8'))
}

const trunkCloud = "github.ref == 'refs/heads/trunk' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch')"

test('Chrome Store credentials are available only to protected release, trunk access check, and cancellation jobs', () => {
  const extension = workflow('extension-package')
  const cancellation = workflow('extension-cancel-review')
  const { package: packaging, store } = extension.jobs
  expect(store.environment).toBe('chrome-web-store')
  expect(store.if.replace(/\s+/g, ' ')).toBe("always() && !cancelled() && ((github.event_name == 'workflow_dispatch' && inputs.check_store_access && github.ref == 'refs/heads/trunk') || (github.event_name == 'push' && startsWith(github.ref, 'refs/tags/extension-v') && needs.package.result == 'success'))")
  expect(store.needs).toBe('package')
  expect(packaging.steps.find(step => step.name === 'Verify extension release tag').run).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/trunk')
  expect(JSON.stringify(packaging)).not.toContain('CWS_SERVICE_ACCOUNT_KEY')
  expect(cancellation.jobs['cancel-review']).toMatchObject({
    environment: 'chrome-web-store',
    if: "github.ref == 'refs/heads/trunk'",
  })
})

test('Chromatic keeps PR checks local and requires the protected trunk environment for cloud uploads', () => {
  const { visual, cloud, comment } = workflow('chromatic').jobs
  expect(cloud).toMatchObject({ environment: 'chromatic-cloud', if: trunkCloud, needs: 'visual' })
  expect(visual.steps.find(step => step.with?.name === 'chromatic-trunk-captures').if).toBe(trunkCloud)
  expect(cloud.steps.find(step => step.with?.name === 'chromatic-trunk-captures').with.path).toBe('artifacts/chromatic-simple/captures/')
  expect(cloud.steps.find(step => step.with?.ref).with.ref).toBe('${{ github.sha }}')
  expect(JSON.stringify({ visual, comment })).not.toContain('CHROMATIC_PROJECT_TOKEN')
  expect(comment).toMatchObject({
    name: 'PR comment',
    if: "always() && !cancelled() && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && github.actor != 'dependabot[bot]'",
    permissions: { 'pull-requests': 'write' },
  })
  expect(comment.permissions).not.toHaveProperty('statuses')
  expect(comment.steps[0].with.script).not.toContain('createCommitStatus')
})

const prFixtures = [
  { label: 'same-repository', event: 'pull_request', repo: 'example/project', actor: 'contributor' },
  { label: 'fork', event: 'pull_request', repo: 'contributor/project', actor: 'contributor' },
  { label: 'Dependabot', event: 'pull_request', repo: 'example/project', actor: 'dependabot[bot]' },
]

test.each(prFixtures)('required visual results propagate on $label PRs', fixture => {
  const config = workflow('chromatic')
  const gate = config.jobs['pr-results']
  expect(config.on).toHaveProperty(fixture.event)
  expect(gate.if).toBe(`always() && github.event_name == '${fixture.event}'`)
  expect(gate.if).not.toContain('github.actor')
  expect(gate.if).not.toContain('github.repository')
  expect(gate).toMatchObject({ name: '${{ matrix.context }}', needs: 'visual', permissions: {} })
  expect(gate.strategy.matrix.context).toEqual(['UI Tests', 'UI Review', 'PR result'])
  expect(gate.steps[0].env.VISUAL_RESULT).toBe('${{ needs.visual.result }}')
  for (const result of ['success', 'failure', 'cancelled', 'skipped']) {
    const run = spawnSync('bash', ['-c', gate.steps[0].run], {
      encoding: 'utf8',
      env: { VISUAL_RESULT: result, GITHUB_EVENT_NAME: fixture.event, GITHUB_REPOSITORY: 'example/project', GITHUB_HEAD_REPOSITORY: fixture.repo, GITHUB_ACTOR: fixture.actor },
    })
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

test.each(['201', '302'])('smoke pins all requests to the production API when POST returns %s', postStatus => {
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
  *' -X DELETE '*) printf '204' ;;
  *) cp "$RUNNER_TEMP/payload" "$RUNNER_TEMP/smoke-comments.json"; printf '200' ;;
esac
`, { mode: 0o700 })
    const result = spawnSync('bash', ['-c', step.run], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        RUNNER_TEMP: dir,
        REQUEST_LOG: log,
        POST_STATUS: postStatus,
        COMMENTS_URL: step.env.COMMENTS_URL,
        DEPLOY_URL: 'https://preview.example.test',
        PROJECT_KEY: 'smoke-fixture',
        CLEANUP_TOKEN: 'fixture-only',
        DEPLOY_SHA: '1234567890',
      },
    })
    expect(result.status, result.stderr).toBe(postStatus === '201' ? 0 : 1)
    const requests = readFileSync(log, 'utf8').trim().split('\n')
    expect(requests).toHaveLength(postStatus === '201' ? 3 : 2)
    for (const request of requests) {
      expect(request).toStartWith("-q --proto =https ")
      expect(request).toContain('https://crrt.ai/api/v1/public/comments')
      expect(request).not.toMatch(/(?:--location|-L)(?: |$)|preview\.example\.test|x-vercel-protection-bypass/)
    }
    expect(requests.filter(request => request.includes('x-smoke-cleanup-token'))).toEqual([requests.at(-1)])
    expect(requests.at(-1)).toContain('-X DELETE')
    expect(JSON.parse(readFileSync(join(dir, 'payload'), 'utf8'))).toMatchObject({
      projectKey: 'smoke-fixture', pageUrl: 'https://crrt.ai/', selector: 'body', body: expect.stringContaining('-1234567'),
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
