// Where an element was written: React fiber access (development builds) and source maps, from the
// component that rendered it to its source file and line.
import { decodeMappings, originalPosition } from './lines.mjs';

// A stack frame's URL as a source path: "/src/components/Table.tsx", or null when the
// bundler only shows chunks.
export function sourcePath(url) {
  let s = String(url || '').split(/[?#]/)[0];
  s = s.replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, '/').replace(/^[a-z][a-z+.-]*:\/\/[^/]*/i, '').replace(/^\/@fs\//, '/').replace(/^\/\[project\]\//, '/').replace(/\/\.\//g, '/');
  return /\.(m?[jt]sx?)$/.test(s) && s.startsWith('/') ? s : null;
}

// shortcut: suffix match in both directions (app server paths are relative to its root, the live
// manifest's are absolute), so an app file at the same relative path as a library file in another
// package matches too; compare full paths if monorepos hit that.
export const sameSource = (path, libFiles) => !!path && libFiles.some((f) => f.endsWith(path) || path.endsWith(f));

export const fiberOf = (el) => { for (const k in el) if (k.startsWith('__reactFiber$')) return el[k]; return null; };
// Storybook wraps story render functions in "hookified"; nobody wrote that name, so say "Story".
export const typeName = (t) => { const n = !t || typeof t === 'string' ? null : t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)) || (t.type && typeName(t.type)) || null; return n === 'hookified' ? 'Story' : n; };
export const isComposite = (f) => !!(f && f.type && typeof f.type !== 'string');
// A Server Component (Next.js App Router) leaves no fiber on the client: in development React keeps a
// record of it instead ({ name, env, owner, props, debugStack }) as the owner of what it rendered.
export const isServer = (o) => !!o && !('tag' in o) && typeof o.name === 'string' && 'env' in o;
export const ownerOf = (f) => { let o = f && (isServer(f) ? f.owner : f._debugOwner); while (o && !isComposite(o) && !isServer(o)) o = o._debugOwner || o.return; return o || null; };
export const ownerName = (o) => (isServer(o) ? o.name : typeName(o.type));
export const propsOf = (o) => (isServer(o) ? o.props : o?.memoizedProps);
// Where an element was written: its owner component and source file (React 19 dev keeps
// the JSX call stack). The stack's line numbers are the bundler's; source maps give the real ones.
// A fiber's creation stack, read two ways:
// - 'owner': the frame of the component function that created the element. React calls it straight
//   from its bottom marker, so it's the last frame above the marker, even when the element was made by a
//   hook or helper in a package (Base UI's useRender, a cloneElement in a Slot).
// - 'site': where the JSX was written: the first frame that isn't React's own element factory (jsx,
//   createElement, cloneElement). For a component passed to a render prop, that's the app's file.
const FACTORY = /\b(?:jsx\w*|createElement|cloneElement|fakeJSXCallSite)\b|jsx-(?:dev-)?runtime/;
// Match the preview runtime itself, not other packages Vite caches under .cache/storybook/.
const STORYBOOK_PREVIEW = /\/(?:storybook_internal_preview_runtime|@storybook_preview-api)\.js\b|\/node_modules\/(?:@storybook\/preview-api|storybook\/dist\/preview(?:-api)?)\//;
export function stackFrame(f, which = 'owner') {
  const stack = String((f?._debugStack || f?.debugStack)?.stack || '');
  // After about 10,000 elements in one task React stops capturing stacks and records "UnknownOwner".
  if (/\bUnknownOwner\b/.test(stack)) return { url: '' };
  // Frames below React's bottom marker are React's and the bundler's own, never where the JSX was written.
  const lines = stack.split('\n');
  const bottom = lines.findIndex((l) => /react[-_]stack[-_]bottom[-_]frame/.test(l));
  const marked = bottom !== -1;
  // Chrome writes "    at Name (url:line:col)"; Safari and Firefox "Name@url:line:col".
  const frames = (marked ? lines.slice(0, bottom) : lines).filter((l) => /\bat\s/.test(l) || /^\s*[^@\s]*@.+:\d+:\d+\s*$/.test(l));
  // Storybook calls a story's render function through preview wrappers before React's
  // bottom marker. Walk past only those wrappers, keeping ordinary package owners.
  let last = frames.length - 1;
  if (which === 'owner' && marked) {
    while (last > 0 && STORYBOOK_PREVIEW.test(frames[last])) last--;
  }
  // Without the marker (older React, or a stack cut at Error.stackTraceLimit) skip React's and the bundler's frames.
  const frame = (which === 'owner' && marked ? frames[last]
    : frames.find((l) => !FACTORY.test(l) && (marked || !/react[-_]|node_modules|\/deps\//.test(l)))) || '';
  // "at Name (url:line:col)" or "at url:line:col"; Turbopack's module URLs can hold parentheses ("(ecmascript)").
  const m = /\bat (?:[^()]*? \()?(.+?):(\d+):(\d+)\)?\s*$/.exec(frame) || /^\s*[^@\s]*@(.+?):(\d+):(\d+)\s*$/.exec(frame);
  return m ? { url: m[1], line: +m[2], col: +m[3] } : { url: '' };
}

// Bundlers that only show chunks (Turbopack) serve source maps: an index map with one section
// per module names each module's source file, so the frame's line finds its file.
const chunkMaps = new Map(); // chunk URL -> sorted [{ line, col, file }], or null when unreadable
export const wantMaps = new Set();
// Each section keeps its map (not enumerable) for sectionLoc, which decodes it only when a line is needed.
export function mapSections(map) {
  const one = (m) => (m?.sources?.length === 1 ? sourcePath(m.sources[0]) : null);
  const keep = (sec, m) => Object.defineProperty(sec, 'map', { value: m, enumerable: false });
  if (Array.isArray(map?.sections)) return map.sections.map((x) => keep({ line: x.offset.line, col: x.offset.column, file: one(x.map) }, x.map));
  return map?.sources?.length === 1 ? [keep({ line: 0, col: 0, file: one(map) }, map)] : [];
}
const sectionAt = (sections, line, col) => {
  let hit = null;
  for (const x of sections) { if (x.line < line || (x.line === line && x.col <= col)) hit = x; else break; }
  return hit;
};
export const sectionFile = (sections, line, col) => sectionAt(sections, line, col)?.file ?? null;
// The original file and 1-based line of a 0-based position in a chunk, or null.
const decoded = new WeakMap();
export function sectionLoc(sections, line, col) {
  const hit = sectionAt(sections, line, col);
  if (!hit) return null;
  const m = hit.map;
  if (!m?.mappings) return { file: hit.file, line: null };
  if (!decoded.has(m)) decoded.set(m, decodeMappings(m.mappings));
  const rel = line - hit.line;
  const pos = originalPosition(decoded.get(m), rel, rel === 0 ? col - hit.col : col);
  return { file: pos && m.sources?.length > 1 ? sourcePath(m.sources[pos.source]) : hit.file, line: pos?.line ?? null };
}
// Storybook's CSF transform can shift Vite's inline map by several lines. The JSX
// compiler still emits the original line in each jsxDEV call, after its children.
// Pair those calls inside-out and fall back to the map for other output formats.
const storyLines = new Map();
export function jsxDevLines(js) {
  const pending = [], lines = new Map();
  const tokens = /\b_?jsxDEV\s*\(|\bfileName:\s*[^,]+,\s*lineNumber:\s*(\d+),\s*columnNumber:\s*\d+/g;
  for (const m of js.matchAll(tokens)) {
    if (!m[1]) pending.push(m.index);
    else if (pending.length) lines.set(pending.pop(), Number(m[1]));
    else return null;
  }
  if (pending.length || !lines.size) return null;
  const starts = [0];
  for (const m of js.matchAll(/\n/g)) starts.push(m.index + 1);
  return (line, col) => lines.get(starts[line - 1] + col - 1);
}
const chunkTexts = new Map(); // chunk URL -> its code, kept to find components React recorded no stack for
export async function loadChunkMaps(urls) {
  await Promise.all(urls.filter((url) => !chunkMaps.has(url)).map(async (url) => {
    try {
      // A server chunk (a Server Component's frame): the browser can't read the file, Next's dev server serves its map.
      if (url.startsWith('file:')) {
        const map = await fetch(`/__nextjs_source-map?filename=${encodeURIComponent(url)}`).then((r) => (r.ok ? r.json() : null));
        chunkMaps.set(url, map ? mapSections(map) : null);
        return;
      }
      const js = await (await fetch(url)).text();
      if (/\.stories\.[jt]sx?$/.test(sourcePath(url) || '')) storyLines.set(url, jsxDevLines(js));
      const ref = /\/\/[#@] sourceMappingURL=(\S+)\s*$/.exec(js)?.[1];
      // A module served on its own (Vite) carries its map inline.
      const inline = ref?.startsWith('data:') ? JSON.parse(atob(ref.slice(ref.indexOf(',') + 1))) : null;
      const sections = inline ? mapSections(inline) : ref ? mapSections(await (await fetch(new URL(ref, url))).json()) : null;
      chunkMaps.set(url, sections);
      if (sections?.length && BUNDLE.test(url)) chunkTexts.set(url, js);
    } catch { chunkMaps.set(url, null); }
  }));
}

// React stops recording stacks after ~10,000 elements per burst ("UnknownOwner"), which a heavy first
// render passes. A component's compiled function text is verbatim in its chunk, and the chunk's source
// map names the file at that position: find each such component there instead.
export function positionOf(text, index) {
  let line = 0, start = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) { line++; start = i + 1; }
  return { line, col: index - start };
}
const pkgTexts = new Map(); // package chunk URL -> code (no maps needed: being there makes it a package)
export async function resolveTypes(types) {
  const all = [...new Set(performance.getEntriesByType('resource').map((e) => e.name.split(/[?#]/)[0]).filter((u) => /\.js$/.test(u) && BUNDLE.test(u)))];
  const isPkgChunk = (u) => /node_modules/.test(u.split('/').pop());
  await loadChunkMaps(all.filter((u) => !isPkgChunk(u)));
  for (const type of types) {
    const fn = typeof type === 'function' ? type : type?.render || type?.type;
    const src = typeof fn === 'function' ? Function.prototype.toString.call(fn) : '';
    typeFiles.set(type, null); // tried
    if (src.length < 40 || /\[native code\]/.test(src)) continue;
    const key = src.slice(0, 400);
    for (const [url, js] of chunkTexts) {
      const at = js.indexOf(key);
      if (at === -1) continue;
      const { line, col } = positionOf(js, at);
      const file = sectionFile(chunkMaps.get(url), line, col);
      if (file) { typeFiles.set(type, file); break; }
    }
    if (typeFiles.get(type)) continue;
    for (const url of all.filter(isPkgChunk)) {
      if (!pkgTexts.has(url)) pkgTexts.set(url, await fetch(url).then((r) => r.text()).catch(() => ''));
      if (pkgTexts.get(url).includes(key)) { typeFiles.set(type, `/node_modules/${url.split('/').pop()}`); break; }
    }
  }
}
// shortcut: chunk URLs are recognised by Next/Turbopack and common chunk naming; add patterns for other bundlers.
const BUNDLE = /\/_next\/|\/chunks?\/|\.chunk\.js$|\._\.js$/;
// The server file or chunk of a Server Component frame ("about://React/Server/<url>", rsc:// in older React),
// else undefined. On Windows it's a plain escaped path (C:%5CUsers%5C...), not a file:// URL: make it one.
export function serverFrame(url) {
  const server = /^(?:about|rsc):\/\/React\/[^/]+\/(.+)$/.exec(url)?.[1];
  return server && /^[a-z]:(%5C|\\)/i.test(server) ? `file:///${server.replace(/%5C|\\/gi, '/')}` : server;
}

// Where a fiber's JSX was written, { file, line }: from the stack URL, or the chunk's source map. The line
// is the source's own only through a source map (Turbopack chunks, Next's server chunks); else null.
export function locOf(f, which = 'owner') {
  const { url, line, col } = stackFrame(f, which);
  if (!url) return null;
  const server = serverFrame(url);
  // A server chunk keeps its "?id=<module>" query: after a hot reload Next runs the edited module on its own,
  // with its own source map. React escapes the URL's % once more and appends a "?<n>" counter.
  const chunk = server ? server.replace(/\?\d+$/, '').replace(/%25/g, '%') : url.split(/[?#]/)[0];
  if (server ? !/\/\.next[\w-]*\/[^?]*\.js(\?|$)/.test(chunk) : !/^https?:/.test(url) || !BUNDLE.test(sourcePath(url) || '')) {
    const file = sourcePath(server ?? url);
    if (!file) return null;
    // A module served on its own (Vite): the stack's line is in the transformed code, so its line comes
    // from the module's inline source map. Read only while comparing with a change (shots.mjs sets it).
    if (server || !/^https?:/.test(url) || !globalThis.__dsLensChanges) return { file, line: null };
    const key = url.split('#')[0];
    const sections = chunkMaps.get(key);
    if (sections === undefined) { wantMaps.add(key); return { file, line: null }; }
    return { file, line: storyLines.get(key)?.(line, col) ?? (sections && sectionLoc(sections, line - 1, col - 1)?.line) ?? null };
  }
  const sections = chunkMaps.get(chunk);
  if (sections === undefined) { wantMaps.add(chunk); return null; }
  return sections && sectionLoc(sections, line - 1, col - 1);
}
export const fileOf = (f, which = 'owner') => locOf(f, which)?.file ?? null;
// "in Owner · File.tsx": the component that wrote the element (packages skipped) and its file.
export function whereOf(file, owner) {
  return [owner && `in ${owner}`, file?.split('/').pop()].filter(Boolean).join(' · ') || null;
}

// The components above a fiber, nearest first, each with the file it's defined in. A component's
// file is learned from any element that still has a stack, so ones React recorded without a stack
// (past its per-task limit) get it too.
export const typeFiles = new WeakMap();
export function ownerChain(f) {
  const out = [];
  for (let cur = f, o = ownerOf(f), guard = 0; o && guard < 200; cur = o, o = ownerOf(o), guard++) {
    const file = fileOf(cur);
    if (file && o.type && typeof o.type !== 'string') typeFiles.set(o.type, file);
    const site = locOf(o, 'site');
    out.push({ name: ownerName(o), file, fiber: o, site: site?.file ?? null, siteLine: site?.line ?? null });
  }
  return out;
}
export const wantTypes = new Set();
export const fillFiles = (chains) => {
  for (const c of chains) for (const o of c) {
    const t = o.fiber?.type;
    if (o.file || !t || typeof t === 'string') continue;
    if (typeFiles.has(t)) o.file = typeFiles.get(t);
    else wantTypes.add(t);
  }
};
