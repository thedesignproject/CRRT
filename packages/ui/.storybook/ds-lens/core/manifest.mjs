// Reading the component list: Storybook's components manifest or the generated components.json.

export function componentNames(manifest) {
  return [...storyIds(manifest).keys()];
}

// Storybook's story index says what the manifest can't: a story whose meta has a `component` carries its
// file (`componentPath`, right even when docgen failed, as with `const Select = Primitive.Root`), and
// page patterns carry their tag. Copies both onto the manifest's entries (a new object; the input is kept).
export function withIndex(manifest, index) {
  const entries = Object.values(index?.entries ?? {});
  if (!manifest?.components || !entries.length) return manifest;
  const list = manifest.components;
  const annotate = (c, id) => {
    const stories = entries.filter((e) => e.id?.startsWith(`${c?.id || id}--`));
    if (!c || !stories.length) return c;
    return { ...c, componentPath: stories.find((e) => e.componentPath)?.componentPath || null, pattern: stories.some((e) => e.tags?.includes('page-pattern')) };
  };
  return { ...manifest, components: Array.isArray(list) ? list.map((c) => annotate(c, c?.id)) : Object.fromEntries(Object.entries(list).map(([id, c]) => [id, annotate(c, id)])) };
}

// Manifest entries that are library components, minus screen stories a repo keeps in the manifest for its
// own docs (titled Screens/…, ids screens-…). With the story index: stories whose meta names a component,
// not page patterns. Without it: entries without an error (page patterns carry one, but so does a
// component whose docgen failed, which is then missed).
export function libraryEntries(manifest) {
  const list = manifest?.components ?? {};
  const pairs = Array.isArray(list) ? list.map((c) => [c?.id, c]) : Object.entries(list);
  const isComponent = (c) => (c.componentPath !== undefined ? !!c.componentPath && !c.pattern : !c.error);
  return pairs.filter(([id, c]) => c && typeof c.name === 'string' && isComponent(c) && !/^screens?-/.test(c.id || id || '')).map(([, c]) => c);
}

// The file a manifest entry's component is defined in (relative or absolute).
export function entryFile(c) {
  const f = c?.file || c?.reactDocgen?.definedInFile || c?.reactDocgenTypescript?.filePath || c?.componentPath;
  return typeof f === 'string' && f ? f : null;
}

// Library component name -> its first story id (to link fixes to the component's docs).
export function storyIds(manifest) {
  const ids = new Map();
  for (const c of libraryEntries(manifest)) {
    ids.set(c.name, c.stories?.[0]?.id || null);
    for (const s of Object.keys(c.subcomponents ?? {})) if (!ids.has(s)) ids.set(s, null);
  }
  return ids;
}

// Library file -> its component's name, so a part defined there (SelectTrigger in select.tsx) counts
// as that component (Select).
export function componentFileNames(manifest) {
  return new Map(libraryEntries(manifest).map((c) => [entryFile(c), c.name]).filter(([f]) => f).map(([f, n]) => [f.startsWith('/') ? f : `/${f.replace(/^\.\//, '')}`, n]));
}

// Library component source files, as "/path/from/repo/root.tsx" (components.json) or absolute
// (the live manifest). Matching by file also covers a library file's internal parts
// (Table.tsx's HeaderCell) and leaves out an app component that merely shares a name.
export function componentFiles(manifest) {
  const files = [];
  for (const c of libraryEntries(manifest)) {
    const f = entryFile(c);
    if (f) files.push(f.startsWith('/') ? f : `/${f.replace(/^\.\//, '')}`);
  }
  return files;
}
