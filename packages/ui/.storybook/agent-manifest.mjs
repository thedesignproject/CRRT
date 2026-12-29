// Fixes what the Storybook MCP tells agents, from .storybook/main.* :
//   experimental_manifests: (manifests) => fixManifest(manifests)
// 1. Imports. The components manifest rewrites a story's imports of its own components to the
//    package.json name ('my-app'), which for an app is a package that doesn't exist; docs-show
//    prints that line above every snippet. This puts back what the story file itself imports.
//    Pass { imports: false } for a package consumers import by name.
// 2. Summaries. With react-docgen-typescript, a JSDoc @summary lands in the docgen tags, not
//    the entry's `summary`, so docs-list cuts the description short. This copies it over.
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';

// `import A from 'x'`, `import { A, B as C } from 'x'`, `import A, { B } from 'x'`; type-only imports are skipped.
const IMPORT = /import\s+(?!type\s)(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*['"]([^'"]+)['"]/g;

/** Local name → { from, imported } for every value import in a source file. */
export function readImports(source) {
  const names = new Map();
  for (const [, def, named, from] of source.matchAll(IMPORT)) {
    if (def) names.set(def, { from, imported: 'default' });
    for (const part of (named ?? '').split(',')) {
      const spec = part.trim();
      if (!spec || /^type\s/.test(spec)) continue;
      const [imported, local = imported] = spec.split(/\s+as\s+/);
      names.set(local, { from, imported });
    }
  }
  return names;
}

const isRelative = (from) => from.startsWith('./') || from.startsWith('../');

function line(from, names) {
  const def = names.find((n) => n.imported === 'default');
  const named = names.filter((n) => n !== def).map((n) => (n.imported === n.local ? n.local : `${n.imported} as ${n.local}`));
  const parts = [def?.local, named.length ? `{ ${named.join(', ')} }` : ''].filter(Boolean);
  return `import ${parts.join(', ')} from '${from}';`;
}

/**
 * Rewrites one manifest `import` block. `story` is the story file's source, `storyFile` its path
 * from `root`. A name the story imports relatively becomes `importFor(fileFromRoot)` when that
 * returns a specifier, else a comment naming the file (there is no single right relative path).
 * `snippets` (the entry's story code) adds what they use that the block leaves out: Storybook
 * keeps only component imports, so a helper such as `buttonVariants` would be undefined.
 */
export function rewriteImport(generated, story, storyFile, { root = '.', importFor, snippets = '' } = {}) {
  const actual = readImports(story);
  const modules = new Map();
  const notes = new Map();
  const place = (local, target, imported) => {
    if (!modules.has(target)) modules.set(target, []);
    modules.get(target).push({ local, imported });
  };
  const placeActual = (local, { from, imported }) => {
    if (!isRelative(from)) return place(local, from, imported);
    const file = relative(root, resolve(root, dirname(storyFile), from)).split(sep).join('/');
    const target = importFor?.(file);
    if (target) place(local, target, imported);
    else notes.set(file, [...(notes.get(file) ?? []), local]);
  };
  const listed = readImports(generated);
  for (const [local, { from, imported }] of listed) {
    const real = actual.get(local);
    if (real && real.from !== from) placeActual(local, real);
    else place(local, from, imported);
  }
  for (const [local, real] of actual) {
    if (listed.has(local) || /^@?storybook(\/|$)/.test(real.from)) continue;
    if (new RegExp(`(?<![\\w$.])${local.replace(/\$/g, '\\$')}(?![\\w$])`).test(snippets)) placeActual(local, real);
  }
  const comments = [...notes].map(([file, names]) => `// ${names.join(', ')}: ${file} (import with a path relative to your file)`);
  return [...comments, ...[...modules].map(([from, names]) => line(from, names))].join('\n');
}

/** experimental_manifests hook body: fixes imports and summaries on every component entry. */
export function fixManifest(manifests, { imports = true, root = process.cwd(), importFor } = {}) {
  for (const entry of Object.values(manifests?.components?.components ?? {})) {
    entry.summary ??= entry.reactDocgenTypescript?.tags?.summary;
    if (!imports || !entry.import || !entry.path) continue;
    let story;
    try { story = readFileSync(resolve(root, entry.path), 'utf8'); } catch { continue; }
    const snippets = (entry.stories ?? []).map((st) => st.snippet ?? '').join('\n');
    const fix = (text) => rewriteImport(text, story, entry.path, { root, importFor, snippets });
    entry.import = fix(entry.import);
    for (const part of Object.values(entry.subcomponents ?? {})) if (part.import) part.import = fix(part.import);
  }
  return manifests;
}
