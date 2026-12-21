#!/usr/bin/env node
// ds-audit: zero-dependency design-system audit for JSX/TSX screens and stories.
//
//   node scripts/ds-audit.mjs [--manifest <path|url>] [--components A,B] [--report-only]
//        [--warn rule,...] [--forbid-import <path,...>] [--baseline <file> | --write-baseline <file> | --prune-baseline <file>] <files or dirs...>
//
// Prints one line of JSON: dsComponents, handRolled, unknownComponents,
// tokenViolations, placeholders, dsShare, suppressed. Exits 1 when any violation is found
// (0 with --report-only), 2 on usage errors.
//
// Rules: hand-rolled, unknown-component, raw-value (hex, colour functions, arbitrary and palette
// Tailwind values), placeholder, restricted-import (and ignore-without-reason).
// --forbid-import packages/ui,@crrt/ui flags imports of those paths or packages (and anything under them), by
// specifier or, for a relative import, by the repo-relative file it reaches: in a monorepo, which library a
// screen may use. shortcut: aliases count only as written (@widget/design-system); list each alias a repo has.
// --warn reports the listed rules without failing on them.
//
// Existing code (a baseline, like ESLint's bulk suppressions): --write-baseline records today's
// findings as counts per file, rule and value. --baseline then fails only on findings beyond
// those counts, and also when a recorded finding is gone, until --prune-baseline shrinks the file:
// the baseline can only get smaller.
//
// One finding can be accepted in place, with a reason, on the line before it:
//   // ds-audit-ignore-next-line raw-value: brand gradient approved by design
//   {/* ds-audit-ignore-next-line hand-rolled, raw-value: third-party embed */}
// Ignores are listed in "suppressed"; one without a reason is itself a finding.
//
// The component list comes from --components, --manifest (a Storybook
// /manifests/components.json, a JSON array of names, or a URL to either), or
// storybook-static/manifests/components.json when it exists.
// shortcut: regex scan, not a JSX parser; upgrade to an AST walk if false positives become a problem.
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, realpathSync } from 'node:fs';
import { join, extname, relative, sep, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SOURCE_EXT = new Set(['.jsx', '.tsx', '.js', '.ts', '.mjs']);
const DEFAULT_MANIFEST = 'storybook-static/manifests/components.json';

// Raw elements that should be a library component when the library has one.
const EQUIVALENTS = {
  button: ['Button', 'IconButton'],
  input: ['Input', 'TextField', 'TextInput', 'Checkbox', 'Radio', 'Switch'],
  select: ['Select', 'Combobox', 'Dropdown', 'DropdownMenu'],
  table: ['Table', 'DataTable', 'DataGrid', 'Grid'],
  textarea: ['Textarea', 'TextArea'],
  dialog: ['Dialog', 'Modal', 'AlertDialog'],
};

const PLACEHOLDERS = [
  /\b(?:lorem|ipsum)\b/i,
  /\b(?:TODO|FIXME|TBD|XXX)\b/,
  /\b(?:comment|item|row|user|title|name|test|label|option|card|column) \d+\b/i,
  /\b(?:John|Jane) Doe\b/i,
  /\bplaceholder text\b/i,
  /\basdf\b/i,
];

const TOKEN_PATTERNS = [
  /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g, // hex colours
  /\b(?:rgba?|hsla?)\(/g, // colour functions
  /(?<![\w-])[a-z][\w-]*-\[[^\]\s]+\](?!:)/g, // Tailwind arbitrary values, not arbitrary variants like data-[state=open]:
  // Tailwind palette colours (text-green-700, hover:bg-slate-50/80, border-white), in className or any string (a status map).
  /(?<![\w-])(?:text|bg|border(?:-[xytrbl])?|ring|ring-offset|fill|stroke|from|to|via|outline|decoration|divide|placeholder|accent|caret|shadow)-(?:(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}|black|white)(?:\/\d+)?(?![\w-])/g,
];

// "#232434" after an id-like key (orderId: '#232434') or a word like "Order #" is a number, not a colour.
const ID_KEY = /\b\w*(?:id|order|ref|number|num|no|sku|code|invoice|ticket|issue)\w*['"]?\s*[:=]\s*\{?\s*['"`]$/i;
const ID_WORD = /\b(?:order|invoice|ticket|issue|po|pr|no|ref|case|item)\.?\s*$/i;
export const notAColour = (before) => ID_KEY.test(before) || ID_WORD.test(before);

export const RULES = { handRolled: 'hand-rolled', unknownComponents: 'unknown-component', tokenViolations: 'raw-value', placeholders: 'placeholder', restrictedImports: 'restricted-import', unlabelledIcons: 'icon-button-label' };
const valueOf = (f) => f.tag ?? f.name ?? f.value ?? f.text;

export function parseArgs(argv) {
  const opts = { files: [], components: null, manifest: null, reportOnly: false, warn: [], forbid: [], baseline: null, baselineMode: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--report-only') opts.reportOnly = true;
    else if (a === '--components') opts.components = (argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--manifest') opts.manifest = argv[++i];
    else if (a === '--forbid-import') opts.forbid.push(...(argv[++i] ?? '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean));
    else if (a === '--warn') opts.warn = (argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (['--baseline', '--write-baseline', '--prune-baseline'].includes(a)) {
      if (opts.baselineMode) throw new Error('use only one of --baseline, --write-baseline, --prune-baseline');
      opts.baselineMode = a.slice(2);
      opts.baseline = argv[++i];
      if (!opts.baseline || opts.baseline.startsWith('--')) throw new Error(`${a} needs a file`);
    }
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else opts.files.push(a);
  }
  return opts;
}

// Collects component names from a Storybook components manifest (unstable
// schema: entries keyed by id or listed in an array) or a plain array of names.
export function namesFromManifest(json) {
  const names = new Set();
  const add = (entry) => {
    if (typeof entry === 'string') return names.add(entry);
    if (!entry || typeof entry !== 'object') return;
    for (const n of [entry.name, entry.reactDocgen?.displayName, entry.reactDocgen?.exportName]) {
      if (typeof n === 'string' && /^[A-Z]/.test(n)) names.add(n);
    }
    const subs = entry.subcomponents;
    if (subs) for (const [key, sub] of Object.entries(subs)) { add(sub); if (/^[A-Z]/.test(key)) names.add(key); }
  };
  const list = Array.isArray(json) ? json : json?.components ?? json?.entries ?? {};
  // Screen stories a repo keeps in the manifest (Screens/…, ids screens-…) aren't library components.
  const pairs = Array.isArray(list) ? list.map((e) => [e?.id, e]) : Object.entries(list);
  for (const [id, entry] of pairs) if (!/^screens?-/.test(entry?.id || id || '')) add(entry);
  return names;
}

async function loadComponents(opts) {
  if (opts.components) return new Set(opts.components);
  const source = opts.manifest ?? (existsSync(DEFAULT_MANIFEST) ? DEFAULT_MANIFEST : null);
  if (!source) return null;
  const text = /^https?:\/\//.test(source)
    ? await fetch(source).then((r) => { if (!r.ok) throw new Error(`manifest ${source}: HTTP ${r.status}`); return r.text(); })
    : readFileSync(source, 'utf8');
  return namesFromManifest(JSON.parse(text));
}

function collectFiles(paths) {
  const out = [];
  const walk = (p) => {
    const st = statSync(p);
    if (st.isDirectory()) {
      // Build output isn't source (a local apps/x/dist would also differ from CI's clean checkout).
      for (const name of readdirSync(p)) if (!/^(node_modules|dist|build|coverage|storybook-static.*|\..*)$/.test(name)) walk(join(p, name));
    } else if (SOURCE_EXT.has(extname(p))) out.push(p);
  };
  for (const p of paths) walk(p);
  return out;
}

// Blanks out comments (keeping newlines so line numbers survive), respecting strings.
export function stripComments(src) {
  let out = '';
  let quote = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      out += c;
      if (c === '\\') { out += src[++i] ?? ''; continue; }
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c; out += c;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop - 1;
    } else if (c === '/' && src[i + 1] === '/' && src[i - 1] !== ':') {
      const end = src.indexOf('\n', i);
      const stop = end === -1 ? src.length : end;
      out += ' '.repeat(stop - i);
      i = stop - 1;
    } else out += c;
  }
  return out;
}

const lineOf = (src, index) => src.slice(0, index).split('\n').length;

// The repo root, for repo-relative import targets (the folder itself outside git).
const repoRoot = () => { try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return process.cwd(); } };
const under = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

// `forbid`: paths from the repo root or package names; `root`: the repo root (`file` is relative to the cwd).
export function auditSource(src, file, components, { forbid = [], root = process.cwd() } = {}) {
  const code = stripComments(src);
  const known = components ?? new Set();
  const lower = new Map([...known].map((n) => [n.toLowerCase(), n]));
  const result = { dsComponents: {}, handRolled: [], unknownComponents: [], tokenViolations: [], placeholders: [], restrictedImports: [], unlabelledIcons: [], dsUses: 0, intrinsic: 0 };

  // Static, side-effect and dynamic imports, and re-exports. The specifier stays the finding's value, so a baseline matches it.
  // A backtick specifier counts when it's static (no ${…}).
  if (forbid.length) for (const m of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"`])([^'"`]+)\1/g)) {
    const spec = m[2];
    if (spec.includes('${')) continue;
    const target = spec.startsWith('.') ? relative(root, resolve(dirname(file), spec.split('?')[0])).split(sep).join('/') : spec;
    if (forbid.some((p) => under(spec, p) || under(target, p))) result.restrictedImports.push({ rule: 'restricted-import', file, line: lineOf(code, m.index), value: spec });
  }

  const imported = new Set();
  for (const m of code.matchAll(/import\s+(?:type\s+)?([^'";]+?)\s+from\s+['"][^'"]+['"]/g)) {
    for (const part of m[1].replace(/[{}]/g, ',').split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop().replace(/^\*\s*/, '').trim();
      if (name) imported.add(name);
    }
  }
  const local = new Set();
  for (const m of code.matchAll(/\b(?:function|class|const|let|var)\s+([A-Z]\w*)/g)) local.add(m[1]);

  // `<` after the name is a generic component (`<Table<Row> …`). A .ts file can't hold JSX: anything
  // JSX-like there is a code string (a docs snippet), not UI.
  for (const m of (/\.ts$/.test(file) ? '' : code).matchAll(/(?<![\w$)\]])<([A-Za-z][\w.]*)(?=[\s/><])/g)) {
    const tag = m[1];
    const line = lineOf(code, m.index);
    if (/^[a-z]/.test(tag) && !tag.includes('.')) {
      result.intrinsic++;
      const use = (EQUIVALENTS[tag] ?? []).map((n) => lower.get(n.toLowerCase())).find(Boolean);
      if (use) result.handRolled.push({ rule: 'hand-rolled', file, line, tag, use });
      continue;
    }
    const root = tag.split('.')[0];
    if (known.has(tag) || known.has(root)) {
      result.dsComponents[tag] = (result.dsComponents[tag] ?? 0) + 1;
      result.dsUses++;
    } else if (!local.has(root) && !imported.has(root) && root !== 'React' && root !== 'Story') { // Story: a decorator's argument
      result.unknownComponents.push({ rule: 'unknown-component', file, line, name: tag });
    }
  }

  // An icon-only button has no visible name: it needs aria-label, aria-labelledby or sr-only text.
  if (!/\.ts$/.test(file)) for (const m of code.matchAll(/<(Button|button)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const [, tag, attrs, inner] = m;
    if (/^<\w*Icon\b[^>]*\/>$/.test(inner.trim()) && !/aria-label|aria-labelledby|sr-only/.test(attrs + inner)) result.unlabelledIcons.push({ rule: 'icon-button-label', file, line: lineOf(code, m.index), tag });
  }

  const lines = code.split('\n');
  lines.forEach((text, i) => {
    if (/^\s*import\b/.test(text)) return;
    for (const re of TOKEN_PATTERNS) for (const m of text.matchAll(re)) if (!(m[0][0] === '#' && notAColour(text.slice(0, m.index)))) result.tokenViolations.push({ rule: 'raw-value', file, line: i + 1, value: m[0] });
    for (const re of PLACEHOLDERS) {
      const m = text.match(re);
      if (m) result.placeholders.push({ rule: 'placeholder', file, line: i + 1, text: m[0] });
    }
  });

  // Ignore comments, read from the source before comments were blanked out.
  result.suppressed = [];
  result.ignoreWithoutReason = [];
  const ignores = new Map(); // line it covers -> { rules, reason }
  src.split('\n').forEach((text, i) => {
    const m = /ds-audit-ignore-next-line\s+([\w-]+(?:\s*,\s*[\w-]+)*)\s*(?::\s*(.*?))?\s*(?:\*\/\s*\}?)?\s*$/.exec(text);
    if (!m) return;
    const reason = (m[2] || '').trim();
    if (reason.length < 3) { result.ignoreWithoutReason.push({ rule: 'ignore-without-reason', file, line: i + 1, text: text.trim() }); return; }
    ignores.set(i + 2, { rules: new Set(m[1].split(',').map((r) => r.trim())), reason });
  });
  for (const key of Object.keys(RULES)) {
    result[key] = result[key].filter((f) => {
      const ig = ignores.get(f.line);
      if (!ig || !ig.rules.has(f.rule)) return true;
      result.suppressed.push({ rule: f.rule, file, line: f.line, value: valueOf(f), reason: ig.reason });
      return false;
    });
  }
  return result;
}

// Baseline file: { version, entries: { file: { rule: { value: count } } } }, keys sorted for small diffs.
const baselineKey = (f) => [f.file, f.rule, valueOf(f)];
export function toBaseline(findings) {
  const entries = {};
  for (const f of findings) {
    const [file, rule, value] = baselineKey(f);
    ((entries[file] ??= {})[rule] ??= {})[value] = (entries[file][rule][value] ?? 0) + 1;
  }
  const sort = (o) => (o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sort(o[k])])) : o);
  return { version: 1, note: 'ds-audit baseline: existing findings that are allowed for now. It may only shrink (--prune-baseline); never add to it to make a check pass.', entries: sort(entries) };
}

// Splits findings into new ones (beyond the recorded counts) and baselined ones, and lists recorded
// findings that are gone (fixed), which a prune removes.
export function compareBaseline(findings, baseline) {
  const left = new Map();
  for (const [file, rules] of Object.entries(baseline?.entries ?? {})) for (const [rule, values] of Object.entries(rules)) for (const [value, n] of Object.entries(values)) left.set(JSON.stringify([file, rule, value]), n);
  const fresh = [];
  let baselined = 0;
  for (const f of findings) {
    const k = JSON.stringify(baselineKey(f));
    if ((left.get(k) ?? 0) > 0) { left.set(k, left.get(k) - 1); baselined++; } else fresh.push(f);
  }
  const fixed = [...left].filter(([, n]) => n > 0).map(([k, n]) => { const [file, rule, value] = JSON.parse(k); return { file, rule, value, count: n }; });
  return { fresh, baselined, fixed };
}

// The baseline with every count lowered to what is still found: never raises one, never adds one.
export function pruneBaseline(baseline, findings) {
  const now = toBaseline(findings).entries;
  const out = [];
  for (const [file, rules] of Object.entries(baseline?.entries ?? {})) for (const [rule, values] of Object.entries(rules)) for (const [value, n] of Object.entries(values)) {
    const keep = Math.min(n, now[file]?.[rule]?.[value] ?? 0);
    for (let i = 0; i < keep; i++) out.push({ file, rule, tag: value });
  }
  return toBaseline(out);
}

export function audit(files, components, { forbid = [], root = forbid.length ? repoRoot() : process.cwd() } = {}) {
  const total = { files: files.length, dsComponents: {}, handRolled: [], unknownComponents: [], tokenViolations: [], placeholders: [], restrictedImports: [], unlabelledIcons: [], ignoreWithoutReason: [], suppressed: [], dsShare: null };
  let dsUses = 0;
  let intrinsic = 0;
  for (const file of files) {
    const r = auditSource(readFileSync(file, 'utf8'), file, components, { forbid, root });
    for (const [k, v] of Object.entries(r.dsComponents)) total.dsComponents[k] = (total.dsComponents[k] ?? 0) + v;
    for (const key of [...Object.keys(RULES), 'ignoreWithoutReason', 'suppressed']) total[key].push(...r[key]);
    dsUses += r.dsUses;
    intrinsic += r.intrinsic;
  }
  // Share of JSX elements that are library components (raw layout divs count against it).
  total.dsShare = dsUses + intrinsic ? Math.round((dsUses / (dsUses + intrinsic)) * 100) / 100 : null;
  total.ok = ![...Object.keys(RULES), 'ignoreWithoutReason'].some((k) => total[k].length);
  return total;
}

// All findings as one list (the baseline works across rules).
export const findingsOf = (report) => [...Object.keys(RULES), 'ignoreWithoutReason'].flatMap((k) => report[k]);

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  if (opts.help || opts.files.length === 0) {
    console.error('usage: ds-audit [--manifest <path|url>] [--components A,B] [--report-only] [--warn rule,...] [--forbid-import <path,...>] [--baseline|--write-baseline|--prune-baseline <file>] <files or dirs...>');
    process.exit(opts.help ? 0 : 2);
  }
  let components;
  let files;
  try {
    components = await loadComponents(opts);
    files = collectFiles(opts.files);
  } catch (e) { console.error(`ds-audit: ${e.message}`); process.exit(2); }
  if (!components) console.error('ds-audit: no component list (use --manifest or --components); hand-rolled checks are off');
  // Paths relative to where it runs (the repo root), so a committed baseline works on any machine.
  const report = audit(files.map((f) => relative(process.cwd(), f).split(sep).join('/')), components, { forbid: opts.forbid });
  const all = findingsOf(report);
  let failing = all;
  if (opts.baselineMode === 'write-baseline') { // a summary, not thousands of findings

    writeFileSync(opts.baseline, JSON.stringify(toBaseline(all), null, 2) + '\n');
    console.log(JSON.stringify({ wrote: opts.baseline, findings: all.length, dsShare: report.dsShare }));
    process.exit(0);
  } else if (opts.baselineMode) {
    let baseline;
    try { baseline = JSON.parse(readFileSync(opts.baseline, 'utf8')); } catch (e) { console.error(`ds-audit: can't read ${opts.baseline} (${e.code || e.message}); create it with --write-baseline`); process.exit(2); }
    const { fresh, baselined, fixed } = compareBaseline(all, baseline);
    // The report lists only new findings; the rest are counted.
    for (const key of [...Object.keys(RULES), 'ignoreWithoutReason']) report[key] = report[key].filter((f) => fresh.includes(f));
    report.baselined = baselined;
    if (opts.baselineMode === 'prune-baseline') {
      writeFileSync(opts.baseline, JSON.stringify(pruneBaseline(baseline, all), null, 2) + '\n');
      if (fixed.length) console.error(`ds-audit: removed ${fixed.reduce((a, f) => a + f.count, 0)} fixed finding(s) from ${opts.baseline}`);
    } else {
      report.fixed = fixed;
      if (fixed.length) console.error(`ds-audit: ${fixed.reduce((a, f) => a + f.count, 0)} finding(s) in ${opts.baseline} are fixed; run with --prune-baseline ${opts.baseline} and commit it`);
    }
    failing = opts.baselineMode === 'baseline' && fixed.length ? [...fresh, ...fixed] : fresh;
  }
  const errors = failing.filter((f) => !opts.warn.includes(f.rule));
  report.ok = errors.length === 0;
  console.log(JSON.stringify(report));
  process.exit(report.ok || opts.reportOnly ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
