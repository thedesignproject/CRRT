// The change under work, read from git (Node only; the lens in the browser gets it from shots.mjs, or in Next.js from the layout).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseDiff } from './core/changes.mjs';

// What changed since `since` (HEAD: the uncommitted work), by file and line, with untracked files as added.
// Paths are from the repo root, wherever this runs (a monorepo's app outside the lens's package counts too).
// Whitespace-only edits don't count. Renames count as a new file (a move into another app is that app's change).
// `keep(path)` picks the files to report, before any file is read. Null when nothing changed, outside git, or for an unknown ref.
export function readChanges(since = 'HEAD', keep = () => true) {
  if (since === 'none') return null;
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
  try {
    const top = git('rev-parse', '--show-toplevel').trim();
    const all = parseDiff(git('-C', top, '-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-renames', '--ignore-all-space', since, '--'));
    for (const f of git('-C', top, 'ls-files', '-z', '--others', '--exclude-standard').split('\0').filter(Boolean)) all[f] = { status: 'added' };
    const files = Object.fromEntries(Object.entries(all).filter(([f]) => keep(f)));
    for (const [f, c] of Object.entries(files)) if (c.status === 'modified' && /\.[mc]?[jt]sx?$/.test(f)) { try { c.text = readFileSync(join(top, f), 'utf8'); } catch {} }
    return Object.keys(files).length ? { since, files } : null;
  } catch { return null; }
}

// The page's files (the lens reads UI), limited to `only`: exact paths, or prefixes ending in /.
export const UI = /\.(tsx|jsx|css)$/;
export const inScope = (f, only) => UI.test(f) && only.some((p) => (p.endsWith('/') || p === '' ? f.startsWith(p) : f === p));

// The same changes with paths under `dir` (an app's root, from the repo root) made relative to it, the way that
// app's dev server names its own files; other paths stay from the repo root, which the server's absolute paths end with.
export function rebase(changes, dir) {
  const prefix = dir.replace(/\/+$/, '');
  if (!changes || !prefix) return changes;
  return { ...changes, files: Object.fromEntries(Object.entries(changes.files).map(([f, c]) => [f.startsWith(`${prefix}/`) ? f.slice(prefix.length + 1) : f, c])) };
}
