// The findings as a Markdown prompt for a coding agent, and the panel's one-line grade.

// The lens's findings as a prompt for a coding agent: what to fix, where, and the house rules. One
// item per problem element, as in the panel (its other problems under "Also"); elements with the same
// main problem in the same file share an item, with a few of their texts to find them by.
export function agentPrompt(report, { page = '', root = '' } = {}) {
  const rel = (f) => (f ? (root && f.startsWith(root) ? f.slice(root.length) : f).replace(/^\//, '') : null);
  const owner = (w) => /^in ([^·]+)/.exec(w || '')?.[1]?.trim();
  const byElement = new Map();
  for (const i of report.issues || []) {
    if (!byElement.has(i.n)) byElement.set(i.n, []);
    byElement.get(i.n).push(i);
  }
  // Only elements with exactly the same problems share an item (so one element's extra colour fix isn't
  // implied for the others), and items carry the pin numbers shown on the page.
  const groups = new Map();
  for (const [main, ...also] of byElement.values()) {
    // "Background #e11d48 (not a token; closest: --destructive)", "Gradient background (use token colours in the gradient)".
    const extra = also.map((a) => { const c = /^Use a colour token(?: \(closest: (.+)\))?$/.exec(a.fix); return `${a.problem} (${c ? `not a token${c[1] ? `; closest: ${c[1]}` : ''}` : a.fix.replace(/^Use /, 'use ')})`; });
    const key = [main.change, main.fix, main.problem, main.file || main.where, ...extra].join('|');
    if (!groups.has(key)) groups.set(key, { main, also: new Set(extra), texts: [], pins: [], lines: new Set() });
    const g = groups.get(key);
    g.pins.push(main.n);
    if (main.line) g.lines.add(main.line);
    if (main.text && g.texts.length < 3 && !g.texts.includes(main.text)) g.texts.push(main.text);
  }
  const item = ({ main, also, texts, pins, lines }) => {
    const file = rel(main.file) && `${rel(main.file)}${lines.size ? `:${[...lines].sort((a, b) => a - b).join(', ')}` : ''}`;
    const at = [file, owner(main.where) && `in ${owner(main.where)}`].filter(Boolean).join(', ');
    const where = [at, texts.length && `elements: ${texts.map((t) => `"${t}"`).join(', ')}`].filter(Boolean).join('; ');
    return [
      `${pins.join(', ')}. ${main.fix}: ${main.problem}${pins.length > 1 ? ` (×${pins.length})` : ''}`,
      main.hint && `   - Note: ${main.hint}`,
      where && `   - Where: ${where}`,
      also.size && `   - Also: ${[...also].join('; ')}`,
    ].filter(Boolean).join('\n');
  };
  // With a change to compare against (shots.mjs reads it from git), problems already on the page before it
  // are listed apart: an agent fixes what its change brought, not the app shell around it.
  const all = [...groups.values()];
  const mine = all.filter((g) => g.main.change !== 'existing');
  const before = all.filter((g) => g.main.change === 'existing');
  const component = report.subject === 'component';
  const intro = component ? [
    "Fix the hard-coded colours and dummy text that the design system lens found in this library component's story.",
    '',
    ...(page ? [`Story: ${page}`] : []),
    '',
    'Rules:',
    "- Replace each raw colour with the design token that means the same thing (the suggested token is only the closest colour; check it fits). Tailwind classes with a token and an opacity (`bg-input/30`) are fine.",
    "- Keep the component's props, variants and behaviour; change only its styles (and the story's text).",
    '- The lens reads the rendered page with heuristics. If a finding is wrong (the colour is a token after all, or it comes from a package the library wraps), skip it and say why.',
    '',
  ] : [
    'Fix the design-system problems that the design system lens found on this page.',
    '',
    ...(page ? [`Page: ${page}`] : []),
    ...(report.coverage != null ? [`Score: ${report.coverage}% of the parts come from the component library; ${report.elementsToFix} element(s) to fix.`] : []),
    ...(report.unplaced ? ["This browser didn't show where the page's Server Components were written, so these aren't split into this change's problems and older ones: check each against `git diff` and leave the ones your change didn't write."] : []),
    '',
    'Rules:',
    "- Rebuild each part with the library's components. Read a component's docs before using it (through the design system's MCP if you have one, such as the Storybook MCP's `docs-show` or TDPXL's `get_item`; otherwise its source, stories or `.meta.json`); don't guess props.",
    report.palette === 'library'
      ? "- Use the library's colours, never new raw values. This library has no colour tokens as CSS variables, so colours were compared with the ones its components render on this page; use its theme values (the suggestion is the closest one), and skip a finding that is a theme colour after all."
      : '- Use design tokens for colours, never raw values. The suggested token is the closest one; check it fits the meaning.',
    "- Don't edit the library's own components to make this page pass.",
    "- Keep the page's content and behaviour. If no library component fits a part, leave it and say so.",
    "- If a flagged part is really a library component that just isn't documented as one yet (no story or docs entry), don't rebuild it: propose adding it to the library (its story or docs, with the repo's create-component skill if it has one) and ask the user first.",
    "- \"Not from the library\" means the lens can't tell which component a part should be (a <button> can be an action, a heatmap cell, a card or a tab). Choose the component that does the part's job; the one named is only a candidate. Never force a component onto a part to raise the score; if none fits, leave it and report it as a possible gap in the library.",
    "- The lens reads the rendered page with heuristics, so check each finding against the code before acting. If one points inside a library component (its own markup), or the fix would make the page worse (dropping an image, a skip link or other accessibility help), skip it and say why.",
    "- Afterwards, run the repo's `ds-audit` on the files you changed if it has one, and check the page again with the lens.",
    '',
  ];
  const out = [
    ...intro,
    `## To fix (${mine.length})`,
    ...(mine.length ? mine.map(item) : ['Nothing from this change.']),
  ];
  if (before.length) out.push('', `## Already there before this change (${before.length})`, "Not part of this task: these were on the page before the current change, in files or lines it didn't touch. Leave them unless the user asks, and mention them in your summary.", '', ...before.map(item));
  if (report.libraryNotes?.length) out.push('', '## For the library team (not part of this task)', ...report.libraryNotes.map((x) => `- ${x}`));
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

export function grade(coverage, issues = 0) {
  if (coverage == null) return { text: issues ? 'Needs fixes' : 'Nothing to measure', tone: issues ? 'bad' : 'neutral' };
  if (coverage >= 90 && !issues) return { text: 'All library', tone: 'good' };
  if (coverage >= 90) return { text: 'Library parts, some fixes', tone: 'warn' };
  if (coverage >= 60) return { text: 'Partly off-library', tone: 'warn' };
  return { text: 'Mostly off-library', tone: 'bad' };
}
