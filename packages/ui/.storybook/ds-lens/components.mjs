#!/usr/bin/env node
// Writes components.json next to this file: the library's components (names, source files and
// where their docs are), which app.js needs (the app's dev server doesn't serve Storybook's manifest).
//
//   node <lens folder>/components.mjs                    # Storybook when the repo has one, else tdpxl-lock.json, else shadcn's components.json
//   node <lens folder>/components.mjs --url http://localhost:6006      # a running Storybook
//   node <lens folder>/components.mjs --from storybook|tdpxl|shadcn|<folder>
//   node <lens folder>/components.mjs --static storybook-static-landing --links http://localhost:6008 --out <file>
//        (a second Storybook's build, its URL for "See X" links, and where to write the list)
//
// With Storybook, file paths are from the repo root (git's top level), so a library outside the Storybook's folder (a monorepo's
// other package) is kept, and two libraries' files never look alike.
// Run it from the repo root. Re-run after adding or renaming components (as a postbuild-storybook
// script, or after `tdpxl add` / `shadcn add`).
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, isAbsolute, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
// ds-lens.js is an ES module without a "type": "module" package around it (it also runs in browsers):
// Node would print MODULE_TYPELESS_PACKAGE_JSON on every run, so that one warning is dropped.
const emitWarning = process.emitWarning;
process.emitWarning = (w, ...rest) => (/ds-lens\.js/.test(String(w?.message ?? w)) ? undefined : emitWarning.call(process, w, ...rest));
const { libraryEntries, entryFile, withIndex } = await import('./ds-lens.js');

const readJson = (p) => {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch {}
  // tsconfig.json may have comments and trailing commas.
  try { return JSON.parse(readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\/|(?<![:"\w])\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')); } catch { return null; }
};
const posix = (p) => p.split('\\').join('/');
const repoRoot = () => { try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return process.cwd(); } };

export const pascal = (s) => s.replace(/(?:^|[-_.])(\w)/g, (_, c) => c.toUpperCase());

// The component names a source file exports (PascalCase values; types and helpers skipped), the one
// named like the file first (button.tsx -> Button), else the first one (sonner.tsx -> Toaster).
export function exportedComponents(src, file) {
  const names = [];
  const add = (n) => { if (/^[A-Z]/.test(n) && !names.includes(n)) names.push(n); };
  for (const m of src.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const p = part.trim();
      if (p && !/^type\s/.test(p)) add(p.split(/\s+as\s+/).pop().trim());
    }
  }
  const own = pascal(basename(file).replace(/\.[^.]+$/, ''));
  return names.includes(own) ? [own, ...names.filter((n) => n !== own)] : names;
}

// One components.json entry per component file.
export function entryFor(file, src, slug = basename(file).replace(/\.[^.]+$/, '')) {
  const [name, ...subs] = exportedComponents(src, file);
  if (!name) return null;
  return { id: slug, name, file: posix(file), stories: [{ id: slug }], subcomponents: subs.length ? Object.fromEntries(subs.map((s) => [s, {}])) : undefined };
}

// tdpxl-lock.json: every installed registry:ui item's component file.
export function fromTdpxlLock(lock) {
  return Object.entries(lock?.items ?? {}).filter(([, item]) => item.type === 'registry:ui')
    .flatMap(([slug, item]) => (item.files ?? []).filter((f) => /\.[jt]sx$/.test(f.target)).map((f) => ({ slug, file: f.target })));
}

// A path alias (`@/components/ui`) to a folder, through tsconfig paths (`"@/*": ["./*"]`).
export function aliasFolder(alias, tsconfig) {
  const paths = tsconfig?.compilerOptions?.paths ?? {};
  const base = tsconfig?.compilerOptions?.baseUrl ?? '.';
  for (const [key, [target] = []] of Object.entries(paths)) {
    const prefix = key.replace(/\*$/, '');
    if (target && key.endsWith('*') && alias.startsWith(prefix)) return posix(join(base, target.replace(/\*$/, ''), alias.slice(prefix.length)));
  }
  return alias.startsWith('.') ? posix(alias) : null;
}

// Docs pages for "See Button" links: {id} is the component's file name without extension.
export function shadcnDocsUrl(config) {
  return `https://ui.shadcn.com/docs/components/${/^base-/.test(config?.style ?? '') ? 'base' : 'radix'}/{id}`;
}

function componentFiles(dir) {
  return readdirSync(dir).filter((f) => /\.[jt]sx$/.test(f) && !/\.(stories|test|spec)\./.test(f)).map((f) => posix(join(dir, f)));
}

// Newest story file in the repo, to catch a storybook-static build older than the stories.
function newestStory(dir, depth = 6) {
  let newest = 0;
  for (const e of (() => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } })()) {
    if (e.name === 'node_modules' || e.name.startsWith('.') || e.name === 'storybook-static') continue;
    const p = join(dir, e.name);
    if (e.isDirectory() && depth > 0) newest = Math.max(newest, newestStory(p, depth - 1));
    else if (/\.stories\.[jt]sx?$/.test(e.name)) newest = Math.max(newest, statSync(p).mtimeMs);
  }
  return newest;
}

export async function fromStorybook(urlArg, { staticDir = 'storybook-static', links } = {}) {
  const scriptPort = (() => { try { return /(?:-p|--port)[ =](\d+)/.exec(JSON.parse(readFileSync('package.json', 'utf8')).scripts?.storybook || '')?.[1]; } catch { return null; } })();
  const storybookUrl = (links ?? urlArg ?? `http://localhost:${scriptPort || 6006}`).replace(/\/$/, '');
  const staticManifest = `${staticDir}/manifests/components.json`;
  let manifest;
  if (!urlArg && existsSync(staticManifest)) {
    manifest = JSON.parse(readFileSync(staticManifest, 'utf8'));
    const index = `${staticDir}/index.json`;
    if (existsSync(index)) manifest = withIndex(manifest, JSON.parse(readFileSync(index, 'utf8')));
    const built = statSync(staticManifest).mtimeMs;
    console.log(`ds-lens: reading ${staticManifest} (built ${new Date(built).toLocaleString()})`);
    if (newestStory('.') > built) console.warn('ds-lens: warning: some stories are newer than storybook-static; rebuild Storybook (build-storybook) or pass --url to read the running one');
  } else {
    manifest = await fetch(`${(urlArg ?? storybookUrl).replace(/\/$/, '')}/manifests/components.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!manifest) { console.error(`ds-lens: no components manifest in ${staticManifest} or at ${storybookUrl} (build or start Storybook first)`); process.exit(2); }
    manifest = withIndex(manifest, await fetch(`${(urlArg ?? storybookUrl).replace(/\/$/, '')}/index.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  }
  const components = {};
  const top = repoRoot();
  // Same rules as the lens: entries with a meta.component, minus screen stories.
  for (const c of libraryEntries(manifest)) {
    // The source file, from the repo root (an absolute path would leak this machine's layout into git).
    const def = entryFile(c);
    const file = def ? posix(relative(top, isAbsolute(def) ? def : resolve(def))) : undefined;
    const local = file && !file.startsWith('..') ? file : undefined;
    // Storybook lists a file's other exports only when a story declares them as subcomponents, so read them from
    // the file: a Server Component part (CardFooter) has no source location in the browser and is known by name only.
    const subs = new Set([...Object.keys(c.subcomponents ?? {}), ...(local && existsSync(join(top, local)) ? exportedComponents(readFileSync(join(top, local), 'utf8'), local) : [])]);
    subs.delete(c.name);
    components[c.id ?? c.name] = { id: c.id, name: c.name, file: local, stories: c.stories?.[0] ? [{ id: c.stories[0].id }] : [], subcomponents: subs.size ? Object.fromEntries([...subs].map((k) => [k, {}])) : undefined };
  }
  // A screen whose story names it as meta.component enters the manifest as a library component: agents see
  // it in docs-list and the lens judges its story as a component. Point those out.
  const screens = Object.values(components).filter((c) => /(^|\/)(pages?|screens?|views?|routes?)\//.test(c.file || ''));
  if (screens.length) console.warn(`ds-lens: warning: ${screens.map((c) => `${c.name} (${c.file})`).join(', ')} look like app screens, not library components; title their stories Screens/… or tag them !manifest`);
  return { storybookUrl, components };
}

// Without Storybook: the library's files from tdpxl's lock, shadcn's config or a folder.
function fromLibrary(from) {
  let files; let docsUrl; let source;
  if (from === 'tdpxl') {
    files = fromTdpxlLock(readJson('tdpxl-lock.json'));
    docsUrl = 'https://tdpxl.designproject.io/docs/components/{id}';
    source = 'tdpxl-lock.json';
  } else if (from === 'shadcn') {
    const config = readJson('components.json');
    const alias = config?.aliases?.ui ?? (config?.aliases?.components && `${config.aliases.components}/ui`);
    const tsconfig = readJson('tsconfig.json')?.compilerOptions?.paths ? readJson('tsconfig.json') : readJson('tsconfig.app.json');
    const dir = alias && aliasFolder(alias, tsconfig);
    if (!dir || !existsSync(dir)) { console.error(`ds-lens: can't find shadcn's ui folder (${alias ?? 'no aliases.ui in components.json'})`); process.exit(2); }
    files = componentFiles(dir).map((file) => ({ file }));
    docsUrl = shadcnDocsUrl(config);
    source = `components.json (${dir})`;
  } else {
    if (!existsSync(from) || !statSync(from).isDirectory()) { console.error(`ds-lens: not a folder: ${from}`); process.exit(2); }
    files = componentFiles(posix(relative('.', from))).map((file) => ({ file }));
    source = from;
  }
  const components = {};
  for (const { slug, file } of files) {
    const src = (() => { try { return readFileSync(file, 'utf8'); } catch { return null; } })();
    if (src == null) { console.warn(`ds-lens: warning: ${file} is missing`); continue; }
    const entry = entryFor(file, src, slug);
    if (entry) components[entry.id] = entry;
  }
  console.log(`ds-lens: reading ${source}`);
  return { docsUrl, components };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(`--${name}`); return i === -1 ? undefined : args[i + 1]; };
  const url = opt('url');
  const from = opt('from') ?? (url || existsSync('.storybook') ? 'storybook' : existsSync('tdpxl-lock.json') ? 'tdpxl' : existsSync('components.json') ? 'shadcn' : null);
  if (!from) { console.error('ds-lens: no Storybook, tdpxl-lock.json or shadcn components.json here; run from the repo root or pass --from <folder>'); process.exit(2); }
  const out = from === 'storybook' ? await fromStorybook(url, { staticDir: opt('static'), links: opt('links') }) : fromLibrary(from);
  const file = opt('out') ?? join(dirname(fileURLToPath(import.meta.url)), 'components.json');
  // Sorted, so the live Storybook and a static build write the same bytes.
  out.components = Object.fromEntries(Object.entries(out.components).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  console.log(`ds-lens: wrote ${Object.keys(out.components).length} library components to ${file}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main();
