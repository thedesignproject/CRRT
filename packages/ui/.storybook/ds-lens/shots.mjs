#!/usr/bin/env node
// Screenshots stories with the design system lens on, plus a JSON summary.
// Run from the repo (uses its Playwright, which Storybook's test setup installs)
// against a running `storybook dev`:
//
//   node .storybook/ds-lens/shots.mjs [--url http://localhost:<port>] [--out ds-lens-shots]
//        [--width 1280] [--height 800] [--panel collapsed|open|hidden] [--all] [--json] [story-id ...]
//
// --url defaults to the port in the repo's `storybook` script (-p), else 6006, and the
// Storybook found there must be this repo's (its story files must exist here).
// Without story ids it shoots every page pattern (stories tagged page-pattern; else titled Patterns/*);
// --all shoots every story. A library component's own story is checked for colours and text only.
// --json is for agents: no screenshots, one JSON line per page on stdout with its score, the count to
// fix and the same prompt the panel's "Copy fixes for an agent" gives.
// PLAYWRIGHT_EXECUTABLE_PATH points it at an installed Chromium when Playwright's own isn't downloaded.
//
// App pages (app.js enabled in the app's dev mode):
// In Git Bash on Windows, prefix the command with MSYS_NO_PATHCONV=1 so / stays a route.
//   node .storybook/ds-lens/shots.mjs --app http://localhost:5173 --out ds-lens-shots / /invoices /settings
//   [--app-root apps/web]  (the app's folder from the repo root, in a monorepo whose app isn't where this runs)
//   [--only apps/web/ --only packages/ui/src/x.tsx]  (the changed files that count: folders ending in /, or exact paths; default: the app's folder)
//   [--storage-state signed-in.json]  (a Playwright storage state, for pages behind a login: sign in
//   once with a short script that ends in `await context.storageState({ path: 'signed-in.json' })`) The panel is collapsed by default so
// it covers little of the page. summary.json in --out is merged, not replaced, across runs. Each page
// with problems also gets <shot>.prompt.md: the panel's "copy for agent" prompt.
// App pages also get an accessibility pass with axe-core (WCAG 2.1 A/AA) when the repo has it: its
// findings count toward "to fix" and are listed at the end of the prompt.
// New or already there: in a git repo, problems are split into those from the current change (uncommitted
// work, or everything since --since <ref>) and those already on the page before it (the app shell, untouched
// lines). Only the change's count toward "to fix" and the exit code; the others are listed apart in the
// prompt and dimmed in the panel. --since none turns the split off. With no changes it isn't made.
// Exit 1 if any shot has issues.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { changeOf } from './core/changes.mjs';
import { readChanges, rebase, inScope } from './git-changes.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i === -1 ? fallback : args.splice(i, 2)[1]; };
const scriptPort = (() => { try { return /(?:-p|--port)[ =](\d+)/.exec(JSON.parse(readFileSync('package.json', 'utf8')).scripts?.storybook || '')?.[1]; } catch { return null; } })();
const url = opt('url', `http://localhost:${scriptPort || 6006}`).replace(/\/$/, '');
const out = opt('out', 'ds-lens-shots');
const width = Number(opt('width', 1280));
const height = Number(opt('height', 800));
const panel = opt('panel', 'collapsed');
const app = opt('app', null)?.replace(/\/$/, '');
const storageState = opt('storage-state', undefined);
const since = opt('since', 'HEAD');
// The app's root from the repo root (its dev server names its own files from there); default: the folder this runs in.
const appRoot = opt('app-root', null) ?? (() => { try { return relative(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(), process.cwd()).split('\\').join('/'); } catch { return ''; } })();
// Only the app's UI files go to the page, read after filtering: the rest of the repo's diff has no business in a browser.
// --only (repeatable): a path from the repo root, or a folder ending in /; default: the app's root.
const only = [];
for (let v; (v = opt('only', null)) != null;) only.push(v);
if (!only.length) only.push(appRoot ? `${appRoot}/` : '');
const flag = (name) => { const i = args.indexOf(`--${name}`); if (i !== -1) args.splice(i, 1); return i !== -1; };
const all = flag('all');
const json = flag('json');
if (!['collapsed', 'open', 'hidden'].includes(panel)) { console.error('ds-lens: --panel must be collapsed, open or hidden'); process.exit(2); }
let ids = args.filter((a) => !a.startsWith('--'));

const changes = rebase(readChanges(since, (f) => inScope(f, only)), appRoot);

let chromium;
try { ({ chromium } = createRequire(join(process.cwd(), 'package.json'))('playwright')); }
catch { console.error('ds-lens: Playwright isn\'t installed in this repo, so the lens can\'t open the pages. Add it as a dev dependency (npm i -D -E playwright, or the repo\'s package manager), then `npx playwright install chromium`.'); process.exit(2); }
const NO_CHROMIUM = "ds-lens: Playwright's Chromium isn't installed on this machine, so the lens can't open the pages. Install it with `npx playwright install chromium` (a one-time download into the user's Playwright cache, not the repo; on Linux, `npx playwright install --with-deps chromium` also adds the system libraries it needs), or set PLAYWRIGHT_EXECUTABLE_PATH to an installed Chrome.";
// --check-browser: only whether a browser can be started (exit 0, or 2 with how to get one), for ds-gate.
if (flag('check-browser')) {
  if (!existsSync(process.env.PLAYWRIGHT_EXECUTABLE_PATH || chromium.executablePath())) { console.error(NO_CHROMIUM); process.exit(2); }
  process.exit(0);
}
// axe-core for app pages (Storybook runs its own through the a11y addon's story tests).
const axeSource = (() => { try { return readFileSync(createRequire(join(process.cwd(), 'package.json')).resolve('axe-core/axe.min.js'), 'utf8'); } catch { return null; } })();
if (app && !axeSource) console.error('ds-lens: axe-core not found in this repo, so pages get no accessibility check (npm i -D -E axe-core)');

// WCAG A/AA violations on the page, leaving out the lens's own UI and Next's dev indicator.
async function accessibility() {
  if (!axeSource) return [];
  await page.addScriptTag({ content: axeSource });
  // The lens's outlines sit over the page, so axe can't see text backgrounds through them: hide its UI
  // while axe runs, then put it back.
  const { violations } = await page.evaluate(async () => {
    const lens = [...document.querySelectorAll('#ds-lens, [data-ds-lens]')].map((el) => [el, el.style.display]);
    lens.forEach(([el]) => { el.style.display = 'none'; });
    try {
      const result = await window.axe.run({ exclude: [['nextjs-portal']] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
      // Each element's own text (or label), to find it by: axe's selectors are often generated ids.
      for (const v of result.violations) for (const n of v.nodes) {
        let el = null;
        try { el = typeof n.target[0] === 'string' ? document.querySelector(n.target[0]) : null; } catch {}
        n.text = (el?.getAttribute('aria-label') || el?.textContent || el?.getAttribute('placeholder') || el?.getAttribute('name') || el?.getAttribute('src') || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        n.loc = el ? window.__dsLensLocate?.(el) ?? null : null; // where the page wrote it, to tell new from already there
        // A contrast failure is the change's when the change wrote one of its colour classes (not when it only edited the element).
        if (n.loc && v.id === 'color-contrast') { const cls = String(el.className?.baseVal ?? el.className ?? '').split(/\s+/).filter((c) => /^(?:[\w-]+:)*(?:text|bg)-/.test(c)); if (cls.length) n.loc = { ...n.loc, evidence: cls }; }
      }
      // axe accepts a placeholder as a field's name, but it vanishes as soon as someone types (WCAG 3.3.2).
      const named = (el) => el.getAttribute('aria-label')?.trim() || el.getAttribute('aria-labelledby') || el.title || el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`));
      const placeholderOnly = [...document.querySelectorAll('input[placeholder], textarea[placeholder]')]
        .filter((el) => !/^(hidden|submit|button|reset|image|checkbox|radio)$/i.test(el.type) && el.checkVisibility() && !named(el) && !el.closest('#ds-lens, [data-ds-lens], nextjs-portal'));
      if (placeholderOnly.length) result.violations.push({ id: 'placeholder-only-label', impact: 'serious', help: 'Form fields need a label, not only a placeholder', nodes: placeholderOnly.map((el) => ({ target: [el.id ? `#${CSS.escape(el.id)}` : el.tagName.toLowerCase()], html: el.outerHTML, text: el.placeholder, loc: window.__dsLensLocate?.(el) ?? null, failureSummary: 'The placeholder is its only name and disappears when someone types: give it a visible label (the library\'s label or field component), or aria-label when the design has none.' })) });
      return result;
    }
    finally { lens.forEach(([el, display]) => { el.style.display = display; }); }
  });
  // The rule's one-line help says what to fix; a node's own message only adds facts where it has them
  // (contrast ratios). axe's longer summaries list every way a check can pass, which reads as noise.
  // Each rule splits into the change's elements and those already there (an element with no known source counts as new).
  return violations.flatMap((v) => {
    const node = (n) => ({ target: n.target.join(' '), text: n.text, tag: /^<(\w+)/.exec(n.html)?.[1] ?? '', detail: v.id === 'color-contrast' ? n.any?.[0]?.message ?? '' : v.id === 'placeholder-only-label' ? n.failureSummary : '', change: changeOf(n.loc, changes) });
    const nodes = v.nodes.map(node);
    return [...new Set(nodes.map((n) => n.change))].map((change) => {
      const mine = nodes.filter((n) => n.change === change);
      return { rule: v.id, impact: v.impact, help: v.help, url: v.helpUrl, elements: mine.length, change, examples: mine.slice(0, 3).map(({ target, text, tag, detail }) => ({ target, text, tag, detail })) };
    });
  });
}
const a11yList = (found) => found.map((v) => `- **${v.help}** (${v.rule}, ${v.elements} element${v.elements > 1 ? 's' : ''}${v.url ? `, ${v.url}` : ''})${v.examples.map((e) => `\n  - ${e.text ? `"${e.text}" ` : ''}(\`<${e.tag}>\` at \`${e.target}\`)${e.detail ? `: ${e.detail}` : ''}`).join('')}`).join('\n');
const a11yOldPrompt = (found) => found.length ? `\n\n## Accessibility problems already there before this change\n\nNot part of this task (elements the change didn't touch). Leave them unless the user asks, and mention them in your summary.\n\n${a11yList(found)}` : '';
const a11yPrompt = (found) => found.length ? `\n\n## Accessibility (axe, WCAG 2.1 AA)\n\nFix these in the screen's code. A contrast failure between two theme colours is fixed in the theme's tokens, even when it shows inside a library component. Never edit a library component's code: skip a finding inside one that the theme can't fix, and say so.\n\n${a11yList(found)}` : '';

const index = app ? { entries: {} } : await fetch(`${url}/index.json`).then((r) => r.json()).catch(() => null);
if (!index) { console.error(`ds-lens: no Storybook at ${url} (start it with storybook dev, or pass --url)`); process.exit(2); }
// Another project's Storybook may be on that port: its story files won't exist here.
const entries = Object.values(index.entries);
const sample = entries.find((e) => e.importPath)?.importPath;
if (sample && !existsSync(join(process.cwd(), sample))) {
  console.error(`ds-lens: the Storybook at ${url} isn't this repo's (${sample} not found here). Pass --url with this repo's port.`);
  process.exit(2);
}
if (app && !ids.length) ids = ['/'];
const stories = entries.filter((e) => e.type === 'story' && !/walkthrough/i.test(e.id));
if (!ids.length && all) ids = stories.map((e) => e.id);
if (!ids.length) ids = stories.filter((e) => e.tags?.includes('page-pattern')).map((e) => e.id);
if (!ids.length) ids = stories.filter((e) => /^Patterns\//.test(e.title)).map((e) => e.id);
if (!json) mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined }).catch((e) => {
  // Playwright is in the repo but its browser isn't on this machine: say how to get it, not a stack trace.
  console.error(/Executable doesn't exist|npx playwright install/.test(e.message) ? NO_CHROMIUM : `ds-lens: the browser didn't start: ${e.message.split('\n')[0]}`);
  process.exit(2);
});
const page = await browser.newPage({ viewport: { width, height }, storageState });
// The lens reads its panel preferences from localStorage.
// The change goes on the page before it loads, so the lens splits its findings in the panel and the prompt too.
// Only on the page under test (the top frame of its origin), not embeds or other sites it loads.
if (changes) await page.addInitScript(([c, origin]) => { if (window.top === window && location.origin === origin) window.__dsLensChanges = c; }, [changes, new URL(app || url).origin]);
await page.addInitScript((p) => {
  try { localStorage.setItem('ds-lens', JSON.stringify(p === 'hidden' ? { panel: 'hidden' } : { collapsed: p === 'collapsed' })); } catch {}
}, panel);
const summaryPath = join(out, 'summary.json');
const results = existsSync(summaryPath) ? JSON.parse(readFileSync(summaryPath, 'utf8')) : {};
let failed = false;
for (const id of ids) {
  const target = app ? `${app}${id.startsWith('/') ? id : `/${id}`}` : `${url}/iframe.html?id=${encodeURIComponent(id)}&viewMode=story&globals=dsLens:on`;
  // The flag goes in the query, before any #hash route.
  await page.goto(app ? (() => { const u = new URL(target); u.searchParams.set('dsLens', 'on'); return u.href; })() : target);
  try {
    await page.waitForSelector('#ds-lens[data-ready="true"]', { state: 'attached', timeout: 60000 });
  } catch {
    // A story that threw shows Storybook's error display instead of the story.
    const crash = app ? null : await page.evaluate(() => { const e = document.querySelector('.sb-errordisplay, #error-message'); return e && getComputedStyle(e).display !== 'none' && e.textContent.trim() ? (e.querySelector('h1')?.textContent || e.textContent).trim().split('\n')[0].slice(0, 200) : null; }).catch(() => null);
    if (crash) { console.error(`${id}: the story failed to render: ${crash}`); failed = true; continue; }
    // Mounted but not ready means it is still loading the component list or source maps.
    const mounted = await page.evaluate(() => !!document.getElementById('ds-lens')).catch(() => false);
    console.error(`${id}: ${mounted ? 'the lens started but wasn\'t ready after 60 s (the components manifest or source maps loaded too slowly)' : `the lens didn't start (${app ? 'is enableDsLens() called in the app\'s dev entry? Does the page need a login?' : 'is withDsLens in .storybook/preview?'})`}`);
    failed = true;
    continue;
  }
  // Let the page finish loading (data, a sign-in loader) and the lens rescan before reading.
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const report = await page.evaluate(() => window.__dsLensReport);
  if (!app && report.status === 'no-react') {
    const crash = await page.evaluate(() => { const e = document.querySelector('.sb-errordisplay, #error-message'); return e && e.textContent.trim() ? (e.querySelector('h1')?.textContent || e.textContent).trim().split('\n')[0].slice(0, 200) : null; }).catch(() => null);
    if (crash) report.status = `render error: ${crash}`;
  }
  const file = app ? `app${id.replace(/[^\w-]+/g, '-').replace(/-+$/, '') || '-root'}` : id;
  // The same prompt the panel's copy button gives, for handing these problems to a coding agent.
  const prompt = await page.evaluate(() => window.__dsLensAgentPrompt?.());
  // An app page with no library parts is usually an error or loading screen (a real API call with no
  // backend): fail it rather than pass "nothing to measure".
  if (app && report.status === 'ok' && report.coverage == null) report.status = 'empty: no library parts on this page (an error or loading screen? run the app with dev:mock)';
  const found = app ? await accessibility() : [];
  const a11y = found.filter((v) => v.change !== 'existing'), a11yOld = found.filter((v) => v.change === 'existing');
  const a11yCount = a11y.reduce((sum, v) => sum + v.elements, 0);
  const before = (report.existingToFix ?? 0) + a11yOld.reduce((sum, v) => sum + v.elements, 0);
  results[id] = found.length ? { ...report, a11y: found } : report;
  const n = (report.elementsToFix ?? 0) + a11yCount;
  const fullPrompt = n ? (report.elementsToFix ? prompt : `Fix the accessibility problems axe found on this page; the design system lens found nothing else to fix in this change.\n\nPage: ${page.url().replace(/[?&]dsLens=on/, '')}`) + a11yPrompt(a11y) + a11yOldPrompt(a11yOld) : null;
  if (n || report.status !== 'ok') failed = true;
  if (json) {
    console.log(JSON.stringify({ page: id, url: page.url(), status: report.status, subject: report.subject, score: report.coverage, toFix: n, alreadyThere: changes ? before : undefined, parts: report.parts, a11y: app ? a11yCount : undefined, prompt: fullPrompt }));
    continue;
  }
  await page.screenshot({ path: join(out, `${file}.png`), fullPage: true });
  if (fullPrompt) writeFileSync(join(out, `${file}.prompt.md`), fullPrompt + '\n');
  const score = report.subject === 'component' ? `component story, ${n} colour or text problem(s)`
    : report.coverage == null ? 'nothing to measure (no library parts or problems on this page)' : `${report.coverage}% library, ${n} element(s) to fix`;
  const old = changes && before ? `; ${before} already there before this change` : '';
  console.log(`${id}: ${report.status === 'ok' ? score : report.status}${a11y.length ? ` (accessibility: ${a11y.map((v) => `${v.rule} ×${v.elements}`).join(', ')})` : ''}${old}${report.matchedBy ? ` [by ${report.matchedBy}]` : ''}`);
}
await browser.close();
if (!json) writeFileSync(summaryPath, JSON.stringify(results, null, 2));
process.exit(failed ? 1 : 0);
