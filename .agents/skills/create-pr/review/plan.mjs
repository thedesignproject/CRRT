import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 << 20 }).trimEnd();

// Adapt these rules to the installed project's source roots, routes and UI conventions.
export function visual(path) {
  if (/(^|\/)(?:api|server|tests?|__tests__|__mocks__|e2e|fixtures|docs|coverage|dist|\.github|\.agents|\.claude)\//i.test(path)
      || /\.(?:spec|test|config|server)\.[^.]+$/i.test(path)) return false;
  // Storybook configuration and the development lens loader have no product screen to capture.
  if (/(?:^|\/)DsLensDev\.tsx$/.test(path)
      || (/(?:^|\/)\.storybook\//.test(path) && !/\.stories\.(?:[cm]?[jt]sx?|mdx)$/i.test(path))) return false;
  if (screen.test(path)) return true;
  if (/(?:^|\/)(?:helpers?|utils?|hooks?|types?|services?|lib|data|constants|state|store)\//i.test(path)
      && /\.[jt]sx?$/i.test(path) && !/\/(?:components|ui)\//i.test(path)) return false;
  if (/(?:^|[./-])(?:helpers?|utils?|types?|constants|schema|config|use[A-Z]\w*)\.[jt]sx?$/.test(path)) return false;
  return /\.(?:[jt]sx|vue|svelte|astro|html|css|scss|sass|less|styl|stories\.[cm]?[jt]s|stories\.mdx)$/i.test(path)
    || /(?:^|\/)(?:components|pages|views|screens|routes|ui|styles|theme|tokens)\/.*\.[jt]s$/i.test(path)
    || /(?:^|\/)(?:app\/(?:.*\/)?(?:page|layout|loading|error|not-found)|src\/(?:App|main))\.[jt]s$/.test(path)
    || /(?:^|\/)(?:assets|public|src|app)\/.*\.(?:svg|png|webp|jpe?g|avif|woff2?)$/i.test(path);
}
const screen = /(?:^|\/)(?:app\/(?:.*\/)?page|pages\/(?!_)[^:]+)\.[jt]sx?$|^(?!index\.html$).*\.html$/;
const interaction = /^\+(?!\+\+).*(?:\bon(?:Click|Change|Submit|KeyDown|PointerDown)\b|@click|on:click|<(?:button|select|form|input|dialog|DialogTrigger)\b|addEventListener\(['"]click)/im;

// JS/TS edits that only add, remove or change standalone comments (JSDoc, notes) change no pixels.
// Anything ambiguous counts as UI: a block left open across hunks, code after */, a line starting with *.
// shortcut: comment-looking lines inside JSX text still count as comments; parse the file if that matters.
export function commentOnly(patch) {
  for (const hunk of patch.split(/^@@.*$/m).slice(1)) for (const side of '+-') {
    let open = false;
    for (const raw of hunk.split('\n').filter(l => l[0] === side)) {
      const line = raw.slice(1).trim();
      if (!open && (!line || line.startsWith('//'))) continue;
      if (!open && !line.startsWith('/*')) return false;
      const body = open ? line : line.slice(2), end = body.indexOf('*/');
      if (end === -1) { open = true; continue; }
      if (end !== body.length - 2) return false;
      open = false;
    }
    if (open) return false;
  }
  return true;
}
// A review shows a few screens well, not every file: list the rest with a reason.
export const MAX_SCREENS = 6, MAX_RECORDINGS = 2;

export function comparison(base, head) {
  if (![base, head].every(sha => /^[a-f0-9]{40,64}$/.test(sha))) throw Error('Expected commit hashes');
  const start = git('merge-base', base, head);
  const raw = git('diff', '--raw', '--no-abbrev', '--no-renames', '-z', start, head, '--').split('\0');
  const hash = createHash('sha256');
  const files = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const meta = raw[i], path = raw[i + 1];
    if (!visual(path)) continue;
    const status = meta.at(-1);
    const patch = /\.(?:[jt]sx?|vue|svelte|astro|html|css|scss|sass|less|styl)$/i.test(path) ? git('--literal-pathspecs', 'diff', '--no-ext-diff',
      '--no-textconv', '--no-renames', '-U0', start, head, '--', path) : '';
    if (status === 'M' && /\.[jt]sx?$/i.test(path) && patch && commentOnly(patch)) continue;
    hash.update(meta + '\0' + path + '\0');
    const interactive = status !== 'D' && /\.(?:[jt]sx?|vue|svelte|astro|html)$/i.test(path) && interaction.test(patch);
    files.push({path, status, screen: screen.test(path), interactive});
  }
  return { start, head, files, digest: hash.digest('hex') };
}

// Only data travels in the PR. The agent's local walkthrough never runs in CI.
export function plan(diff, views) {
  if (!Array.isArray(views) || !views.length) throw Error('Evidence markers missing. Run create-pr or pr-evidence to restore the affected screens.');
  const ids = new Set(), covered = new Set();
  const pages = views.map(({id, files, kind = 'changed', interactive, shown = true, reason}) => {
    if (typeof id !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) || ids.has(id)) throw Error('Use unique screen names');
    // Skipping screenshots or a recording is allowed, but the PR says why.
    if ((shown === false || interactive === false) && (typeof reason !== 'string' || !reason.trim() || reason.length > 200))
      throw Error('Give a short reason why ' + id + ' has no ' + (shown === false ? 'screenshots' : 'recording'));
    ids.add(id);
    if (!Array.isArray(files) || !files.length || !['new','removed','changed'].includes(kind)) throw Error('Invalid screen: ' + id);
    const items = files.map(index => {
      if (!Number.isInteger(index) || !diff.files[index]) throw Error('Unknown UI file for ' + id);
      covered.add(index);
      return diff.files[index];
    });
    const screens = items.filter(f => f.screen);
    const before = kind !== 'new', after = kind !== 'removed';
    if (screens.length > 1 || (screens.length && screens.some(f =>
      before !== (f.status !== 'A') || after !== (f.status !== 'D')))) throw Error('Match each route to its own change: ' + id);
    if (!screens.length && ((!before && items.some(f => f.status !== 'A')) || (!after && items.some(f => f.status !== 'D')))) {
      throw Error('Include both states of existing UI: ' + id);
    }
    if (shown === false) return {id, before: false, after: false, interactive: false, reason: reason.trim()};
    return {id, before, after, interactive: after && interactive !== false && (interactive === true || items.some(f => f.interactive)),
      ...(interactive === false && {reason: reason.trim()})};
  });
  if (covered.size !== diff.files.length) throw Error('Include every changed UI file in the walkthrough');
  const screens = pages.filter(p => p.before || p.after);
  if (!screens.length) throw Error('Show at least one screen');
  if (screens.length > MAX_SCREENS) throw Error('Show at most ' + MAX_SCREENS + ' screens. List the rest with shown: false and a reason');
  if (pages.filter(p => p.interactive).length > MAX_RECORDINGS)
    throw Error('Record at most ' + MAX_RECORDINGS + ' interactions. Use interactive: false with a reason for the rest');
  return {pages, digest: diff.digest};
}

export function localPlan(target) {
  if (!target) throw Error('Supply the target branch, for example origin/main');
  return comparison(git('rev-parse', '--verify', '--end-of-options', target + '^{commit}'), git('rev-parse', 'HEAD'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const diff = localPlan(process.argv[2]);
  if (diff.files.length) {
    console.log('Before:', diff.start, 'After:', diff.head);
    console.table(diff.files);
  } else console.log('No UI changes. Skip capture and attachments.');
}
