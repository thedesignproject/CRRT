#!/usr/bin/env node
// ds-gate: a Stop hook for Claude Code and Codex. When the agent says it's done, it checks the UI the
// change wrote and, if the change brought design-system problems, sends the agent back to fix them.
//
//   Claude Code (.claude/settings.json) and Codex (.codex/hooks.json), with the path to this file:
//   { "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "node <path>/gate.mjs", "timeout": 300 }] }],
//                "SessionStart": [{ "hooks": [{ "type": "command", "command": "node <path>/gate.mjs --session-start", "timeout": 30 }] }] } }
// (SessionStart, Next.js apps: starts the dev server detached if it isn't running, so it's warm by the check.)
//
// Both agents pass the same stdin ({ session_id, stop_hook_active, ... }) and read the same answer:
// nothing to let the agent finish, { "decision": "block", "reason": <the fix prompt> } to send it back.
//
// 1. No change to .tsx/.jsx/.css files (uncommitted work and new files), or the same change already
//    passed: it stops here, so replies that touch no UI cost one `git diff`.
// 2. The repo's `ds-audit` script on the changed files, keeping only findings on changed lines.
// 3. The lens with its accessibility pass, on the app pages the change touched: on a Next.js app, through
//    the dev server already running for that script (left running); otherwise it starts the app's dev
//    server (dev:mock when mock mode is set up, else dev) on a free port and stops it afterwards.
// Only problems from the change count; ones already there are left alone. If the agent is sent back and
// changes nothing, it chose to leave them (saying why), and may finish; after 3 rounds in a row it may too. It never blocks on its own failure (no git, the server didn't
// start): it lets the agent finish and says why.
// DS_GATE_SINCE=<ref> compares with a branch or commit instead of the uncommitted work.
// Monorepo with several apps: apps.json next to this file says which app each changed file belongs to, and
// each app's component list, ds-audit and dev scripts and pages; a change to two apps checks both.
import { readFileSync, writeFileSync, existsSync, readdirSync, openSync } from 'node:fs';
import { join, dirname, resolve, relative, sep, delimiter } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { changeOf } from './core/changes.mjs';
import { readChanges, UI } from './git-changes.mjs';

const MAX_ROUNDS = 3;
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..'); // the app: this file lives in <app>/.storybook/ds-lens or <app>/dev/ds-lens
let input = {};
const say = (o) => { if (o) console.log(JSON.stringify(o)); process.exit(0); };
const pass = (note) => say(note && { systemMessage: `ds-gate: ${note}` });
const pkg = (() => { try { return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); } catch { return {}; } })();
const posix = (p) => p.split(sep).join('/');
// Changed files are named from the repo root.
const top = (() => { try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return root; } })();
const lensDir = posix(relative(top, here));
const fromTop = (f) => join(top, f);
const fromRoot = (f) => posix(relative(root, fromTop(f)));

// The apps this checks: apps.json, else this package as the one app.
export function loadApps(dir = here, pkgRoot = posix(relative(top, root))) {
  try { return JSON.parse(readFileSync(join(dir, 'apps.json'), 'utf8')).apps; } catch {}
  return [{ name: 'app', root: pkgRoot, files: [pkgRoot ? `${pkgRoot}/` : ''], components: 'components.json', audit: 'ds-audit', dev: ['dev:mock', 'dev'].find((s) => pkg.scripts?.[s]), route: '/' }];
}
// Changed files by app (the longest matching prefix): [[app, files], ...] for the apps the change touched.
export function byApp(files, apps) {
  const groups = new Map();
  for (const f of files) {
    let best = null, len = -1;
    for (const app of apps) for (const p of app.files) if (f.startsWith(p) && p.length > len) { best = app; len = p.length; }
    if (best) groups.set(best, [...(groups.get(best) || []), f]);
  }
  return [...groups];
}
// shots.mjs's arguments for one app's lens run, or null when its change has no UI file (.ts alone changes no page
// the lens can tell apart: with nothing to compare, every problem already there would count as new). The page gets
// exactly this app's files (byApp's grouping), each its own --only.
export function shotsArgs(app, files, url, since, routes) {
  const ui = files.filter((f) => UI.test(f));
  return ui.length ? ['--json', '--app', url, '--app-root', app.root, ...ui.flatMap((f) => ['--only', f]), '--since', since, ...routes] : null;
}

// The pages to look at for an app's changed files: { routes, skipped }.
export function appRoutes(app, files) {
  const routes = new Set(), skipped = new Set();
  for (const f of files) {
    const rule = (app.routes || []).find((r) => f.startsWith(r.files));
    const route = rule ? rule.route : app.route ?? '/';
    if (route == null) skipped.add(f); else routes.add(route);
  }
  return { routes: [...routes], skipped: [...skipped] };
}

// A package.json script run the way the package manager would: in the platform's shell (sh, or cmd on
// Windows), with node_modules/.bin on the path. Windows spells the variable Path.
const win = process.platform === 'win32';
const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
const env = { ...process.env, [pathKey]: `${join(root, 'node_modules', '.bin')}${delimiter}${process.env[pathKey]}` };
const quote = (a) => (/^[\w./:@=-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);
// The script's own text runs in sh with the arguments as "$@", so a changed file's name is never shell syntax.
// shortcut: Windows (cmd has no "$@") still quotes them into one string; use a Node runner there if names misbehave.
const runScript = (name, args, opts) => (win ? execSync([pkg.scripts[name], ...args.map(quote)].join(' '), opts) : execFileSync('sh', ['-c', `${pkg.scripts[name]} "$@"`, name, ...args], opts));
// Source files the checks read (types-only files aren't UI).
const CODE = /\.(tsx|jsx|ts|mts|js|mjs|css)$/;
const isCode = (f) => CODE.test(f) && !/\.d\.m?ts$/.test(f);

async function main() {
  const changes = readChanges(process.env.DS_GATE_SINCE || 'HEAD', (f) => isCode(f) && !f.startsWith(`${lensDir}/`));
  const apps = byApp(Object.keys(changes?.files || {}), loadApps());
  const ui = apps.flatMap(([, files]) => files);
  if (!ui.length) return pass();

  const statePath = resolve(execFileSync('git', ['rev-parse', '--git-path', 'ds-gate.json'], { encoding: 'utf8' }).trim());
  const state = (() => { try { return JSON.parse(readFileSync(statePath, 'utf8')); } catch { return {}; } })();
  const hash = createHash('sha1').update(JSON.stringify(ui.map((f) => [f, changes.files[f], changes.files[f].status === 'added' && existsSync(fromTop(f)) ? readFileSync(fromTop(f), 'utf8') : '']))).digest('hex');
  if (state.passed === hash) return pass();
  // Sent back and changed nothing: the agent chose to leave what's left (and said why), so it may finish.
  if (input.stop_hook_active && state.blocked === hash) { writeFileSync(statePath, JSON.stringify({ ...state, passed: hash, rounds: 0 })); return pass('the agent was sent back and changed nothing, so it may finish with the problems it left (its summary should say why).'); }
  const save = (s) => writeFileSync(statePath, JSON.stringify({ ...state, ...s }));

  const problems = [], notes = [], setup = [];
  const many = apps.length > 1;
  for (const [app, files] of apps) {
    const audited = auditChange(app, files, changes, notes);
    if (audited.length) problems.push(`## ds-audit${many ? ` (${app.name})` : ''} (${audited.length})\n\n${audited.join('\n')}`);
  }
  for (const [app, files] of apps) if (files.some((f) => UI.test(f))) problems.push(...(await lensChange(app, files, notes, setup, many)));
  // The lens can't run on this machine yet (no Chromium): ask the agent once to set it up, then check again.
  if (setup.length && state.setup !== hash) {
    save({ setup: hash });
    return say({ decision: 'block', reason: `The design system check couldn't look at the pages you changed: ${setup.join(' ')} Do that (it's a one-time setup on this machine), then finish again so the check can run. If you can't (no network, or the user doesn't want it), say so in your summary and finish.` });
  }
  if (setup.length) notes.push(`The lens didn't run: ${setup.join(' ')}`);

  if (!problems.length) { save({ passed: hash, rounds: 0 }); return pass(notes.length ? notes.join(' ') : null); }
  // Rounds count the times in a row this hook sent the agent back (stop_hook_active: it was).
  const rounds = (input.stop_hook_active ? state.rounds || 0 : 0) + 1;
  if (rounds > MAX_ROUNDS) {
    save({ passed: hash, rounds: 0 });
    return pass(`still ${problems.length} group(s) of design-system problems after ${MAX_ROUNDS} rounds; letting the agent finish. Left:\n\n${problems.join('\n\n')}`);
  }
  save({ rounds, blocked: hash });
  say({
    decision: 'block',
    reason: [
      `Design system check (round ${rounds} of ${MAX_ROUNDS}): your change has problems to fix before you finish. Only problems from your change are listed; ones already there aren't.`,
      'If a finding is wrong (a heuristic misfire, a fix that would make the page worse, or no library component fits), leave it and say why in your summary; for ds-audit, you can accept it in place with `// ds-audit-ignore-next-line <rule>: <reason>`. If you change nothing, this check lets you finish. Never game a finding (deleting the element, forcing an ill-fitting component, picking a token that means something else).',
      ...problems,
      ...(notes.length ? [`Notes: ${notes.join(' ')}`] : []),
    ].join('\n\n'),
  });
}

// ds-audit's findings on the change's lines (a new file counts whole), with the app's own ds-audit script.
function auditChange(app, ui, changes, notes) {
  // The library's own files (folders of the app's component list) keep their code: ds-audit is for screens and stories.
  const lib = (() => { try { return new Set(Object.values(JSON.parse(readFileSync(join(here, app.components), 'utf8')).components || {}).map((c) => c.file && dirname(c.file)).filter(Boolean)); } catch { return new Set(); } })();
  // .ts files too: a re-export can import the other app's library.
  const files = ui.filter((f) => !f.endsWith('.css') && existsSync(fromTop(f)) && (/\.stories\.[jt]sx$/.test(f) || !lib.has(dirname(f))));
  if (!files.length) return [];
  if (!pkg.scripts?.[app.audit]) { notes.push(`No ${app.audit} script in package.json, so the static check was skipped.`); return []; }
  let out;
  try { out = runScript(app.audit, ['--report-only', ...files.map(fromRoot)], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); }
  catch (e) { notes.push(`${app.audit} failed (${(e.stderr || e.message || '').toString().trim().split('\n')[0]}).`); return []; }
  const report = JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).pop() || '{}');
  const what = { handRolled: (f) => `<${f.tag}> by hand: use ${f.use}`, unknownComponents: (f) => `<${f.name}> isn't a library component`, tokenViolations: (f) => `raw value ${f.value}: use a theme token (add one to the theme if none fits)`, placeholders: (f) => `placeholder text "${f.text}"`, restrictedImports: (f) => `imports ${f.value}: the ${app.name} uses its own library (AGENTS.md says which)`, unlabelledIcons: (f) => `icon-only <${f.tag}> without a name: add aria-label`, ignoreWithoutReason: () => 'ds-audit-ignore without a reason' };
  return Object.entries(what).flatMap(([key, text]) => (report[key] || [])
    .map((f) => ({ ...f, file: posix(relative(top, resolve(root, f.file))) }))
    // Evidence is a value the change may have written (a hex, an import): a tag or component name would match any added line that uses it.
    .filter((f) => changeOf({ file: f.file, line: f.line, evidence: [f.value].filter(Boolean) }, changes) === 'new')
    .map((f) => `- ${f.file}:${f.line} ${text(f)}`));
}

// Next.js app-router routes the change reaches: changed pages, and pages importing a changed file.
// shortcut: one import level and static routes only ([id] pages are skipped); map deeper through the import graph if components shared by many pages slip through.
export function routesFor(ui, dir = '.') {
  const pages = [];
  const walk = (d) => { for (const e of readdirSync(join(dir, d), { withFileTypes: true })) { const p = `${d}/${e.name}`; if (e.isDirectory() && e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p); else if (/^page\.[jt]sx$/.test(e.name)) pages.push(p); } };
  for (const d of ['app', 'src/app']) if (existsSync(join(dir, d))) walk(d);
  const stems = ui.map((f) => f.replace(/\.[^.]+$/, '').replace(/\/index$/, '').split('/').pop());
  const routes = new Set(), skipped = [];
  for (const p of pages) {
    const text = readFileSync(join(dir, p), 'utf8');
    if (!ui.includes(p) && !stems.some((s) => new RegExp(`from\\s+['"][^'"]*/${s}['"]`).test(text))) continue;
    const route = `/${p.replace(/^(src\/)?app\/?/, '').replace(/\/?page\.[jt]sx$/, '').split('/').filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@')).join('/')}`;
    if (route.includes('[')) skipped.push(route); else routes.add(route);
  }
  return { routes: [...routes], skipped, next: pages.length > 0 };
}

// Next's build folder for a dev script: next.config's distDir, a string or `process.env.X || "fallback"`,
// with the script's own variables (`NEXT_DIST_DIR=.next-mock next dev`) applied.
// shortcut: reads the config's text, not the evaluated config; load it through Next if a repo computes distDir another way.
export function buildDir(scriptText = '', configText = '', env = {}) {
  const vars = { ...env, ...Object.fromEntries([...scriptText.matchAll(/(?:^|\s)([A-Z_][A-Z0-9_]*)=(\S+)/g)].map((m) => [m[1], m[2]])) };
  const fromEnv = /distDir\s*:\s*process\.env\.(\w+)(?:\s*(?:\|\||\?\?)\s*(['"`])([^'"`]*)\2)?/.exec(configText);
  if (fromEnv) return vars[fromEnv[1]] || fromEnv[3] || '.next';
  return /distDir\s*:\s*(['"`])([^'"`]+)\1/.exec(configText)?.[2] || '.next';
}

// The URL of this project's running `next dev` for that script, from the lock file Next keeps in its build
// folder while it runs ({ pid, appUrl, ... }). The folder is the project's own, so another project's server is
// never picked up.
function runningNext(dev) {
  const config = ['ts', 'mjs', 'js', 'cjs', 'mts'].map((e) => `next.config.${e}`).find((f) => existsSync(f));
  const dist = buildDir(pkg.scripts[dev], config ? readFileSync(config, 'utf8') : '', process.env);
  try { const { pid, appUrl } = JSON.parse(readFileSync(join(dist, 'dev', 'lock'), 'utf8')); process.kill(pid, 0); return appUrl; } catch { return null; }
}

const nextApp = !!(pkg.dependencies?.next || pkg.devDependencies?.next);
// The command that starts a dev script on a port. In a Next.js app, only a plain `next dev` (env vars and flags
// allowed, no pre-script), with its own port flag replaced: a custom server, a monorepo runner or a chained
// command could start more than the app or listen elsewhere, so those are left to the user (the checks still
// find a server they start, through Next's lock file). null: don't start it.
export function devCommand(scriptText, port, { next = false, pre = false } = {}) {
  if (!next) return `${scriptText} --port ${port}`;
  if (pre || !/^\s*(?:[A-Z_][A-Z0-9_]*=\S+\s+)*next\s+dev(?:\s+[^&|;<>]*)?$/.test(scriptText)) return null;
  return `${scriptText.replace(/\s(?:-p|--port)(?:[ =]\d+)/g, '').trim()} --port ${port}`;
}
const startCommand = (dev, port) => devCommand(pkg.scripts[dev], port, { next: nextApp, pre: !!pkg.scripts[`pre${dev}`] });

const freePort = () => new Promise((ok) => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const up = (u) => fetch(u).then(() => true, () => false);

// Start the dev script on a free port, owned by this process: { url, log, stop, server }. null: not a script we start.
// Stopping it stops what it started and nothing else: its own process group, or on Windows (no groups) its process tree.
async function startOwn(dev, name) {
  const port = await freePort();
  const cmd = startCommand(dev, port);
  if (!cmd) return null;
  const log = join(tmpdir(), `${name}-${port}.log`);
  const server = spawn(cmd, { shell: true, env, detached: !win, windowsHide: true, stdio: ['ignore', openSync(log, 'w'), openSync(log, 'a')] });
  const stop = () => { try { if (win) execFileSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(-server.pid, 'SIGTERM'); } catch {} };
  process.on('exit', stop);
  return { url: `http://localhost:${port}`, log, stop, server };
}
// true once it answers; false when it exits or isn't up after 2 minutes.
async function answers({ url, server }) {
  for (let t = Date.now(); Date.now() - t < 120000; await sleep(500)) {
    if (server.exitCode != null) return false;
    if (await up(url)) return true;
  }
  return false;
}

// shots.mjs with these arguments: { code, out, err }.
const run = (args) => new Promise((ok) => {
  const p = spawn(process.execPath, [join(here, 'shots.mjs'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { err += d; });
  p.on('close', (code) => ok({ code, out, err }));
});

async function lensChange(app, changed, notes, setup, many) {
  if (!existsSync(join(here, 'shots.mjs'))) return [];
  const ui = changed.filter((f) => UI.test(f));
  // Next.js: the app-router pages the change reaches; otherwise apps.json's routes.
  const { routes, skipped, next } = nextApp ? routesFor(ui.map(fromRoot)) : { ...appRoutes(app, ui), next: false };
  if (skipped.length) notes.push(`Pages with route parameters aren't checked (${skipped.join(', ')}): check them with shots.mjs yourself.`);
  if (!routes.length) return [];
  const dev = app.dev && pkg.scripts?.[app.dev] ? app.dev : null;
  if (!dev) { notes.push(`No dev script for the ${app.name}, so its lens check was skipped.`); return []; }
  // shots.mjs's exit 2 is a setup problem: one it can say how to fix (Playwright or its Chromium missing) goes to the agent.
  const setupProblem = (err) => {
    const why = err.trim().split('\n').filter((l) => l.startsWith('ds-lens:')).join(' ') || err.trim().split('\n')[0];
    if (/npx playwright install|npm i -D/.test(why)) setup.push(why.replace(/^ds-lens: /, ''));
    else notes.push(`The lens couldn't run: ${why}`);
    return [];
  };
  // Before starting a server: no browser means no lens.
  const browser = await run(['--check-browser']);
  if (browser.code === 2) return setupProblem(browser.err);
  // A Next.js dev server already running for this script (the user's, or the session's still starting up):
  // use it, and leave it running.
  let url = null, stop = () => {};
  for (let t = Date.now(), running; next && (running = runningNext(dev)) && Date.now() - t < 120000; await sleep(500)) if (await up(running)) { url = running; break; }
  try {
    if (!url) {
      const own = await startOwn(dev, `ds-gate-${app.name}`);
      if (!own) { notes.push(`The \`${dev}\` script isn't a plain \`next dev\`, so the check doesn't start it and the lens was skipped: start the app's dev server the way you normally do and the check will use it.`); return []; }
      ({ url, stop } = own);
      if (!await answers(own)) { notes.push(`The dev server didn't come up within 2 minutes (${own.log}), so the lens check was skipped.`); return []; }
    }
    const shot = await run(shotsArgs(app, ui, url, process.env.DS_GATE_SINCE || 'HEAD', routes));
    if (shot.code === 2) return setupProblem(shot.err);
    if (shot.err.trim()) notes.push(shot.err.trim().split('\n').join(' '));
    return shot.out.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).filter((r) => r.toFix > 0 && r.prompt).map((r) => `## Lens${many ? ` (${app.name})` : ''}: ${r.page} (${r.toFix} to fix)\n\n${r.prompt}`);
  } finally { stop(); }
}

// Run as a script (Windows may spell the drive letter differently in the two paths).
// SessionStart hook (--session-start), Next.js apps only: make sure the app's dev server is running, started
// detached so nothing waits on it, and tell the agent where it is. It stays running for the user, and the check
// at the end reuses it instead of waiting for Next's cold start.
async function sessionStart() {
  const dev = ['dev:mock', 'dev'].find((s) => pkg.scripts?.[s]);
  if (!dev || !nextApp) return say();
  let url = runningNext(dev), state = 'is running at';
  if (!url) {
    const port = await freePort();
    if (!startCommand(dev, port)) return say();
    const log = join(tmpdir(), `ds-dev-${port}.log`);
    const cmd = startCommand(dev, port);
    // Windows: a detached process has no console, so `next dev` under it would open a visible one. Instead a
    // detached node starts the shell windowless (windowsHide with no inherited stdio) and stays up as the tree's root.
    if (win) spawn(process.execPath, ['-e', "require('child_process').spawn(process.argv[1], { shell: true, windowsHide: true, stdio: 'ignore' })", `${cmd} > "${log}" 2>&1`], { env, detached: true, windowsHide: true, stdio: 'ignore' }).unref();
    else spawn(cmd, { shell: true, env, detached: true, windowsHide: true, stdio: ['ignore', openSync(log, 'w'), openSync(log, 'a')] }).unref();
    url = `http://localhost:${port}`;
    state = `is starting for this session (it answers once Next has compiled; log: ${log}) at`;
  }
  say({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: `This Next.js app's dev server (\`${dev}\`) ${state} ${url}. Use it to look at pages. Don't start another one, and leave it running for the user.` } });
}

// For the installing agent (--check-session-start): add the SessionStart hook only when this prints "ok". It starts
// the dev server the way the hook would, checks the home page answers without a server error and that Next's lock
// is where the checks look for it, then stops it. Exit 0 ok, 1 skip (with why).
async function checkSessionStart() {
  const dev = ['dev:mock', 'dev'].find((s) => pkg.scripts?.[s]);
  if (!nextApp) return 'not a Next.js app';
  if (!dev) return 'no `dev` or `dev:mock` script';
  if (runningNext(dev)) return `a \`${dev}\` server is already running, so starting one can't be checked: stop it and run this again`;
  const own = await startOwn(dev, 'ds-check');
  if (!own) return `the \`${dev}\` script isn't a plain \`next dev\` (or it has a \`pre${dev}\` script)`;
  try {
    if (!await answers(own)) return `the dev server didn't come up within 2 minutes (log: ${own.log})`;
    const res = await fetch(own.url).catch(() => null);
    if (!res || res.status >= 500) return `the home page answered ${res?.status ?? 'nothing'} (log: ${own.log})`;
    if (!runningNext(dev)) return `Next's lock file isn't where the checks look for it, so they couldn't find the server`;
    return null;
  } finally { own.stop(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase()) {
  process.chdir(root);
  if (process.argv.includes('--check-session-start')) checkSessionStart().then((why) => {
    console.log(why ? `skip: ${why}. Leave the SessionStart hook out.` : 'ok: the dev server starts on its own and answers. Add the SessionStart hook.');
    process.exit(why ? 1 : 0);
  }, (e) => { console.log(`skip: the check failed (${e.message}). Leave the SessionStart hook out.`); process.exit(1); });
  else if (process.argv.includes('--session-start')) sessionStart().catch(() => say());
  else {
    // Only Stop consumes hook input. Installer probes may inherit a pipe that never closes.
    try { input = process.stdin.isTTY ? {} : JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch {}
    main().catch((e) => pass(`the check failed (${e.message}), so it didn't hold the agent back.`));
  }
}
