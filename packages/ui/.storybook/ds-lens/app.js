// The design system lens on any page of the app, in development only.
//
//   // src/main.tsx (Vite)
//   if (import.meta.env.DEV) import('../.storybook/ds-lens/app.js').then((m) => m.enableDsLens());
//   // webpack / Next: if (process.env.NODE_ENV !== 'production') import(...)
//
// On and off: Alt+Shift+L, the launcher button (bottom-left, or a corner that's free), the panel's ✕, or
// ?dsLens=on / ?dsLens=off in the URL (?dsLens=hidden also hides the corner button for that
// page load, for clean screenshots). The choice is remembered in this browser, so the
// lens stays on across route changes and reloads. Inside the dev-only import the bundler
// leaves the lens out of production builds.
import { mountLens } from './ds-lens.js';
import manifest from './components.json';

const KEY = 'ds-lens-on';
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function rootSelector(root) {
  if (root) return root;
  for (const sel of ['#root', '#app', '#__next', '#___gatsby']) if (document.querySelector(sel)) return sel;
  return document.body;
}

// The corner button is hidden in automated browsers (navigator.webdriver) so it can't cover a control an
// end-to-end test clicks; the shortcut and ?dsLens=on still work there.
// `components`: another component list (an app with its own library, e.g. components.landing.json); default components.json.
export function enableDsLens({ root, components = manifest, storybookUrl = components.storybookUrl, launcher = !navigator.webdriver } = {}) {
  if (window.__dsLensApp) return window.__dsLensApp;
  // A page framed inside the app (a preview iframe) would get a second panel; the top page's lens is the one to use.
  if (window.top !== window) return (window.__dsLensApp = { on() {}, off() {}, toggle() {} });
  const remember = (on) => { try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch {} };
  const remembered = () => { try { return localStorage.getItem(KEY) === 'on'; } catch { return false; } };
  let lens = null;

  // The launcher lives in its own shadow root (the app's CSS can't reach it) and is
  // marked data-ds-lens so the scan ignores it.
  const host = document.createElement('div');
  host.setAttribute('data-ds-lens', '');
  const shadow = host.attachShadow({ mode: 'open' });
  const shortcut = isMac() ? '⌥⇧L' : 'Alt+Shift+L';
  shadow.innerHTML = `<style>
    button { all: initial; position: fixed; left: 12px; bottom: 12px; z-index: 2147483646; display: flex; align-items: center; gap: 6px;
      padding: 6px 10px; border-radius: 999px; background: #fff; color: #344054; border: 1px solid #d0d5dd; box-shadow: 0 2px 6px #1018281f;
      font: 600 12px/1 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; cursor: pointer; opacity: .75; }
    button:hover, button:focus-visible { opacity: 1; }
    button:focus-visible { outline: 2px solid #2e90fa; outline-offset: 2px; }
    svg { width: 14px; height: 14px; }
  </style>
  <button type="button" title="Design system lens (${shortcut})" aria-label="Turn on the design system lens (${shortcut})">
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>Lens
  </button>`;
  const button = shadow.querySelector('button');
  host.hidden = !launcher;
  document.body.appendChild(host);
  // Start bottom-left; move to a free corner when that one covers a link or button of the app.
  const corners = [['left', 'bottom'], ['right', 'bottom'], ['right', 'top'], ['left', 'top']];
  const busy = ([x, y]) => {
    const px = x === 'left' ? 40 : innerWidth - 40; const py = y === 'bottom' ? innerHeight - 24 : 24;
    // nextjs-portal: Next's dev indicator, a button inside a shadow root.
    return document.elementsFromPoint(px, py).some((e) => !e.closest('[data-ds-lens]') && e.closest('a,button,input,select,textarea,[role=button],[role=link],[tabindex],nextjs-portal'));
  };
  const place = () => {
    if (host.hidden) return;
    const [x, y] = corners.find((c) => !busy(c)) || corners[0];
    button.style.left = x === 'left' ? '12px' : 'auto'; button.style.right = x === 'right' ? '12px' : 'auto';
    button.style.bottom = y === 'bottom' ? '12px' : 'auto'; button.style.top = y === 'top' ? '12px' : 'auto';
  };
  addEventListener('resize', place);
  setTimeout(place, 600); // after the app's first render

  // "See Button" opens the component's story, or its docs page when the list came from a library without Storybook.
  const storyLink = storybookUrl ? (id) => ({ href: `${storybookUrl.replace(/\/$/, '')}/?path=/story/${id}`, target: '_blank' })
    : components.docsUrl ? (id) => ({ href: components.docsUrl.replace('{id}', id), target: '_blank' }) : null;

  function on() {
    if (lens) return;
    lens = mountLens({ root: rootSelector(root), manifest: components, storyLink, onClose: off });
    remember(true);
    host.hidden = true;
  }
  function off() {
    lens?.destroy();
    lens = null;
    remember(false);
    host.hidden = !launcher;
    place();
  }
  const toggle = () => (lens ? off() : on());

  button.addEventListener('click', on);
  // Capture phase, so the app's own key handlers can't swallow the shortcut.
  window.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && e.code === 'KeyL') { e.preventDefault(); toggle(); }
  }, true);

  // The URL the page was opened with: a router may already have rewritten location.search.
  const opened = (() => { try { return new URL(performance.getEntriesByType('navigation')[0]?.name || location.href); } catch { return location; } })();
  const flag = new URLSearchParams(location.search).get('dsLens') || new URLSearchParams(opened.search).get('dsLens');
  if (flag === 'hidden') { host.hidden = true; return (window.__dsLensApp = { on, off, toggle }); }
  if (flag === 'on' || (flag !== 'off' && remembered())) on();
  else if (flag === 'off') off();

  window.__dsLensApp = { on, off, toggle };
  return window.__dsLensApp;
}
