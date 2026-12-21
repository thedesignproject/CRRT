// The change under work, read from git (Node only; the lens in the browser gets it from shots.mjs, or in Next.js from the layout).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseDiff } from './core/changes.mjs';

// What changed since `since` (HEAD: the uncommitted work), by file and line, with untracked files as added.
// Paths are from the repo root, wherever this runs (a monorepo's app outside the lens's package counts too).
// Whitespace-only edits don't count. Null when nothing changed, outside git, or for an unknown ref.
export function readChanges(since = 'HEAD') {
  if (since === 'none') return null;
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
  try {
    const top = git('rev-parse', '--show-toplevel').trim();
    const files = parseDiff(git('-C', top, 'diff', '--unified=0', '--no-color', '--no-ext-diff', '--ignore-all-space', since, '--'));
    for (const f of git('-C', top, 'ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean)) files[f] = { status: 'added' };
    for (const [f, c] of Object.entries(files)) if (c.status === 'modified' && /\.[mc]?[jt]sx?$/.test(f)) { try { c.text = readFileSync(join(top, f), 'utf8'); } catch {} }
    return Object.keys(files).length ? { since, files } : null;
  } catch { return null; }
}

// The same changes with paths under `dir` (an app's root, from the repo root) made relative to it, the way that
// app's dev server names its own files; other paths stay from the repo root, which the server's absolute paths end with.
export function rebase(changes, dir) {
  const prefix = dir.replace(/\/+$/, '');
  if (!changes || !prefix) return changes;
  return { ...changes, files: Object.fromEntries(Object.entries(changes.files).map(([f, c]) => [f.startsWith(`${prefix}/`) ? f.slice(prefix.length + 1) : f, c])) };
}
