// New or already there: which findings come from the change being worked on (git's uncommitted changes,
// or everything since a branch), so an agent fixes what it wrote and isn't sent after the app shell.
//
// changes = { files: { 'app/orders/page.tsx': { status: 'added' }
//                    | { status: 'modified', ranges: [[from, to], ...], added: ['line text', ...], text: 'whole file' } } }
// Paths are relative to the app's root; lines are 1-based, in the current file.

// `git diff --unified=0` output -> changes.files (without text, which the caller reads from disk).
export function parseDiff(diff) {
  const files = {};
  let cur = null;
  for (const line of String(diff || '').split('\n')) {
    if (line.startsWith('diff --git ')) { cur = null; continue; }
    if (line.startsWith('+++ ')) {
      // git quotes a path with special characters ("b/a \"b\".tsx"), C-style; JSON reads the escapes it uses.
      let path = line.slice(4).replace(/\t$/, '');
      if (path.startsWith('"')) { try { path = JSON.parse(path); } catch {} }
      path = path.replace(/^b\//, '');
      cur = path === '/dev/null' ? null : (files[path] = { status: 'modified', ranges: [], added: [] });
      continue;
    }
    if (!cur) continue;
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    // A hunk that only removes lines still changes the element around it: mark the lines on both sides.
    if (h) { const from = +h[1], n = h[2] === undefined ? 1 : +h[2]; cur.ranges.push(n ? [from, from + n - 1] : [from, from + 1]); continue; }
    if (line.startsWith('+')) cur.added.push(line.slice(1));
  }
  for (const f of Object.values(files)) if (!f.ranges.length) delete f.ranges; // a mode change: nothing to match
  return Object.fromEntries(Object.entries(files).filter(([, f]) => f.ranges));
}

// The last line of the JSX opening tag that starts on `line` (props often wrap onto the next lines), so a
// change to any of its props counts. Falls back to the line itself.
export function tagEnd(lines, line) {
  let depth = 0, quote = null, started = false;
  for (let n = line; n <= Math.min(lines.length, line + 40); n++) {
    const text = lines[n - 1] ?? '';
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (!started) { if (c === '<' && /[A-Za-z]/.test(text[i + 1] || '')) started = true; continue; }
      if (quote) { if (c === quote && text[i - 1] !== '\\') quote = null; continue; }
      if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) return n;
    }
    if (!started) return line;
  }
  return line;
}

const COLOUR_CLASS = /^(?:[\w-]+:)*(?:text|bg|border|ring|fill|stroke|from|to|via|outline|decoration|divide|placeholder|accent|caret|shadow)-[\w/.[\]#-]+$/;
const fileFor = (files, path) => Object.keys(files).find((k) => path === k || path.endsWith(`/${k}`));

// 'new', 'existing', or null when there is nothing to compare with. An item is { file, line, evidence }.
// Unsure (no file, or a changed file without a line to go on) counts as new: better to show it than hide it.
export function changeOf(item, changes) {
  const files = changes?.files;
  if (!files || !Object.keys(files).length) return null;
  if (!item?.file) return 'new';
  const key = fileFor(files, item.file);
  if (!key) return 'existing';
  const f = files[key];
  if (f.status === 'added') return 'new';
  // A colour class is the change's only when the change wrote it: editing the line that applies an old
  // status map (`statusColor[order.status]` -> `statusColor[status]`) doesn't make its colours new.
  const added = (f.added || []).join('\n').toLowerCase();
  const wrote = (e) => added.includes(String(e).toLowerCase());
  const classes = (item.evidence || []).filter((e) => COLOUR_CLASS.test(e));
  if (classes.length) return classes.some(wrote) ? 'new' : 'existing';
  if (item.line) {
    const end = f.text ? tagEnd(f.text.split('\n'), item.line) : item.line;
    if (f.ranges.some(([a, b]) => a <= end && b >= item.line)) return 'new';
  }
  // A colour set somewhere else in the file (a hex in a style object) is new when the line that wrote it is.
  if (item.evidence?.some(wrote)) return 'new';
  return item.line ? 'existing' : 'new';
}
