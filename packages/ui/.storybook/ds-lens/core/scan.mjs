// The scan: walks the rendered page and returns library parts and problems, each with its file.
import { CLICKABLE, NUMBERED, colourClasses, colourOverride, guessHint, libraryEquivalent, placeholderIn } from './rules.mjs';
import { gradientColours, nearestToken, onToken, parseRgb, toHex } from './colours.mjs';
import { fiberOf, fileOf, fillFiles, locOf, isComposite, isServer, ownerChain, ownerName, ownerOf, propsOf, sameSource, typeFiles, typeName, wantMaps, wantTypes, whereOf } from './source.mjs';

// Rows and cells the page passes into a library table (or items into a library list) are
// the slots it asks for, not custom UI.
const SLOT = /^(tr|td|th|thead|tbody|tfoot|li|option)$/;

// ---------- scan ----------

// The probe lives in the lens's own shadow root (custom properties inherit into it),
// so reading tokens doesn't mutate the page and re-trigger the observer.
function readTokens(probeParent) {
  const tokens = new Map();
  const probe = document.createElement('span');
  probe.style.display = 'none';
  probeParent.appendChild(probe);
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const r of rules) {
      if (!r.style || !/(^|,)\s*:root\b/.test(r.selectorText || '')) continue;
      for (const prop of r.style) {
        if (!prop.startsWith('--') || tokens.has(prop)) continue;
        probe.style.color = '';
        probe.style.color = `var(${prop})`;
        const c = getComputedStyle(probe).color;
        if (probe.style.color && parseRgb(c) && !/^rgba?\(0, 0, 0(, 0)?\)$/.test(c)) tokens.set(prop, c);
      }
    }
  }
  probe.remove();
  return tokens;
}

// The browser's default colours for a tag, read from a pristine element in the lens's own
// shadow root (page CSS doesn't reach it).
const uaCache = new Map();
function uaDefaults(tag, probeParent) {
  if (uaCache.has(tag)) return uaCache.get(tag);
  const el = document.createElement(tag);
  el.style.cssText = 'position:absolute;visibility:hidden;color:initial;all:revert';
  probeParent.appendChild(el);
  const cs = getComputedStyle(el);
  const d = { color: cs.color, backgroundColor: cs.backgroundColor, borderTopColor: cs.borderTopColor };
  el.remove();
  uaCache.set(tag, d);
  return d;
}

const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
// What a hand-drawn surface paints, for the finding's text: "background, border".
const paintWords = (cs) => [(parseRgb(cs.backgroundColor)?.a ?? 0) > 0 || /gradient\(/.test(cs.backgroundImage) ? 'background' : null,
  SIDES.some((x) => parseFloat(cs[`border${x}Width`]) > 0 && cs[`border${x}Style`] !== 'none') ? 'border' : null, cs.boxShadow !== 'none' ? 'shadow' : null].filter(Boolean).join(', ');
const painted = (cs) => (parseRgb(cs.backgroundColor)?.a ?? 0) > 0 || /gradient\(/.test(cs.backgroundImage)
  || SIDES.some((x) => parseFloat(cs[`border${x}Width`]) > 0 && cs[`border${x}Style`] !== 'none') || cs.boxShadow !== 'none';

// Visually hidden on purpose (sr-only text, a skip link until it's focused): not part of what the page shows.
const srOnly = (el) => {
  if (!el) return false;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return (r.width <= 1 && r.height <= 1) || /rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(cs.clip) || /inset\(50%\)/.test(cs.clipPath);
};
const MEDIA = 'img, video, canvas, picture, iframe, svg';
// A frame around an image (cover art, an avatar, a thumbnail with a placeholder colour) is content,
// not UI drawn by hand: most of its box is the media.
const mediaFrame = (el) => {
  if (el.matches(MEDIA)) return true;
  const r = el.getBoundingClientRect();
  const area = r.width * r.height;
  return area > 0 && [...el.querySelectorAll(MEDIA)].slice(0, 4).some((m) => { const b = m.getBoundingClientRect(); return b.width * b.height >= 0.85 * area; });
};

// What a custom part is, by its semantics, and the library components that usually do that job. The first
// one the library has becomes the fix ("Use Pagination"), so the advice names a real component.
const ROLE_FITS = [
  [(el) => el.matches('[role=button], [role=link]'), ['Button', 'Link'], 'guess'],
  [(el) => el.matches('[role=checkbox]'), ['Checkbox']],
  [(el) => el.matches('[role=radio]'), ['RadioGroup', 'Radio']],
  [(el) => el.matches('[role=slider]'), ['Slider']],
  [(el) => el.matches('[role=combobox]'), ['Combobox', 'Select']],
  [(el) => el.matches('nav, [role=navigation]') && /pag(e|ination)/i.test(`${el.getAttribute('aria-label') || ''} ${el.className}`), ['Pagination']],
  [(el) => el.matches('[role=tablist]'), ['Tabs']],
  [(el) => el.matches('[role=group], [role=toolbar], [role=radiogroup]') && el.querySelectorAll('button, [role=radio], input').length > 1, ['ToggleGroup', 'SegmentedControl', 'RadioGroup', 'ButtonGroup']],
  [(el) => el.matches('dialog, [role=dialog], [role=alertdialog]'), ['Dialog', 'AlertDialog', 'Modal', 'Sheet', 'Drawer']],
  [(el) => el.matches('[role=alert], [role=status]'), ['Alert', 'Banner', 'Callout', 'Toast']],
  [(el) => el.matches('[role=menu]'), ['DropdownMenu', 'Menu']],
  [(el) => el.matches('[role=listbox]'), ['Select', 'Combobox', 'Listbox']],
  [(el) => el.matches('[role=tooltip]'), ['Tooltip']],
  [(el) => el.matches('[role=progressbar], progress'), ['Progress', 'ProgressBar']],
  [(el) => el.matches('hr, [role=separator]'), ['Separator', 'Divider']],
  [(el) => el.matches('table, [role=table], [role=grid]'), ['Table', 'DataTable', 'DataGrid']],
  [(el) => el.matches('[role=switch]'), ['Switch', 'Toggle']],
  [(el) => !!el.querySelector('h1, h2, h3, h4, h5, h6, [role=heading]'), ['Card', 'Panel', 'Box'], 'guess'],
  [(el) => el.matches('span, small, mark') && (el.textContent || '').trim().length <= 24 && !el.querySelector('*:not(svg):not(path)'), ['Badge', 'Tag', 'Chip', 'Pill'], 'guess'],
];
// Returns { name, guess }: guess when the evidence (a role=button, a heading inside) fits many components.
export function fittingComponent(el, components) {
  const lower = new Map([...components].map((n) => [n.toLowerCase(), n]));
  for (const [test, names, guess] of ROLE_FITS) {
    if (!test(el)) continue;
    const hit = names.map((n) => lower.get(n.toLowerCase())).find(Boolean);
    if (hit) return { name: hit, guess: !!guess };
  }
  return null;
}

// subject: 'page' judges a screen (what's built from the library, plus colours and content);
// 'component' judges a library component's own story, where raw elements and custom drawing are the
// component's job: only its colours and text are checked, and there is no score.
// React content portaled out of the root (a dialog, a popover, an app's createPortal) is part of the page:
// body children outside the root that hold React-rendered elements. Storybook's own preview UI isn't React.
// Each element counts only when it belongs to the page's own React root: static markup and a separately
// mounted widget (its own createRoot) in the same host aren't the page.
const firstFiber = (c) => { if (fiberOf(c)) return fiberOf(c); const all = c.getElementsByTagName('*'); for (let i = 0; i < all.length && i < 5000; i++) { const f = fiberOf(all[i]); if (f) return f; } return null; };
const reactRoot = (f) => { while (f && f.tag !== 3) f = f.return; return f?.stateNode || null; };
const portalHosts = (root) => (root === document.body ? [] : [...document.body.children].filter((c) => !c.contains(root) && !root.contains(c)
  && !c.closest('[data-ds-lens]') && !/^(SCRIPT|STYLE|LINK|TEMPLATE|NOSCRIPT)$/.test(c.tagName)));

export function scan({ root, components, files = [], fileNames = new Map(), probeParent, subject = 'page' }) {
  const DS = new Set(components);
  wantMaps.clear();
  wantTypes.clear();
  const tokens = readTokens(probeParent);
  let tokenRgbs = [...tokens.values()].map(parseRgb).filter(Boolean);
  const onTok = (v) => onToken(v, tokenRgbs);
  const mine = reactRoot(firstFiber(root));
  const portaled = mine ? portalHosts(root).flatMap((h) => [h, ...h.querySelectorAll('*')]).filter((el) => { const f = fiberOf(el); return f && reactRoot(f) === mine; }) : [];
  const els = [...root.querySelectorAll('*'), ...portaled].filter((el) => {
    if (el.closest('[data-ds-lens]')) return false; // the lens's own launcher and overlay
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    return !srOnly(el) && !srOnly(el.parentElement);
  });

  const fibers = els.map(fiberOf);
  const result = { status: 'ok', items: [], library: {}, libraryNotes: [], tokens: tokens.size, components: DS.size };
  if (!fibers.some(Boolean)) return { ...result, status: 'no-react' };
  if (!fibers.some((f) => f && f._debugOwner)) return { ...result, status: 'no-dev' };

  const chains = fibers.map(ownerChain);
  fillFiles(chains);
  // Library membership by source file when the dev server shows source paths, else by name.
  const byFile = files.length > 0 && chains.some((c) => c.some((o) => sameSource(o.file, files)));
  const inPkg = (o) => /\/node_modules\//.test(o.file || '');
  // A library component's internals count as library even without a story of their own (a
  // Toggle under ToggleGroupItem, a private helper): a component whose JSX was written inside the
  // library component that rendered it. App code passed in (children, render props) was written in
  // the app's file, so it stays the app's.
  // shortcut: an app component passed as a type (`<DataTable cell={StatusCell}>`) is rendered from the
  // library's own file and counts as library; tell them apart by props if that hides real problems.
  const markLib = (chain) => {
    let above = null;
    for (let j = chain.length - 1; j >= 0; j--) {
      const o = chain[j];
      o.lib = byFile && o.file ? sameSource(o.file, files) : DS.has(o.name);
      if (!o.lib && byFile && above?.lib && o.file && !inPkg(o) && o.site && o.site === above.file) o.lib = true;
      if (!inPkg(o)) above = o;
    }
    return chain;
  };
  chains.forEach(markLib);
  const isLib = (o) => o.lib ?? (byFile && o.file ? sameSource(o.file, files) : DS.has(o.name));
  // Package components (next/link, a chart, a map, a headless UI primitive) are transparent: what they
  // render belongs to the component that used them. Their own raw tags aren't the page's to replace.
  const isPkg = (o) => byFile && inPkg(o) && !isLib(o);
  const info = new Map();
  const pkgPath = (f) => /\/node_modules\//.test(f || '');
  const insideLibrary = (fiber) => {
    for (let g = fiber?.return, n = 0; g && n < 60; g = g.return, n++) {
      if (!isComposite(g)) continue;
      const file = typeFiles.get(g.type);
      if (file ? sameSource(file, files) : DS.has(typeName(g.type))) return true;
      if (file && !pkgPath(file)) return false;
    }
    return false;
  };
  const nameOf = (o) => (DS.has(o.name) ? o.name : (o.file && [...fileNames].find(([f]) => sameSource(o.file, [f]))?.[1]) || o.name);
  els.forEach((el, i) => {
    const pkg = chains[i].findIndex((o) => !isPkg(o));
    let chain = pkg > 0 ? chains[i].slice(pkg) : chains[i];
    // JSX written in app code belongs to the app even when a library component calls the function that
    // creates it (a render prop, a cell renderer): its owner is the library, its source isn't.
    if (byFile && chain[0]?.lib) {
      const site = fileOf(fibers[i], 'site');
      if (site && !pkgPath(site) && !sameSource(site, files) && !chain.some((o) => o.lib && o.file === site)) {
        const k = chain.findIndex((o) => !o.lib && !inPkg(o));
        if (k > 0) chain = chain.slice(k);
      }
    }
    // The library components the element sits in: by file, the run of library owners from the
    // nearest one (app code a library renders through a render prop isn't library); by name,
    // any library component above (internals have names the manifest doesn't list).
    let run = [];
    if (byFile) { let k = 0; while (k < chain.length && isLib(chain[k])) k++; run = chain.slice(0, k); }
    else { const k = chain.findIndex(isLib); if (k >= 0) { let e = k; while (e + 1 < chain.length && isLib(chain[e + 1])) e++; run = chain.slice(k, e + 1); } }
    // A library component that renders its child in place (Radix asChild, a Slot, `as`, cloneElement)
    // owns nothing: the child was written by the page. It is the nearest component above the element in
    // the render tree, with no other element in between.
    let slotted = false;
    if (!run.length && fibers[i]) {
      for (let f = fibers[i].return, n = 0; f && n < 25 && f.tag !== 5 && f.tag !== 3 && f.tag !== 4; f = f.return, n++) {
        if (!isComposite(f)) continue;
        const name = typeName(f.type), file = typeFiles.get(f.type);
        if (byFile && file ? sameSource(file, files) : DS.has(name)) { run = [{ name, file, fiber: f, lib: true, site: fileOf(f, 'site') }]; slotted = true; break; }
        if (byFile && file && !pkgPath(file)) break; // an app component draws this element itself
      }
    }
    const outer = run[run.length - 1]; // the instance the page created, with the props it passed
    const callIdx = chain.indexOf(outer) + 1;
    info.set(el, {
      owner: chain[0]?.name || null, ownerLib: !!chain[0] && isLib(chain[0]),
      inLibrary: run.length ? run.find((o) => DS.has(o.name))?.name || nameOf(run[0]) : null,
      override: outer ? colourOverride(propsOf(outer.fiber)) || (slotted && colourOverride(propsOf(chains[i][0]?.fiber))) || null : null, chain, inPackage: pkg > 0,
      // The props the page wrote: on the library instance, and on a child it renders in place (asChild).
      pageProps: outer ? [propsOf(outer.fiber), slotted ? propsOf(chains[i][0]?.fiber) : null] : [],
      // An owner whose source is unknown, rendered inside a library component (a headless part of a
      // popup): the library's business, not flagged. Elsewhere an unknown owner is judged as page code.
      unknown: byFile && !!chain[0] && !chain[0].file && !chain[0].lib && insideLibrary(fibers[i]),
      // The library instance this element belongs to, counted once per instance as a library part.
      instance: outer ? { fiber: outer.fiber, name: nameOf(outer), file: outer.file } : null,
      // Where the page wrote that instance: an override's fix goes there, not into the library.
      callSite: outer ? { file: outer.site || chain[callIdx]?.file || null, line: outer.site ? outer.siteLine : null, owner: chain[callIdx]?.name || null } : null,
      // Where the element's own JSX was written, with its line when a source map gives one.
      loc: fibers[i] ? locOf(fibers[i], 'site') : null,
    });
  });
  // The screen and anything wrapping it (story render, framework wrappers) own the
  // top-level elements; they may lay things out but aren't "custom UI".
  const screen = new Set();
  for (const top of [...root.children].filter((c) => !c.closest('[data-ds-lens]'))) for (const o of info.get(top)?.chain ?? markLib(ownerChain(fiberOf(top)))) if (o.name && !isLib(o)) screen.add(o.name);
  const inLibrarySlot = (el) => { let e = el; while (e && SLOT.test(e.tagName.toLowerCase()) && !info.get(e)?.ownerLib) e = e.parentElement; return e !== el && !!info.get(e)?.ownerLib; };

  // A library whose tokens live in a JS theme (styled-components, Emotion, MUI without CSS variables) has
  // no colour custom properties. Then the colours the library's own components render are the palette:
  // a colour the library uses is on-brand, one it never uses is raw.
  result.palette = 'tokens';
  const suggest = new Map(tokens);
  if (tokenRgbs.length < 4) {
    const seen = new Map();
    for (const el of els) {
      if (!info.get(el)?.inLibrary) continue;
      const cs = getComputedStyle(el);
      // A colour the page set on the instance isn't the library's: leave out each overridden property.
      const set = (what) => info.get(el).pageProps.some((p) => colourOverride(p, what));
      // Text colour is inherited: only an element that changes it sets one of its own.
      const ownText = cs.color !== (el.parentElement && getComputedStyle(el.parentElement).color);
      for (const v of [set('Text') || !ownText ? null : cs.color, set('Background') ? null : cs.backgroundColor, ...(set('Border') ? [] : SIDES.filter((x) => parseFloat(cs[`border${x}Width`]) > 0).map((x) => cs[`border${x}Color`]))]) { const c = parseRgb(v); if (c && c.a > 0) seen.set(`${c.r},${c.g},${c.b}`, c); }
    }
    if (seen.size) { tokenRgbs = [...tokenRgbs, ...seen.values()]; result.palette = 'library'; }
    // Suggestions then name the library's colour ("the library's #2563eb"), there being no token name.
    for (const c of seen.values()) { const v = `rgb(${c.r}, ${c.g}, ${c.b})`; suggest.set(`the library's ${toHex(v)}`, v); }
  }

  const rootBox = root.getBoundingClientRect();
  const flagged = new Map(); // element -> Set of kinds
  const flag = (el, kind) => { if (!flagged.has(el)) flagged.set(el, new Set()); flagged.get(el).add(kind); };
  const customOwners = new Map(); // custom component name -> its outermost painted elements
  const screenPainted = []; // surfaces the screen draws itself (checked after colours)
  const hand = new Set();
  const where = new Map();
  const counted = new Map(); // library instance fiber -> its first (outermost) element
  // The part an instance belongs to, from one walk up the render tree: CardContent belongs to its Card, a
  // Select's trigger and portaled popup to the Select (or to the headless package root named after it, which
  // shadcn re-exports as Select). The walk passes through context providers and components whose source is
  // unknown, and stops at an app component, another library component, or another instance of the same one.
  const typeFileCache = new Map();
  const typeFileOf = (g) => {
    if (typeFiles.get(g.type)) return typeFiles.get(g.type);
    if (!typeFileCache.has(g.type)) { const o = g.child && ownerOf(g.child); typeFileCache.set(g.type, o && (o === g || o === g.alternate) ? fileOf(g.child, 'owner') : null); }
    return typeFileCache.get(g.type);
  };
  const canon = new Map(); // a fiber and its alternate are one node
  const nodeOf = (f) => canon.get(f) || canon.get(f.alternate) || (canon.set(f, f), f);
  // A root instance (the component named after the library entry: Card, Select) is its own part. A sub-part
  // (CardContent, SelectTrigger) joins the nearest root above it from the same file, else the outermost
  // headless package root named after it (Base UI's SelectRoot, which shadcn re-exports as Select).
  // The entry a part belongs to is the component its file is named for (card.tsx: Card), even when the
  // list also names the sub-part (CardHeader).
  const entryOf = (inst) => (inst.file && [...fileNames].find(([f]) => sameSource(inst.file, [f]))?.[1]) || inst.name;
  const partKey = (inst, el) => {
    const root = entryOf(inst);
    // A Server Component has no render tree here: a sub-part joins the nearest root instance around it in the page.
    if (isServer(inst.fiber)) {
      if (inst.fiber.name === root) return inst.fiber;
      for (let a = el.parentElement; a; a = a.parentElement) {
        const up = info.get(a)?.instance;
        if (up?.fiber && entryOf(up) === root && ownerName(up.fiber) === root) return isServer(up.fiber) ? up.fiber : nodeOf(up.fiber);
      }
      return inst.fiber;
    }
    if (typeName(inst.fiber.type) === root) return nodeOf(inst.fiber);
    let key = inst.fiber;
    for (let f = inst.fiber.return, n = 0; f && n < 60; f = f.return, n++) {
      if (!isComposite(f)) continue;
      const file = typeFileOf(f);
      if (!file) continue;
      if (inst.file && sameSource(file, [inst.file])) { if (typeName(f.type) === root) { key = f; break; } continue; }
      if (pkgPath(file)) { if (inst.name && (typeName(f.type) || '').startsWith(inst.name)) key = f; continue; }
      break;
    }
    return nodeOf(key);
  };
  const seenParts = new Set();

  for (const el of els) {
    const { owner, ownerLib, inLibrary, inPackage, unknown } = info.get(el);
    const tag = el.tagName.toLowerCase();
    const cs = getComputedStyle(el);
    where.set(el, whereOf(info.get(el).chain[0]?.file, owner));

    // Library parts: each library instance the page placed, counted once at its outermost element. A
    // sub-part inside an instance from the same file (CardContent in Card) is part of that instance.
    const inst = info.get(el).instance;
    if (inst && inst.fiber && !counted.has(inst.fiber)) {
      counted.set(inst.fiber, el);
      const key = partKey(inst, el);
      const nested = seenParts.has(key);
      seenParts.add(key);
      if (!nested) {
        result.library[inst.name] = (result.library[inst.name] || 0) + 1;
        result.items.push({ el, kind: 'ds', title: inst.name });
      }
    }
    const judgeParts = subject === 'page';
    // An owner whose source couldn't be found is unknown, not app code: when unsure, don't flag.
    if (judgeParts && !inLibrary && !inPackage && !unknown) {
      // The control's behaviour, not just its tag: a checkbox, a multi-select listbox.
      const kind = tag === 'input' ? (el.type || 'text') : tag === 'select' && (el.multiple || el.size > 1) ? 'listbox' : '';
      const use = tag === 'input' && /^(hidden|image)$/i.test(kind) ? null : libraryEquivalent(tag, DS, kind);
      const what = tag === 'input' ? `<input type="${kind}">` : kind === 'listbox' ? `<select${el.multiple ? ' multiple' : ''}> (a list box)` : `<${tag}>`;
      const guess = use && (tag === 'button' || (tag === 'input' && CLICKABLE.test(kind)));
      if (use) { hand.add(el); flag(el, 'hand'); result.items.push(guess ? { el, kind: 'hand', title: 'Not from the library', detail: `Plain ${what}`, hint: guessHint(use) } : { el, kind: 'hand', title: `Use ${use}`, detail: `Plain ${what}`, component: use }); }
    }
    // Custom components only count when they draw UI themselves; composing library
    // components (a screen section, a dialog built from Dialog + Input) is fine.
    if (judgeParts && owner && !ownerLib && !inLibrary && !unknown && !screen.has(owner) && !hand.has(el) && painted(cs) && !inLibrarySlot(el) && !mediaFrame(el)) {
      if (!customOwners.has(owner)) customOwners.set(owner, []);
      const list = customOwners.get(owner);
      if (!list.some((x) => x.contains(el))) list.push(el);
    }
    // The screen itself drawing a surface (a card, a banner) is custom UI too, except page
    // backgrounds and wrappers around most of the page (decorators, app shells).
    if (judgeParts && owner && screen.has(owner) && !hand.has(el) && painted(cs) && !inLibrarySlot(el) && !mediaFrame(el)) {
      const b = el.getBoundingClientRect();
      if (b.width * b.height < 0.6 * rootBox.width * rootBox.height) screenPainted.push(el);
    }

    // On raw elements, colours equal to the browser's own defaults for that tag are noise
    // (the fix, using the library component, replaces them); colours the author set count.
    {
      const pcs = el.parentElement ? getComputedStyle(el.parentElement) : null;
      const ua = hand.has(el) ? uaDefaults(tag, probeParent) : null;
      const authored = (prop, v) => !ua || ua[prop] !== v;
      const bad = [];
      if (pcs && cs.color !== pcs.color && !onTok(cs.color) && authored('color', cs.color)) bad.push(['Text', cs.color]);
      if (!onTok(cs.backgroundColor) && authored('backgroundColor', cs.backgroundColor)) bad.push(['Background', cs.backgroundColor]);
      // A gradient between token colours (from-primary/10 to-transparent) is on-token; one with a raw stop isn't.
      if (/gradient\(/.test(cs.backgroundImage) && gradientColours(cs.backgroundImage).some((c) => !onTok(c))) bad.push(['Gradient', null]);
      // Every side: a divider is often only a bottom or left border. One finding per distinct colour.
      const borders = new Set(SIDES.filter((x) => parseFloat(cs[`border${x}Width`]) > 0 && cs[`border${x}Style`] !== 'none').map((x) => cs[`border${x}Color`]));
      for (const c of borders) if (!onTok(c) && c !== cs.color && authored('borderTopColor', c)) bad.push(['Border', c]);
      const { pageProps } = info.get(el);
      for (const [what, v] of bad) {
        const override = inLibrary ? pageProps.map((p) => colourOverride(p, what === 'Gradient' ? 'Gradient' : what)).find(Boolean) || null : null;
        const token = v ? nearestToken(v, suggest, what) : null;
        const sw = { what, value: v, hex: v ? toHex(v) : null, token, tokenValue: token ? suggest.get(token) : null };
        // Inside a library component it's the library's problem, not this screen's.
        // Pure black text on form controls and dialogs is usually the browser default: nobody wrote it.
        const unset = what === 'Text' && v === 'rgb(0, 0, 0)' ? ' (browser default; the component sets no colour)' : '';
        // On a component's own story the library component is the subject, so its colours are the findings.
        if (inLibrary && !override && judgeParts) result.libraryNotes.push({ component: inLibrary, text: v ? `${what} ${sw.hex}${unset}${token ? ` (closest token: ${token})` : ''}` : `${what} background` });
        else {
          flag(el, 'token');
          const via = inLibrary && override ? ` set on ${inLibrary} (${override})` : inLibrary && !judgeParts ? ` in ${inLibrary}` : '';
          result.items.push({ el, kind: 'token', title: v ? (token ? `Use a colour token (closest: ${token})` : 'Use a colour token') : 'Use token colours in the gradient', detail: v ? `${what} ${sw.hex}${via}` : `Gradient background${via}`, swatch: v ? sw : null, atCall: !!(inLibrary && override) });
        }
      }
    }

    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ');
    // Filler phrases anywhere in an element's own text. A numbered label ("Item 3") is filler only when it is
    // a whole block's text, read across its inline children (`Item <strong>3</strong>`), not part of a sentence.
    const wholeBlock = !cs.display.startsWith('inline') && NUMBERED.test(el.textContent || '') && [...el.children].every((c) => getComputedStyle(c).display.startsWith('inline'));
    const m = placeholderIn(own, '') || (wholeBlock ? el.textContent.trim() : null) || placeholderIn(el.getAttribute('placeholder') || '');
    if (m) { flag(el, 'placeholder'); result.items.push({ el, kind: 'placeholder', title: 'Use realistic content', detail: `“${m}”` }); }
  }
  // The fix names the library component that does this job when the part's semantics show one;
  // otherwise it says so, instead of implying a component exists.
  const customItem = (el, detail) => {
    const use = fittingComponent(el, DS);
    if (use?.guess) return { el, kind: 'custom', title: 'Not from the library', detail, hint: use.name === 'Button' ? guessHint('Button') : `Maybe ${use.name}; use the library component that does its job, or none (a gap to report)` };
    return use ? { el, kind: 'custom', title: `Use ${use.name}`, detail, component: use.name }
      : { el, kind: 'custom', title: 'Build it from library components', detail, hint: 'No library component matches its role; if none fits, propose one to the library team' };
  };
  for (const [name, list] of customOwners) for (const el of list) {
    flag(el, 'custom');
    result.items.push(customItem(el, `${name} draws its own UI (${paintWords(getComputedStyle(el))})`));
  }
  // A surface the screen paints itself is custom UI even when its colours are also off-token
  // (those show as "Also:" on the same row). Only the outermost surface counts.
  for (const el of screenPainted) {
    const k = flagged.get(el);
    // Inside a plain-HTML element (a row of a raw <table>), "use the component" already covers it.
    const insideHand = [...hand].some((h) => h !== el && h.contains(el));
    if ((k && k.has('hand')) || insideHand || screenPainted.some((x) => x !== el && x.contains(el))) continue;
    flag(el, 'custom');
    result.items.push(customItem(el, `${info.get(el).owner} draws its own surface (${paintWords(getComputedStyle(el))})`));
  }
  for (const it of result.items) {
    const call = it.atCall ? info.get(it.el)?.callSite : null;
    it.where = call ? whereOf(call.file, call.owner) : where.get(it.el) || null;
    it.file = call ? call.file : info.get(it.el)?.chain[0]?.file || null;
    const loc = info.get(it.el)?.loc;
    it.line = call ? call.line ?? null : loc && loc.file === it.file ? loc.line : null;
    // The classes or value behind a colour finding, to find the line that wrote it (a status map entry).
    if (it.kind === 'token') it.evidence = [...new Set([...(it.atCall ? colourClasses(/^class (.+)$/.exec(info.get(it.el)?.override || '')?.[1]) : colourClasses(it.el.getAttribute('class'))), it.swatch?.hex?.split(' ')[0]].filter(Boolean))];
  }
  // Where the page wrote an element (for findings from other tools, like axe): inside a library
  // component, the place the page used that component; else the element's own JSX.
  result.locate = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const x = info.get(e);
      if (!x) continue;
      if (x.callSite?.file && x.instance) return { file: x.callSite.file, line: x.callSite.line ?? null };
      const file = x.chain[0]?.file || null;
      return { file, line: x.loc && x.loc.file === file ? x.loc.line : null };
    }
    return null;
  };
  // An absolute path (source maps, the live manifest) that ends in a repo-relative library file gives
  // the repo root, so paths in the agent prompt can be relative.
  outer: for (const c of chains) for (const o of c) {
    const f = o.file && files.find((x) => o.file !== x && o.file.endsWith(x));
    if (f) { result.root = o.file.slice(0, -f.length); break outer; }
  }

  // Score: library component instances out of all the parts that matter (library parts
  // plus elements to fix). Plain text and layout are neutral. Both numbers are shown.
  // Only plain-HTML and custom-UI elements are parts that don't come from the library;
  // hard-coded colours and dummy text are problems inside parts, counted separately.
  const parts = Object.values(result.library).reduce((a, b) => a + b, 0);
  const offLibrary = [...flagged.values()].filter((k) => k.has('hand') || k.has('custom')).length;
  result.parts = { library: parts, offLibrary, otherIssues: flagged.size - offLibrary, toFix: flagged.size };
  // A component story has no score: the component is the library, so "how much is library" means nothing there.
  result.coverage = subject === 'page' && parts + offLibrary ? Math.round((parts / (parts + offLibrary)) * 100) : null;
  result.subject = subject;
  result.wantMaps = [...wantMaps];
  result.wantTypes = [...wantTypes];
  result.matchedBy = byFile ? 'file' : 'name';
  return result;
}
