// The on-page panel: outlines, numbered pins, the problem list and "Copy fixes for an agent".
import { DS_COLOR, KINDS, SEVERITY } from './rules.mjs';
import { agentPrompt, grade } from './prompt.mjs';
import { componentFileNames, componentFiles, componentNames, libraryEntries, storyIds, withIndex } from './manifest.mjs';
import { loadChunkMaps, resolveTypes } from './source.mjs';
import { scan } from './scan.mjs';
import { changeOf } from './changes.mjs';
import { CSS, ICON } from './panel-style.mjs';

export const UNPLACED = "This browser doesn't show where Server Components were written, so the lens can't tell this change's problems from older ones here. Open the page in Chrome or Edge to see them split.";

// Places pin positions so none overlap: a pin that would land on another moves right.
export function placePins(points, size = 22) {
  const placed = [];
  return points.map((p) => {
    let x = Math.max(2, p.x);
    const y = Math.max(2, p.y);
    while (placed.some((q) => Math.abs(q.x - x) < size && Math.abs(q.y - y) < size)) x += size;
    placed.push({ x, y });
    return { x, y };
  });
}

const COPY_LABEL = 'Copy fixes for an agent';
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const shortcutHtml = () => (isMac() ? '<kbd>⌥</kbd> <kbd>⇧</kbd> <kbd>L</kbd>' : '<kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>L</kbd>');
const shortcutText = () => (isMac() ? '⌥⇧L' : 'Alt+Shift+L');

export function mountLens({ root = '#storybook-root', components, manifest, quickManifestUrl, manifestUrl = './manifests/components.json', storyLink = (id) => ({ href: `./?path=/story/${id}`, target: '_top' }), onClose, subject = 'page', entryId } = {}) {
  // A value, or a function read at every scan (Storybook reuses one lens across stories). A component story
  // is only judged as one when its component is a library entry (an app screen's story can name a component too).
  const subjectNow = () => {
    const s = (typeof subject === 'function' ? subject() : subject) || 'page';
    const id = typeof entryId === 'function' ? entryId() : entryId;
    return s === 'component' && id && state.libIds.size && !state.libIds.has(id) ? 'page' : s;
  };
  const host = document.createElement('div');
  host.id = 'ds-lens';
  host.setAttribute('data-ds-lens', '');
  const shadow = host.attachShadow({ mode: 'open' });
  // .live announces "Copied" to screen readers.
  shadow.innerHTML = `<style>${CSS}</style><div class="layer"></div><div class="live" role="status" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"></div>`;
  const layer = shadow.querySelector('.layer');
  // A manual popover sits in the top layer, so modal dialogs don't cover the lens.
  const topLayer = 'showPopover' in host;
  if (topLayer) { host.popover = 'manual'; host.style.cssText = 'margin:0;padding:0;border:0;background:none;overflow:visible;inset:0 auto auto 0;width:0;height:0;'; }
  document.body.appendChild(host);
  if (topLayer) host.showPopover();

  // Panel preferences are a per-browser convenience; `collapsed` is only remembered once the user chose.
  const saved = (() => { try { return JSON.parse(localStorage.getItem('ds-lens')) || {}; } catch { return {}; } })();
  const state = {
    hidden: new Set(saved.hidden || []), collapsed: saved.collapsed, left: saved.left, showLibrary: saved.showLibrary !== false, onlyNew: !!saved.onlyNew,
    panel: saved.panel || 'shown', names: components || null, files: [], fileNames: new Map(), libIds: new Set(), storyIds: new Map(), error: null, result: null, targets: [],
  };
  const save = () => {
    try { localStorage.setItem('ds-lens', JSON.stringify({ ...saved, collapsed: state.collapsed, left: state.left, showLibrary: state.showLibrary, onlyNew: state.onlyNew, hidden: [...state.hidden] })); } catch {}
  };
  let timer = 0;
  let raf = 0;

  const rootEl = () => (typeof root === 'string' ? document.querySelector(root) : root) || document.body;

  async function loadNames() {
    if (state.names) return;
    const apply = (json) => { state.names = componentNames(json); state.files = componentFiles(json); state.fileNames = componentFileNames(json); state.storyIds = storyIds(json); state.libIds = new Set(libraryEntries(json).map((c) => c.id).filter(Boolean)); };
    if (manifest) { apply(manifest); return; }
    // The live manifest plus the story index next to it (which stories name a component, and its file).
    const live = async () => {
      const res = await fetch(manifestUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const index = await fetch(new URL('../index.json', new URL(manifestUrl, location.href))).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      return withIndex(await res.json(), index);
    };
    // storybook dev can take many seconds to build the live manifest (react-docgen-typescript redoes it
    // per request): start from the committed components.json, then switch to the live one when it arrives.
    if (quickManifestUrl) {
      const quick = await fetch(quickManifestUrl).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (quick && componentNames(quick).length) {
        apply(quick);
        // Keep components.json's names the live manifest lacks (a file's other exports, read from source).
        live().then((json) => {
          if (!json || !componentNames(json).length || !host.isConnected) return;
          apply(json);
          for (const [n, id] of storyIds(quick)) if (!state.storyIds.has(n)) { state.storyIds.set(n, id); state.names.push(n); }
          schedule();
        }).catch(() => {});
        return;
      }
    }
    try {
      apply(await live());
    } catch (e) {
      state.error = `Couldn't load the components manifest (${manifestUrl}): ${e.message}. Turn on features.componentsManifest in .storybook/main.`;
      state.names = [];
    }
  }

  function bringToFront() {
    if (topLayer && host.matches(':popover-open')) { host.hidePopover(); host.showPopover(); }
  }

  // One row and one pin per element, coloured by its most serious problem and numbered
  // in list order (by severity, then page order), so the list reads 1..n top to bottom.
  function group(r) {
    const byEl = new Map();
    for (const it of r.items) {
      if (it.kind === 'ds') continue;
      if (!byEl.has(it.el)) byEl.set(it.el, { el: it.el, issues: [] });
      byEl.get(it.el).issues.push(it);
    }
    const order = [...byEl.keys()];
    // With a change to compare against, the change's problems come first (numbered 1..n), then the ones
    // that were already there. An element is the change's when any of its problems is.
    const old = (t) => (t.change === 'existing' ? 1 : 0);
    const all = [...byEl.values()].map((t) => {
      t.issues.sort((a, b) => SEVERITY.indexOf(a.kind) - SEVERITY.indexOf(b.kind));
      t.kind = t.issues[0].kind;
      t.change = t.issues.some((x) => x.change === 'new') ? 'new' : t.issues[0].change ?? null;
      return t;
    });
    // "New issues only" mode, offered only when findings could be split: older problems leave the page,
    // the list, the counts and the copied prompt.
    state.canSplit = state.splitReady || all.some((t) => t.change);
    const isNew = (t) => !state.clean && t.change !== 'existing';
    state.newCount = all.filter(isNew).length;
    state.allCount = all.length;
    state.hiddenOld = state.canSplit && state.onlyNew ? all.length - state.newCount : 0;
    const targets = all.filter((t) => !state.hiddenOld || isNew(t)).sort((a, b) => old(a) - old(b) || SEVERITY.indexOf(a.kind) - SEVERITY.indexOf(b.kind) || order.indexOf(a.el) - order.indexOf(b.el));
    targets.forEach((t, i) => { t.n = i + 1; });
    // Identical problems (same fix, same detail, same other problems) share one row.
    const key = (t) => [t.issues[0].file, ...t.issues.map((x) => `${x.title}|${x.detail}`)].join('&');
    const buckets = targets.some((t) => t.change) ? ['new', 'existing'] : [null];
    const sections = buckets.flatMap((change) => SEVERITY.map((kind) => {
      const rows = [];
      for (const t of targets.filter((x) => x.kind === kind && (!change || (x.change === 'existing') === (change === 'existing')))) {
        const same = rows.find((r) => key(r.targets[0]) === key(t));
        if (same) same.targets.push(t); else rows.push({ targets: [t] });
      }
      return { kind, change, rows, count: rows.reduce((a, r) => a + r.targets.length, 0) };
    }));
    const wheres = new Set(targets.map((t) => t.issues[0].where));
    return { targets, sections, sharedWhere: wheres.size === 1 ? [...wheres][0] : null };
  }

  // Library outlines go on outermost components only; nested ones appear on hover.
  function outermostLibrary(r) {
    const ds = r.items.filter((it) => it.kind === 'ds');
    const els = new Set(ds.map((it) => it.el));
    return ds.filter((it) => { for (let n = it.el.parentElement; n; n = n.parentElement) if (els.has(n)) return false; return true; });
  }

  // Unless the user moved it, the panel goes to the side that covers fewer problems.
  function pickSide(targets) {
    if (state.left !== undefined) return state.left;
    const w = Math.min(356, innerWidth - 16);
    const h = Math.min(560, innerHeight * 0.7);
    const covered = (left) => targets.filter((t) => {
      const b = t.el.getBoundingClientRect();
      const x0 = left ? 16 : innerWidth - w;
      return b.right > x0 && b.left < x0 + w && b.bottom > innerHeight - h;
    }).length;
    return covered(true) < covered(false);
  }

  function draw() {
    const r = state.result;
    // Pages change all the time (live data, inline styles); a redraw keeps the panel's
    // scroll position and keyboard focus so the user isn't thrown back to the top.
    const prevScroll = layer.querySelector('.body')?.scrollTop || 0;
    const focused = shadow.activeElement;
    const focusKey = focused && (focused.dataset.act || focused.dataset.kind || focused.dataset.row);
    layer.innerHTML = '';
    layer.classList.remove('focusing'); // a redraw drops any row hover; nothing stays faded
    hoverBox = null;
    const g = r && r.status === 'ok' ? group(r) : { targets: [], sections: [], sharedWhere: null };
    state.targets = g.targets;
    if (r?.status === 'ok' && state.showLibrary) for (const it of outermostLibrary(r)) it.box = boxFor(it.el, 'ds', DS_COLOR, 'solid', it.title);
    const pins = [];
    for (const t of g.targets) {
      // A pin shows with its row: each element is listed (and filtered) under its main problem.
      const visible = t.issues;
      t.box = null;
      t.pin = null;
      if (state.hidden.has(t.kind)) continue;
      const k = KINDS[t.kind];
      t.box = boxFor(t.el, `issue${k.line === 'double' ? ' double' : ''}${t.change === 'existing' ? ' old' : ''}`, k.color, k.line);
      if (!t.box) continue;
      const b = t.el.getBoundingClientRect();
      pins.push({ t, k, visible, x: b.left + scrollX - 16, y: b.top + scrollY - 12 });
    }
    // Pins sit on each element's top-left corner; pins sharing a corner line up side by side.
    placePins(pins).forEach((pos, i) => {
      const { t, k, visible } = pins[i];
      const pin = document.createElement('button');
      pin.className = `pin${t.change === 'existing' ? ' old' : ''}`; pin.textContent = t.n;
      pin.style.cssText = `left:${pos.x}px;top:${pos.y}px;--c:${k.color};--ink:${k.ink}`;
      pin.title = visible.map((x) => `${x.detail} → ${x.title}`).join('\n');
      pin.setAttribute('aria-label', `Problem ${t.n}: ${pin.title}`);
      pin.onclick = () => focusTarget(t.n);
      layer.appendChild(pin);
      t.pin = pin;
    });
    if (state.panel !== 'hidden') {
      layer.appendChild(card(r, g.sections, g.sharedWhere));
      const body = layer.querySelector('.body');
      if (body && prevScroll) body.scrollTop = prevScroll;
      if (focusKey) layer.querySelector(`[data-act="${focusKey}"], [data-kind="${focusKey}"], [data-row="${focusKey}"]`)?.focus({ preventScroll: true });
    }
  }

  function boxFor(el, cls, color, line, tipText) {
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) return null;
    const box = document.createElement('div');
    box.className = `box ${cls}`;
    box.style.cssText = `left:${b.left + scrollX}px;top:${b.top + scrollY}px;width:${b.width}px;height:${b.height}px;--c:${color};--line:${line}`;
    if (tipText) { const tip = document.createElement('span'); tip.className = 'tip'; tip.textContent = tipText; box.appendChild(tip); }
    layer.appendChild(box);
    return box;
  }

  const highlight = (n, on) => {
    layer.classList.toggle('focusing', on);
    const t = state.targets[n - 1];
    for (const el of [t?.box, t?.pin]) el?.classList.toggle('active', on);
  };

  function card(r, sections, sharedWhere) {
    const el = document.createElement('section');
    const issueCount = state.targets.length;
    const oldCount = state.targets.filter((t) => t.change === 'existing').length;
    const notes = r?.libraryNotes ? [...new Set(r.libraryNotes.map((n) => `${n.component}: ${n.text}`))] : [];
    const collapsed = state.collapsed ?? ((issueCount === 0 && !state.hiddenOld) || innerHeight < 560 || innerWidth < 600);
    el.className = `card${collapsed ? ' collapsed' : ''}${pickSide(state.targets) ? ' left' : ''}`;
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Design system lens');
    // A component story has no score; say what was checked, so a clean one doesn't look unscanned.
    const g = r?.subject === 'component'
      ? { text: issueCount ? 'Component colours and text' : 'Component: colours and text use tokens', tone: issueCount ? 'bad' : 'good' }
      : grade(r?.coverage, issueCount);
    const msg = state.error || (r?.status === 'no-react' ? 'No React components found on this page. The lens supports React for now.'
      : r?.status === 'no-dev' ? 'This looks like a production build, which strips component names. Open the lens in the development server (storybook dev).' : null);
    const sub = msg ? 'Not available here' : `${g.text} · ${issueCount ? (oldCount ? `${issueCount - oldCount}\u00a0new, ${oldCount}\u00a0already\u00a0there` : `${issueCount}\u00a0to\u00a0fix`) : 'no\u00a0issues'}${collapsed && notes.length && issueCount ? ` · ${notes.length} for the library team` : ''}`;
    el.innerHTML = `
      <div class="head">
        <div class="score ${msg ? 'neutral' : g.tone}">${msg ? '–' : r?.subject === 'component' ? (issueCount ? '!' : '✓') : r?.coverage == null ? '–' : `${r.coverage}%`}${!msg && r?.coverage != null ? '<small>from library</small>' : ''}</div>
        <div class="headtext"><b>Design system lens</b><span></span></div>
        <button class="icon" data-act="move" title="Move to the other side" aria-label="Move the panel to the other side">${ICON.move}</button>
        <button class="icon" data-act="collapse" title="${collapsed ? 'Show details' : 'Hide details'}" aria-label="${collapsed ? 'Show details' : 'Hide details'}" aria-expanded="${!collapsed}">${collapsed ? ICON.expand : ICON.collapse}</button>
        <button class="icon" data-act="close" title="Turn the lens off (${shortcutText()})" aria-label="Turn the lens off">${ICON.close}</button>
      </div>
      <div class="body"></div>
      ${!msg && r && (issueCount || notes.length) ? `<div class="actions"><button class="copy" data-act="copy" title="Copies a prompt listing every problem, where it is and how to fix it, to paste into a coding agent">${ICON.copy}<span>${COPY_LABEL}</span></button></div>` : ''}`;
    el.querySelector('.headtext span').textContent = sub;
    const body = el.querySelector('.body');
    if (msg) {
      body.innerHTML = '<div class="note"></div>';
      body.firstChild.textContent = msg;
    } else if (r) {
      const { library, offLibrary, otherIssues } = r.parts;
      const total = library + offLibrary || 1;
      const component = r.subject === 'component';
      body.innerHTML = `
        ${component ? '' : `<div class="bar" aria-hidden="true"><i style="width:${(library / total) * 100}%;background:${DS_COLOR}"></i><i style="width:${(offLibrary / total) * 100}%;background:#fda29b"></i></div>`}
        ${state.unplaced ? `<div class="caption"><span>${UNPLACED}</span></div>` : ''}
        ${r.palette === 'library' ? '<div class="caption"><span>No colour tokens (CSS variables) found: colours are compared with the ones the library renders on this page.</span></div>' : ''}
        <div class="caption"><span>${component ? 'Component story: checks its colours and text only' : `<b>${library} of ${library + offLibrary}</b> parts from the library${otherIssues ? ` · ${otherIssues}&nbsp;other&nbsp;${otherIssues === 1 ? 'issue' : 'issues'}` : ''}`}</span>
          <button class="switch" data-kind="ds" aria-pressed="${state.showLibrary}" title="Show or hide outlines on library components">${state.showLibrary ? 'Hide' : 'Show'} library outlines</button></div>
        ${state.canSplit ? `<div class="mode" role="group" aria-label="Which issues to show">
          <button data-act="mode" data-val="all" aria-pressed="${!state.onlyNew}" title="Every problem on the page">All issues<b>${state.allCount}</b></button>
          <button data-act="mode" data-val="new" aria-pressed="${state.onlyNew}" title="Only the problems your uncommitted change brought">New issues only<b>${state.newCount}</b></button></div>` : ''}
        <div class="filters">
          ${SEVERITY.map((kind) => ({ kind, count: sections.filter((s) => s.kind === kind).reduce((a, s) => a + s.count, 0) })).filter((s) => s.count).map((s) => `<button class="chip${s.count ? '' : ' zero'}" data-kind="${s.kind}" aria-pressed="${!state.hidden.has(s.kind)}" title="${KINDS[s.kind].help}. Click to ${state.hidden.has(s.kind) ? 'show' : 'hide'} on the page." style="--c:${KINDS[s.kind].color};--line:${KINDS[s.kind].line}"><span class="ln"></span>${KINDS[s.kind].label} <b>${s.count}</b>${state.hidden.has(s.kind) ? '<span class="off">hidden</span>' : ''}</button>`).join('')}
        </div>
        ${sharedWhere ? '<div class="shared"></div>' : ''}
        <div class="list"></div>
        ${notes.length ? '<details class="note"><summary></summary><p>Colours inside library components that aren’t tokens. Nothing to fix in this screen.</p><ul class="libnotes"></ul></details>' : ''}
        <div class="foot">${shortcutHtml()} turns the lens on and off</div>`;
      const list = body.querySelector('.list');
      if (!issueCount && state.hiddenOld) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.innerHTML = `${ICON.party}<b></b><p></p><button data-act="mode" data-val="all">Show all issues</button>`;
        e.querySelector('b').textContent = state.clean ? 'Nothing new yet' : 'No new issues';
        e.querySelector('p').textContent = `${state.clean ? 'Change some UI and the lens checks it here.' : 'Your change only uses the design system. Nice.'} ${state.hiddenOld} older ${state.hiddenOld === 1 ? 'issue is' : 'issues are'} hidden.`;
        list.appendChild(e);
      }
      if (sharedWhere) body.querySelector('.shared').textContent = `All ${sharedWhere.replace(/^in /, 'in ')}`;
      let bucket;
      for (const s of sections) {
        if (!s.count || state.hidden.has(s.kind)) continue;
        if (s.change && s.change !== bucket) {
          bucket = s.change;
          const b = document.createElement('div');
          b.className = `bucket${s.change === 'existing' ? ' old' : ''}`;
          b.textContent = s.change === 'existing' ? `Already there before this change · ${oldCount}` : `From this change · ${issueCount - oldCount}`;
          list.appendChild(b);
        }
        const k = KINDS[s.kind];
        const h = document.createElement('div');
        h.className = 'sec';
        h.style.setProperty('--c', k.color);
        h.innerHTML = '<span class="dot"></span><span></span>';
        h.lastChild.textContent = `${k.label} · ${s.count}`;
        list.appendChild(h);
        for (const rw of s.rows) list.appendChild(row(rw.targets, k, !sharedWhere, s.change === 'existing'));
      }
      const details = body.querySelector('details.note');
      if (details) {
        details.querySelector('summary').textContent = `${notes.length} for the library team`;
        for (const n of notes) { const li = document.createElement('li'); li.textContent = n; details.querySelector('.libnotes').appendChild(li); }
      }
      requestAnimationFrame(() => body.classList.toggle('more', body.scrollHeight > body.clientHeight + 4 && body.scrollTop + body.clientHeight < body.scrollHeight - 4));
      body.addEventListener('scroll', () => body.classList.toggle('more', body.scrollTop + body.clientHeight < body.scrollHeight - 4));
    }
    el.addEventListener('click', (e) => {
      const t = e.target.closest('button');
      if (!t || t.classList.contains('row')) return;
      if (t.dataset.act === 'close') return onClose ? onClose() : api.destroy();
      if (t.dataset.act === 'copy') return copyPrompt(t);
      if (t.dataset.act === 'collapse') { state.collapsed = !collapsed; save(); return draw(); }
      if (t.dataset.act === 'move') { state.left = !pickSide(state.targets); save(); return draw(); }
      if (t.dataset.kind === 'ds') { state.showLibrary = !state.showLibrary; save(); return draw(); }
      if (t.dataset.act === 'mode') { state.onlyNew = t.dataset.val === 'new'; save(); return draw(); }
      if (t.dataset.kind) {
        if (state.hidden.has(t.dataset.kind)) state.hidden.delete(t.dataset.kind);
        else state.hidden.add(t.dataset.kind);
        save();
        draw();
      }
    });
    return el;
  }

  // A row: the fix first, then what's wrong and where it was written, then any other
  // problems on the same element. Identical problems on several elements share a row.
  function row(ts, k, showWhere, old = false) {
    const [main, ...also] = ts[0].issues;
    const wrap = document.createElement('div');
    wrap.className = `rowwrap${old ? ' old' : ''}`;
    const div = document.createElement('button');
    div.className = 'row';
    div.dataset.row = `p${ts[0].n}`;
    div.title = 'Show on the page';
    div.style.setProperty('--c', k.color);
    div.style.setProperty('--ink', k.ink);
    div.innerHTML = '<span class="nums"></span><span class="txt"><b></b><small class="what"></small><small class="where"></small></span>';
    for (const t of ts) { const n = document.createElement('span'); n.className = 'num'; n.textContent = t.n; div.querySelector('.nums').appendChild(n); }
    fill(div.querySelector('b'), div.querySelector('.what'), main);
    if (ts.length > 1) div.querySelector('b').insertAdjacentHTML('beforeend', ` <span class="times">×${ts.length}</span>`);
    div.querySelector('.where').textContent = showWhere ? main.where || '' : '';
    if (main.hint) { const h = document.createElement('small'); h.className = 'also'; h.textContent = main.hint; div.querySelector('.txt').appendChild(h); }
    for (const x of also) {
      const line = document.createElement('small');
      line.className = 'also';
      line.textContent = `Also: ${x.detail} → ${x.title}`;
      div.querySelector('.txt').appendChild(line);
    }
    const ns = ts.map((t) => t.n);
    div.onmouseenter = () => ns.forEach((n) => highlight(n, true));
    div.onmouseleave = () => ns.forEach((n) => highlight(n, false));
    div.onfocus = () => ns.forEach((n) => highlight(n, true));
    div.onblur = () => ns.forEach((n) => highlight(n, false));
    div.onclick = () => focusTarget(ns[0]);
    wrap.appendChild(div);
    // Link the fix to the library component's story, opened in the Storybook UI.
    const storyId = main.component && state.storyIds.get(main.component);
    const link = storyId && storyLink && storyLink(storyId);
    if (link) {
      const a = document.createElement('a');
      a.className = 'open';
      a.href = link.href;
      a.target = link.target || '_blank';
      if (a.target === '_blank') a.rel = 'noopener';
      a.textContent = `See ${main.component}`;
      wrap.appendChild(a);
    }
    return wrap;
  }

  function fill(fixEl, whatEl, x) {
    const w = x.swatch;
    if (w && w.token) {
      // One line, from -> to: "Background ▢ #eef2ff → ▢ --color-bg".
      fixEl.innerHTML = '<span class="prop"></span> <span class="sw"><i></i><code></code></span> → <span class="sw"><i></i><code></code></span>';
      fixEl.querySelector('.prop').textContent = w.what;
      const [from, to] = fixEl.querySelectorAll('.sw');
      from.querySelector('i').style.background = w.value;
      from.querySelector('code').textContent = w.hex;
      to.querySelector('i').style.background = w.tokenValue;
      to.querySelector('code').textContent = w.token;
      whatEl.textContent = 'Use the closest colour token';
    } else {
      fixEl.textContent = x.title;
      whatEl.textContent = x.detail;
    }
  }

  function focusTarget(n) {
    const t = state.targets[n - 1];
    if (!t) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    t.el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    setTimeout(() => {
      draw();
      const b = state.targets[n - 1]?.box;
      if (b) { b.classList.add('flash'); b.addEventListener('animationend', () => b.classList.remove('flash'), { once: true }); }
    }, reduce ? 0 : 350);
  }

  async function refresh() {
    await loadNames();
    if (!host.isConnected) return;
    const r = rootEl();
    const run = () => (r && !state.error ? scan({ root: r, components: state.names, files: state.files, fileNames: state.fileNames, probeParent: shadow, subject: subjectNow() }) : null);
    let result = run();
    // First sight of bundled chunks: read their source maps, then scan again with real files.
    // Only the final scan is published, so an overlapping refresh never shows the name-only one.
    if (state.files.length && (result?.wantMaps?.length || result?.wantTypes?.length)) {
      await loadChunkMaps(result.wantMaps);
      if (result.wantTypes.length) await resolveTypes(result.wantTypes);
      if (!host.isConnected) return;
      result = run();
    }
    // shots.mjs puts the working change (from git) on the page; without it nothing is split.
    const changes = window.__dsLensChanges || null;
    if (result?.items) for (const it of result.items) if (it.kind !== 'ds') it.change = changeOf(it, changes);
    // Safari and Firefox drop the file React tags Server Components with, so nothing can be placed: rather than
    // call every problem this change's, don't split, and say why.
    const found = result?.items?.filter((it) => it.kind !== 'ds') ?? [];
    // The page offers git's change (a Next.js layout or shots.mjs sets the variable, null on a clean tree).
    const offered = '__dsLensChanges' in window;
    const unplaced = found.length > 0 && found.every((it) => !it.file);
    state.unplaced = offered && unplaced;
    state.splitReady = offered && !unplaced;
    state.clean = state.splitReady && !changes; // nothing uncommitted: no new issues
    if (state.unplaced) for (const it of found) it.change = null;
    state.result = result;
    draw();
    bringToFront();
    window.__dsLensReport = summary();
    window.__dsLensAgentPrompt = () => { const rep = summary(); return agentPrompt(rep, rep); };
    // For other checks on the same page (shots.mjs's axe pass): where the page wrote an element.
    window.__dsLensLocate = (el) => state.result?.locate?.(el) ?? null;
    host.dataset.ready = 'true';
  }

  // Clipboard API first (needs a focused, secure page); else a hidden textarea and execCommand.
  async function copyPrompt(button) {
    const rep = summary();
    const text = agentPrompt(rep, rep);
    window.__dsLensPrompt = text; // also readable by scripts and tests
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      shadow.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch {}
      ta.remove();
    }
    const label = ok ? 'Copied: paste it into your agent' : "Couldn't copy: the browser blocked the clipboard";
    button.innerHTML = `${ok ? ICON.copied : ICON.copy}<span></span>`;
    button.lastChild.textContent = label;
    button.classList.toggle('done', ok);
    shadow.querySelector('.live').textContent = label;
    setTimeout(() => {
      if (!button.isConnected) return;
      button.innerHTML = `${ICON.copy}<span>${COPY_LABEL}</span>`;
      button.classList.remove('done');
    }, 2500);
  }

  function summary() {
    const r = state.result;
    if (!r) return { status: state.error ? 'no-manifest' : 'pending', error: state.error };
    // innerText keeps the breaks between cells and lines that textContent runs together.
    const text = (el) => (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const issues = state.targets.flatMap((t) => t.issues.map(({ kind, title, detail, hint, where, file, line }) => ({ n: t.n, kind, problem: detail, fix: title, hint, where, file, line, change: t.change, text: text(t.el) || null })));
    const existing = state.targets.filter((t) => t.change === 'existing').length;
    const notes = [...new Set(r.libraryNotes.map((n) => `${n.component}: ${n.text}`))];
    const page = (() => { const u = new URL(location.href); u.searchParams.delete('dsLens'); u.searchParams.delete('globals'); return u.href; })();
    return { status: r.status, page, subject: r.subject, palette: r.palette, root: r.root || '', matchedBy: r.matchedBy, coverage: r.coverage, parts: r.parts, elementsToFix: state.targets.length - existing, existingToFix: existing, unplaced: state.unplaced || undefined, library: r.library, issues, libraryNotes: notes };
  }

  // Outlines never take the mouse (the page stays fully usable); hovering a library
  // component highlights it and shows its name.
  let hoverBox = null;
  let hoverEl = null;
  let moveRaf = 0;
  const onMove = (e) => {
    cancelAnimationFrame(moveRaf);
    moveRaf = requestAnimationFrame(() => {
      if (!state.showLibrary || state.result?.status !== 'ok') return;
      const under = document.elementFromPoint(e.clientX, e.clientY);
      let best = null;
      for (const it of state.result.items) {
        if (it.kind === 'ds' && it.el.contains(under) && (!best || best.el.contains(it.el))) best = it;
      }
      if (best?.el === hoverEl && hoverBox?.isConnected) return;
      hoverBox?.remove();
      hoverEl = best?.el || null;
      hoverBox = best ? boxFor(best.el, 'ds hover', DS_COLOR, 'solid', best.title) : null;
    });
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(refresh, 150); };
  const reposition = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); };
  const observer = new MutationObserver((records) => { if (records.some((rec) => !host.contains(rec.target))) schedule(); });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  addEventListener('mousemove', onMove, true);
  addEventListener('resize', schedule);
  addEventListener('scroll', reposition, true);
  // Dialogs opened later go above the lens; bring it back on top.
  const onToggle = (e) => { if (e.target !== host) setTimeout(bringToFront, 0); };
  document.addEventListener('toggle', onToggle, true);

  const api = {
    refresh,
    report: summary,
    destroy() {
      observer.disconnect();
      clearTimeout(timer); cancelAnimationFrame(raf); cancelAnimationFrame(moveRaf);
      removeEventListener('mousemove', onMove, true);
      removeEventListener('resize', schedule);
      removeEventListener('scroll', reposition, true);
      document.removeEventListener('toggle', onToggle, true);
      host.remove();
      delete window.__dsLensReport;
      delete window.__dsLensAgentPrompt;
      delete window.__dsLensLocate;
    },
  };
  refresh();
  return api;
}
