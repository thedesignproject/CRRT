// The change under work, read from git (Node only; the lens in the browser gets it from shots.mjs, or in Next.js from the layout).
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseDiff } from './core/changes.mjs';

// What changed since `since` (HEAD: the uncommitted work), by file and line, with untracked files as added.
// Whitespace-only edits don't count. Null when nothing changed, outside git, or for an unknown ref.
export function readChanges(since = 'HEAD') {
  if (since === 'none') return null;
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
  try {
    const files = parseDiff(git('diff', '--unified=0', '--no-color', '--no-ext-diff', '--ignore-all-space', '--relative', since, '--'));
    for (const f of git('ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean)) files[f] = { status: 'added' };
    for (const [f, c] of Object.entries(files)) if (c.status === 'modified' && /\.[mc]?[jt]sx?$/.test(f)) { try { c.text = readFileSync(f, 'utf8'); } catch {} }
    return Object.keys(files).length ? { since, files } : null;
  } catch { return null; }
}
