# CRRT.AI — Brand

> The carrot mark, wordmark, voice, motion and the brand rules every surface follows.
> Colours, type, spacing and radius are not here: they live in each app's tokens. The dashboard uses Studio's
> `packages/ui/src/tokens/tokens.css`; the landing page, widget and extension use `branding/crrt/tokens.css`.
> Design direction is in `brain/design/`, and component rules are in each library's component metadata (see `rules/ux.md`).

---

## 1. Concept

### Dashboard exception — approved September 2026

The dashboard uses self-hosted Figtree for UI/body, white surfaces, neutral grey navigation,
and the `--crrt-dashboard-*` palette in tokens.css. New users default to light; saved dark
preferences remain respected. Orange #c24c12 is the dashboard action color with white text;
the canonical carrot asset retains its original orange. VT323 is limited to brand accents.
This exception does not change widget or landing typography, palette, or theme defaults.

CRRT.AI is a visual feedback widget. The brand operates as **pixel-CRT** — a pixel-art carrot rendered on a black ground, paired with a clean geometric sans wordmark.

**Why pixel-art:** CRRT and CRT (cathode-ray tube) share an alphabet. The carrot in pixels is what the carrot looked like on the screens that invented the pixel.

### Three brand rules

1. **Pixel-art is contained.** The pixel grid lives only in the carrot icon. The wordmark stays in clean Inter sans. Pixel-everything turns the brand into a video game; pixel-icon + sans-wordmark keeps it tech.
2. **Monochrome by default.** Black, white, cream. Carrot orange and leaf green appear inside the logo. Outside the logo, the system is monochrome with carrot orange as the single accent. No fluorescent neon (except as easter egg).
3. **`.AI` is a TLD, not a slogan.** Treated as a domain suffix — smaller weight, often lighter color. The brand is CRRT; the `.AI` is where you find it.

---

---

## 2. Motion and image rendering

The values live in [`crrt/tokens.css`](./crrt/tokens.css).

### 2.1 Motion

| Token | Duration | Easing | Use |
|---|---|---|---|
| `--crrt-duration-fast` | 150ms | `ease` | Button color / transform |
| `--crrt-duration-default` | 220ms | `ease` | Panel expand / fade |
| `--crrt-duration-slow` | 320ms | `ease` | Page-level transitions |
| `--crrt-pulse-duration` | 2400ms | `ease-in-out` | Carrot dot pulse |
| `--crrt-selector-motion-duration` | 250ms | `--crrt-selector-motion-easing` | Persistent feedback-selector frame travel and resize |
| `--crrt-selector-motion-easing` | — | `cubic-bezier(.22, 1.18, .36, 1)` | Restrained friendly spring for selector-frame geometry |
| `--crrt-selector-opacity-duration` | 120ms | `ease` | Selector-frame entry and exit |

The feedback selector is one fixed, pointer-transparent frame. It moves and resizes between candidate rectangles instead of changing customer-page element styles. Pointer measurements are animation-frame coalesced, and scroll, resize, zoom, and observed reflow keep the frame aligned. Under `prefers-reduced-motion: reduce`, geometry updates are immediate and the visible outline remains intact.

**Pulse keyframes** (carrot notification dot):

```css
@keyframes crrt-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50%      { opacity: 0.6; transform: scale(0.85); }
}
```

### 2.2 Image rendering

Pixel-art images **must** use:

```css
image-rendering: pixelated;
image-rendering: -moz-crisp-edges;
image-rendering: crisp-edges;
```

Apply via the `.crrt-pixelated` utility or token `--crrt-image-rendering`.

---

## 3. Logo system

### 3.1 Canonical mark

The brand is **one asset, one canonical lockup**: a pixel-art carrot on a black circular ground. Diagonal orientation, multi-shade orange body, two-tone green leaves.

- **File:** [`branding/design-system-crrt/Frame 11.png`](./design-system-crrt/Frame%2011.png)
- **Figma file:** `j6Wuz9emfjcvlTvzGg1ADB` (feedback-widget)
- **Figma node (brand assets parent):** `22:793` → https://www.figma.com/design/j6Wuz9emfjcvlTvzGg1ADB/feedback-widget?node-id=22-793

The black circle is integral. It carries its own contrast and works on any ground — **no background-specific variant is required for production use.**

### 3.2 Variants

The image reference shows multiple stylistic variants for marketing / sticker / iconography contexts. They live in the Figma brand-assets node above. The canonical mark is the only variant used in product UI.

| # | Variant | Ground | Carrot fill | Use |
|---|---|---|---|---|
| 01 | Canonical / Default | Black circle | Orange body + green leaves | Default — product UI, app icon, favicon |
| 02 | Canonical / Mono White | Black circle | Solid white | Single-color use, embossing, social avatars |
| 03 | Canonical / Mono Outline | Black circle | White outline only | Stamp / silhouette contexts |
| 04 | Inverse / Carrot Ground | Carrot orange square | White carrot | Marketing accent moments |
| 05 | Light / Mono Outline | Cream square | Dark outline | Light-only stationery, print |
| 06 | Light / Mono Filled | Cream square | Black fill | Light stationery, signature blocks |
| 07 | Light / Color | Cream square | Orange body + green leaves | Print materials |
| 08 | Forest / Color | Forest green square | White carrot | Reserve / holiday / Carrot Express homage |
| 09 | Wordmark / Standard / Cream | Cream | Canonical lockup + "CRRT.AI" | Light header |
| 10 | Wordmark / Standard / Dark | Black | Canonical lockup + "CRRT.AI" | Dark header |
| 11 | Wordmark / Pill / Dark | Pill on dark | Canonical icon + small "CRRT.AI" | Compact nav |
| 12 | Wordmark / Plain | Cream | Type only ".CRRT.AI" | Long-form copy beside body type |
| 13 | App icon | Rounded square (dark, 12px radius) | Canonical | iOS/macOS/Android icon |
| 14 | Avatar / Cream | Circle, cream | Color carrot | User-style avatar |
| 15 | Avatar / Forest | Circle, forest | White carrot | Holiday variant |

> **Figma node IDs per variant:** Marked TBD in the logos manifest. Extract via the Figma MCP `mcp__figma__get_design_context` against the parent node `22:793`, then fill in the manifest.

### 3.3 Size scale

Pixel-art has an inverse-scale advantage — smaller is sharper.

| Px | Role |
|---|---|
| 240 | Brand hero |
| 160 | Section hero |
| 128 | Logo card |
| 120 | Brand block |
| 64 | App / large UI |
| 56 | Widget trigger (canonical product size) |
| 48 | Lockup, callout |
| 32 | Nav, footer |
| 24 | Inline nav |
| 16 | Favicon (pixels become real screen pixels) |

### 3.5 Operational wordmark — `CRRT.>_`

A second lockup that complements the canonical `CRRT.AI`. Where `.AI` says **where** we live (a domain), `.>_` says **what we do** (an operation). Every glyph is a literal piece of shell/terminal syntax:

| Glyph | Reads as | Meaning for the brand |
|---|---|---|
| `CRRT` | Variable name | The product. |
| `.` | Method access (`obj.method()`) or local exec (`./script`) | "CRRT, do something." |
| `>` | Stream redirect (`cmd > file`) | CRRT redirects feedback **out** — to Claude, to Codex, to wherever. |
| `_` | Terminal cursor | Ready state. Always blinking. |

#### Coexistence with `CRRT.AI`

Both lockups are canonical. **They never appear together in the same lockup.** Use cases split as:

| Lockup | Where |
|---|---|
| `CRRT.AI` | Domain references, legal/footer, marketing material that needs the URL. The TLD register. |
| `CRRT.>_` | Product surfaces, dev docs, terminal moments, hero/CTA, anywhere the operational story matters. |

#### Typography

- `CRRT` — Inter 800. Same weight and tracking as the canonical wordmark.
- `.>_` — **JetBrains Mono** (`--crrt-font-mono`), weight 500. Visually shifts the suffix into the "code register" so it reads as operational, not decorative.
- Optional alternate: all-mono treatment (`CRRT.>_` entirely in JetBrains Mono 500) for pure terminal contexts. **Never use VT323 for `CRRT.>_`** — VT323 is retro voice; `.>_` is modern dev tool.

#### Sizes

| Size | Use |
|---|---|
| 88 px | Hero (landing display) |
| 48 px | Section title or marketing block |
| 32 px | UI / nav |
| 24 px | Inline beside body type |
| 16 px | Footer chip |

#### Spacing

- The `.` has no padding either side — it's tight against `CRRT` and `>`.
- The `>` carries a small breathing space: `0.05em` left, `0.05em` right.
- The `_` sits flush against `>`. No gap.

#### Cursor animation

The `_` is **always rendered as a blinking element**, even at rest.

- Keyframe: `crrt-cursor-blink` (in `tokens.css`)
- Duration: `1060ms` (terminal-standard, 50% duty cycle)
- Easing: step-end (no fade — hard blink)
- Color: same as the surrounding text color (`currentColor`)
- Reduced motion: cursor stays **visible** (no animation), not hidden. Static-on, not static-off.

Implementation:

```css
.crrt-operational .cursor {
  animation: crrt-cursor-blink 1060ms steps(1, end) infinite;
}
@media (prefers-reduced-motion: reduce) {
  .crrt-operational .cursor { animation: none; opacity: 1; }
}
```

#### The 3-step operational flow (marketing)

A narrative built on the same syntax. Use in landing hero, onboarding, README:

| Step | Glyph | Meaning |
|---|---|---|
| 1 | `CRRT --select` | The user clicks an element on the page. |
| 2 | `CRRT --prompt` | The agent generates the instruction. |
| 3 | `CRRT.>_` | The prompt, ready to ship to Claude/Codex. |

This is a **marketing pattern**, not a product API. Do not rename widget methods to match.

#### Hard rules

1. **The `_` always blinks** in animated contexts; static-visible in print and reduced-motion. Never static-invisible (that's a hidden cursor, not a ready cursor).
2. **Never enlarge `_` independently** — it scales with the line, never on its own.
3. **Never colorize `>` or `_` independently** — they inherit text color. The only acceptable color shift is the `>` lifting to `--crrt-carrot` for hover/emphasis.
4. **Don't combine with the canonical pixel-art icon in the same lockup.** The carrot icon belongs with `CRRT.AI`; `CRRT.>_` stands alone as type.
5. **Don't use `CRRT.>_` for the legal/footer URL** — that's `.AI`'s job. Mixing them in a single screen is fine; mixing them in a single string is not.

### 3.6 Wordmark rules (canonical `CRRT.AI`)

1. Canonical icon **always to the left** of the wordmark.
2. Gap between icon and text scales with text size — see lockup table:

| Text size | Icon gap | Icon size |
|---|---|---|
| 56px | 16px | 48px |
| 36px | 14px | 48px |
| 28px | 10px | 36px |
| 22px | 12px | 32px |

3. The `.AI` suffix is **always** visually de-emphasized:
   - Same weight (800), same size → use `--crrt-ink-mute` on light, `--crrt-ink-faint` on dark.
   - Or: smaller size (about 60% of preceding wordmark size), same weight, inherit color.

---

## 4. Voice — the power-up frame

CRRT is a feedback tool, but it operates inside a video-game frame: a pixel-art carrot, on a CRT screen, that you "drop" and "collect." That frame is canon in retro gaming — the carrot has been a power-up item since 8-bit consoles (Sonic, Bugs Bunny, several NES titles). The brand voice says it out loud: **every piece of feedback is a power-up. Every resolved comment levels the product up.**

### 4.1 The tagline system

Three registers, not one phrase. Each has a defined slot — never mix two in the same block.

| Register | Tagline | Where it goes |
|---|---|---|
| **Primary** | `Carrots level up your product.` | Hero, README headline, marketing landing. The canonical declarative. |
| **Action** | `Drop a carrot. Ship a better product.` | Onboarding, CTA blocks, in-product empty states. Mirrors the verb (`Drop a carrot`) already in the UI. |
| **Micro** | `Every carrot is a +1.` | Favicon, footer, tooltip, terminal moments. The score-chip variant. |

### 4.2 Rules

1. **Never combine two registers in one block.** If the primary appears in a hero, the action and the micro do not appear in the same hero. They can appear elsewhere on the page.
2. **The primary is the only register used in long-form headlines.** The action is always a two-beat (period split). The micro is always a single short line.
3. **The action register is the only one allowed inside the widget product surface.** The primary and micro are marketing copy.
4. **Always render `+1` in the same font family as the surrounding text.** The only exception: when the micro tagline runs inside a code/terminal block, the `+1` may shift to JetBrains Mono for added scoreboard feel.
5. **Never tokenize the carrot.** No `Every 🥕 is a +1.`, no `🥕s level up your product.` Emojis read as informal; the brand voice is dev-ops, not Slack-energy.
6. **Never translate the taglines into other languages without sign-off.** The wordplay (`level up`, `ship`, `+1`) is calibrated to dev-tool English. Translations need a separate localization pass.

### 4.3 Hooks for product surfaces

These are **not yet implemented** — they are the surface area where the power-up frame extends from voice into UX. Track as follow-ups, build when the moment is right:

- **`DropCarrotButton`** post-click could fade a `+1` floating upward from the carrot icon.
- **`FeedbackBadge`** dot could occasionally render a sparkle frame (every Nth pulse, not every pulse).
- **Comment resolution** could fire a one-shot "level up" micro-animation (single frame, no sound).
- **Dashboard** could expose `12 carrots collected this build` as a literal scoreboard chip.

Each lock the power-up frame deeper into the product. None are required for the brand voice to land — the voice carries on its own.

## 5. Brand rules (do not deviate)

1. **Never inline hex values in components.** All color references go through `var(--…)` tokens or Tailwind classes that resolve to them.
2. **Never re-implement the canonical carrot in code.** Use the `Frame 11.png` asset with `image-rendering: pixelated`. Pixel art rendered with SVG paths drifts off-pixel at non-integer scales.
3. **Never combine VT323 with non-CRT roles** (no body copy in VT323).
4. **Never enlarge `.AI`** — it is always smaller or lighter than `CRRT`.
5. **Never replace the carrot orange (`#E8853D`) with a different orange** in widget UI. Marketing surfaces may use the broader brand palette.
6. **Never use box-shadow on the badge trigger** — the asset has transparent corners. Use `filter: drop-shadow(…)`.
7. **Pulse animation must respect `prefers-reduced-motion: reduce`** and degrade to a static dot.
8. **Dark theme is the default.** Light theme is opt-in.
9. **Pixel-art only in the carrot icon.** Wordmark, body, UI — Inter or JetBrains Mono or VT323, never pixel fonts.

---

## 6. Approved exceptions

The dashboard exception is in §1.

### Integrations glass treatment — approved October 2026

The landing's integrations diagram alone uses smoked glass; other sections retain
their light surfaces and the photo hero keeps its original treatment.
The diagram uses `--crrt-marketing-radius-panel` (32px),
`--crrt-marketing-radius-card` (24px), `--crrt-marketing-smoked-glass`,
`--crrt-marketing-smoked-edge`, and `--crrt-marketing-smoked-shadow`
over `--crrt-marketing-glass-stage`. White foregrounds keep text readable.
Use the opaque fallback without backdrop-filter and preserve reduced-motion support.
