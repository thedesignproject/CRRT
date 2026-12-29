// The panel's stylesheet and icons (inside the lens's shadow root, so the page's CSS can't reach them).
import { DS_COLOR } from './rules.mjs';

export const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.layer { position: absolute; left: 0; top: 0; width: 0; height: 0; pointer-events: none; font: 12px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color: #101828; }
.box { position: absolute; border-radius: 3px; transition: opacity .15s, background-color .15s; }
.box.ds { outline: 1px solid ${DS_COLOR}47; outline-offset: -1px; }
.box.ds.hover { outline: 2px solid ${DS_COLOR}; background: ${DS_COLOR}0f; }
.box.ds .tip { display: none; }
.box.ds.hover .tip { display: block; }
.box.issue { outline: 2px var(--line) var(--c); outline-offset: -1px; }
.box.issue.double { outline-width: 3px; }
.box.active { outline-width: 3px; box-shadow: 0 0 0 4px color-mix(in srgb, var(--c) 30%, transparent); }
.box.flash { animation: flash .9s ease-out 2; }
@keyframes flash { 50% { background: color-mix(in srgb, var(--c) 35%, transparent); } }
@media (prefers-reduced-motion: reduce) { .box.flash { animation: none; } .box { transition: none; } }
.focusing .box:not(.active) { opacity: .15; }
.focusing .pin:not(.active) { opacity: 0; }
.pin { position: absolute; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px; background: var(--c); color: var(--ink, #fff); font-weight: 700; font-size: 11px; line-height: 20px; text-align: center; box-shadow: 0 0 0 2px #fff, 0 1px 3px #0004; pointer-events: auto; transition: opacity .15s; z-index: 1; }
.pin:hover { transform: scale(1.12); }
.tip { position: absolute; right: 0; top: -20px; background: ${DS_COLOR}; color: #fff; padding: 1px 6px; border-radius: 4px; font-size: 11px; white-space: nowrap; }
.card { z-index: 3; position: fixed; right: 16px; bottom: 16px; width: 340px; max-width: calc(100vw - 32px); max-height: min(600px, calc(100vh - 32px)); display: flex; flex-direction: column; background: #fff; border: 1px solid #eaecf0; border-radius: 12px; box-shadow: 0 12px 32px -8px #10182833, 0 4px 8px -4px #1018281a; pointer-events: auto; overflow: hidden; }
.card.left { right: auto; left: 16px; }
.card.collapsed { width: auto; }
.card.collapsed .body { display: none; }
.head { display: flex; align-items: center; gap: 10px; padding: 8px 8px 8px 14px; }
.card:not(.collapsed) .head { border-bottom: 1px solid #f2f4f7; }
.score { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1; }
.score small { display: block; font-size: 10px; font-weight: 600; color: #667085; margin-top: 2px; }
.good { color: ${DS_COLOR}; } .warn { color: #b54708; } .bad { color: #d92d20; } .neutral { color: #475467; }
.headtext { flex: 1; min-width: 0; }
.headtext b { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.headtext span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.headtext b { font-size: 13px; }
.headtext span { color: #475467; }
button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; border-radius: 6px; }
.icon { width: 28px; height: 28px; display: grid; place-items: center; color: #667085; flex: none; }
.icon:hover { background: #f2f4f7; color: #101828; }
/* The panel's main action, pinned under the scrolling list so it's always in reach. */
.actions { flex: none; padding: 10px 14px; border-top: 1px solid #f2f4f7; background: #fff; }
.card.collapsed .actions { display: none; }
.copy { display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; padding: 8px 10px; border-radius: 8px; background: #101828; color: #fff; font-weight: 600; font-size: 12px; }
.copy:hover { background: #344054; }
.copy.done { background: ${DS_COLOR}; }
button:focus-visible { outline: 2px solid #2e90fa; outline-offset: 1px; }
.body { position: relative; overflow: auto; padding: 10px 14px 14px; flex: 1 1 auto; min-height: 0; }
.body.more { -webkit-mask-image: linear-gradient(#000 calc(100% - 28px), transparent); mask-image: linear-gradient(#000 calc(100% - 28px), transparent); }
.bar { display: flex; height: 6px; border-radius: 3px; overflow: hidden; background: #f2f4f7; margin: 0 0 10px; }
.bar i { display: block; height: 100%; }
.filters { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border: 1px solid #eaecf0; border-radius: 999px; }
.chip[aria-pressed="false"] { color: #98a2b3; background: #f9fafb; }
.chip[aria-pressed="false"] .ln { opacity: .35; }
.chip .off { font-size: 10px; color: #667085; }
.chip.zero { color: #98a2b3; border-style: dashed; }
.chip .ln { width: 24px; height: 0; border-top: 3px var(--line) var(--c); flex: none; }
.chip[data-kind="custom"] .ln { border-top-color: #b98900; }
.chip.zero .ln { border-top-color: #d0d5dd; }
.caption { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: -4px 0 10px; color: #475467; }
.switch { color: #175cd3; font-size: 11px; padding: 2px 4px; white-space: nowrap; }
.mode { display: flex; gap: 2px; padding: 2px; margin: 0 0 10px; background: #f2f4f7; border-radius: 8px; }
.mode button { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 5px 8px; border-radius: 6px; font-size: 12px; font-weight: 600; color: #475467; }
.mode button:hover { color: #101828; }
.mode button[aria-pressed="true"] { background: #fff; color: #101828; box-shadow: 0 1px 2px rgba(16, 24, 40, .12); }
.mode b { min-width: 18px; padding: 0 5px; border-radius: 999px; background: #eaecf0; font-size: 11px; font-variant-numeric: tabular-nums; }
.mode button[aria-pressed="true"] b { background: #fee4e2; color: #b42318; }
.switch:hover { text-decoration: underline; }
.chip b { font-variant-numeric: tabular-nums; }
.bucket { margin: 14px 0 0; padding-top: 8px; border-top: 1px solid #eaecf0; font-weight: 700; color: #101828; }
.bucket:first-child { margin-top: 2px; padding-top: 0; border-top: 0; }
.bucket.old { color: #475467; }
.rowwrap.old { opacity: .6; }
.box.issue.old { opacity: .45; }
.pin.old { opacity: .55; }
.sec { display: flex; align-items: center; gap: 6px; margin: 12px 0 2px; font-size: 11px; font-weight: 700; letter-spacing: .02em; text-transform: uppercase; color: #344054; }
.sec:first-child { margin-top: 2px; }
.sec .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--c); }
.rowwrap { position: relative; }
.row { display: flex; gap: 8px; padding: 6px; border-radius: 8px; align-items: flex-start; width: 100%; text-align: left; }
.nums { display: flex; flex-wrap: wrap; gap: 3px; flex: none; max-width: 70px; }
.times { font-weight: 600; color: #475467; }
.open { position: absolute; right: 6px; top: 6px; font-size: 11px; color: #175cd3; text-decoration: none; padding: 1px 4px; border-radius: 4px; }
.open:hover, .open:focus-visible { text-decoration: underline; background: #eff8ff; }
.shared { margin: 0 0 6px; color: #667085; font-size: 11px; }
.row:hover, .row:focus-visible { background: #f2f4f7; }
.num { flex: none; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px; background: var(--c); color: var(--ink, #fff); font-weight: 700; font-size: 11px; line-height: 20px; text-align: center; }
.txt { min-width: 0; overflow-wrap: anywhere; }
.txt b { font-weight: 600; display: block; }
.txt small { display: block; color: #475467; }
.txt .where { color: #667085; font-size: 11px; }
.txt .also { color: #344054; font-size: 11px; margin-top: 2px; }
.hint { font-weight: 400; color: #667085; font-size: 11px; }
.sw { display: inline-flex; align-items: center; gap: 4px; vertical-align: middle; }
.sw i { width: 16px; height: 16px; border-radius: 3px; box-shadow: inset 0 0 0 1px #0004; flex: none; }
.sw code { font: 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace; }
.note { margin-top: 12px; padding: 8px 10px; background: #f9fafb; border-radius: 8px; color: #475467; }
.note summary { cursor: pointer; font-weight: 600; color: #344054; }
.note p { margin: 6px 0; }
.note li { margin-left: 16px; }
.foot { margin-top: 12px; color: #667085; font-size: 11px; }
.empty { display: flex; flex-direction: column; align-items: center; gap: 6px; margin: 4px 0 8px; padding: 22px 16px 18px; border-radius: 12px; background: linear-gradient(180deg, #ecfdf3, #fff); text-align: center; }
.empty svg { width: 88px; height: 72px; margin-bottom: 4px; animation: ds-pop .5s cubic-bezier(.2, 1.4, .4, 1) both; }
.empty b { font-size: 15px; color: #101828; }
.empty p { margin: 0; color: #475467; max-width: 240px; }
.empty button { margin-top: 8px; padding: 5px 12px; border: 1px solid #d0d5dd; border-radius: 8px; background: #fff; font-weight: 600; font-size: 12px; color: #344054; }
.empty button:hover { background: #f9fafb; }
@keyframes ds-pop { from { transform: scale(.6); opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .empty svg { animation: none; } }
kbd { font: inherit; padding: 0 4px; border: 1px solid #d0d5dd; border-bottom-width: 2px; border-radius: 4px; background: #fff; }
`;

export const ICON = {
  collapse: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6l4 4 4-4"/></svg>',
  expand: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 10l4-4 4 4"/></svg>',
  move: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2 8h12M5 5L2 8l3 3M11 5l3 3-3 3"/></svg>',
  copy: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="5" y="5" width="9" height="9" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5"/></svg>',
  party: '<svg viewBox="0 0 88 72" aria-hidden="true"><circle cx="44" cy="38" r="24" fill="#12b76a"/><path d="M33 38.5l7.5 7.5L56 30.5" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="20" r="3.5" fill="#fdb022"/><circle cx="78" cy="14" r="3" fill="#2e90fa"/><circle cx="80" cy="52" r="3.5" fill="#f63d68"/><circle cx="8" cy="54" r="2.5" fill="#7a5af8"/><rect x="18" y="4" width="6" height="6" rx="1.5" fill="#f63d68" transform="rotate(20 21 7)"/><rect x="62" y="62" width="6" height="6" rx="1.5" fill="#fdb022" transform="rotate(-15 65 65)"/><path d="M66 26l4-4M70 30l5-1" stroke="#7a5af8" stroke-width="2.5" stroke-linecap="round"/><path d="M22 30l-5-3M20 36h-5" stroke="#2e90fa" stroke-width="2.5" stroke-linecap="round"/></svg>',
  copied: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3 3 7-7"/></svg>',
  close: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
};
