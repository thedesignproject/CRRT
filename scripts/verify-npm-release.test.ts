// @vitest-environment node

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const verifier = fileURLToPath(new URL('./verify-npm-release.sh', import.meta.url))
let repository: string

function git(...args: string[]) {
  execFileSync('git', args, { cwd: repository, stdio: 'pipe' })
}

function verify(prefix: string) {
  return spawnSync('bash', [verifier, prefix, './package.json'], {
    cwd: repository,
    encoding: 'utf8',
  })
}

beforeEach(() => {
  repository = mkdtempSync(join(tmpdir(), 'crrt-npm-release-'))
  git('init', '--initial-branch=trunk')
  git('config', 'user.name', 'Release fixture')
  git('config', 'user.email', 'release@example.test')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'tag.gpgsign', 'false')
  git('config', 'core.hooksPath', '/dev/null')
  writeFileSync(join(repository, 'package.json'), '{"version":"1.2.3"}')
  git('add', 'package.json')
  git('commit', '-m', 'Set release version')
})

afterEach(() => rmSync(repository, { recursive: true, force: true }))

describe('npm release tag verification', () => {
  it('accepts a matching lightweight widget tag at HEAD', () => {
    git('tag', 'v1.2.3')
    expect(verify('v').status).toBe(0)
  })

  it('accepts a matching annotated Storybook tag at HEAD', () => {
    git('tag', '-a', 'crrt-storybook-v1.2.3', '-m', 'Storybook release')
    expect(verify('crrt-storybook-v').status).toBe(0)
  })

  it('requires the tag for the selected package version', () => {
    git('tag', 'v1.2.3')
    git('tag', 'crrt-storybook-v1.2.2')
    const result = verify('crrt-storybook-v')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Missing release tag crrt-storybook-v1.2.3')
  })

  it('rejects a matching tag on a different commit', () => {
    git('tag', 'v1.2.3')
    git('commit', '--allow-empty', '-m', 'Advance trunk')
    const result = verify('v')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('must point to the checked-out trunk commit')
  })
})
