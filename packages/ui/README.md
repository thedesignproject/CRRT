# @crrt/ui

CRRT's Studio design system: tokens, TDPXL primitives and the CRRT patterns the
dashboard is built from.

Read [`brain/design/DIRECTION.md`](../../brain/design/DIRECTION.md) before adding
anything. Color and type live in [`brain/design/foundations/`](../../brain/design/foundations/).

## Layout

```
src/tokens/tokens.css    Raw Studio tokens (oklch). The only place colors are defined.
src/styles/globals.css   Maps tokens to the Tailwind v4 theme. Dark-first.
src/styles/tdpxl.css     Maps TDPXL's theme roles onto the Studio tokens (see TDPXL below).
src/lib/utils.ts         cn(), TDPXL's tailwind-merge setup.
src/components/          TDPXL primitives (Radix), each with a .meta.json usage guide.
src/crrt/                CRRT patterns (AppShell, PromptBlock, CommentRow…). Import from "src/crrt".
scripts/ds-audit.mjs     Design-system audit: raw values, hand-rolled components, unlabelled icon buttons.
                         `bun run lint` runs it on src/ (after build-storybook) against .ds-audit-baseline.library.json.
```

## TDPXL

The primitives in `src/components` come from [TDPXL](https://tdpxl.designproject.io)
(`tdpxl.json`, `tdpxl-lock.json`). They are ours to edit; edits keep Studio's look:
the 24/28/32/36px control scale, Studio radius and focus ring, and the menu ring.

```sh
bunx tdpxl add <name>     # add or update a component (writes relative imports)
bunx tdpxl diff <name>    # compare a local component with the registry
bun run tdpxl:check       # contrast (both themes), style rules, .meta.json
```

The CLI owns the managed `tdpxl:theme` section of `src/styles/tdpxl.css`. Below it,
CRRT maps every TDPXL role to a Studio token as `var(--studio-token, literal)`.
The literal is only for `tdpxl check`, which reads that one file and cannot see
`tokens.css`; `src/styles/tdpxl-theme.test.ts` fails when a literal drifts from
the token. Change colors in `tokens.css`, then update the literal.

`tsconfig.json`'s `paths` exist only so the CLI can find its folders. Imports stay
relative.

## How the dashboard uses it

`apps/dashboard` imports this package's source directly (no build step). That is
why `src/` never uses an `@/` alias: the dashboard owns `@`. Keep imports relative.

## Commands

Run from `packages/ui`. The package has its own lockfile and CI job, like
`packages/crrt-storybook`.

```sh
bun install
bun run storybook   # http://localhost:6007
bun run typecheck
bun run build-storybook && bun run lint
bun run test:coverage
```

Set `STORYBOOK_CRRT_PROJECT_ID` in `.env` (see `.env.example`) to pin feedback on
these stories with CRRT itself.
