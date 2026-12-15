# Agent instructions

Read only the guides relevant to the task:

- Always: [engineering rules](rules/engineering.md).
- UI: [UX rules](rules/ux.md), then [design direction](brain/design/DIRECTION.md) and [foundations](brain/design/foundations/). Build with `packages/ui` (`@crrt/ui`: tokens in `src/tokens/tokens.css`, CRRT patterns in `src/crrt`), never raw hex. `branding/CRRT-DESIGN-SYSTEM.md` is legacy.
- Data or APIs: [security rules](rules/security.md). For schema changes, also read the [database guide](db/DRIZZLE-GUIDE.md).
- Product or copy: [business rules](rules/business.md).
- After code changes: run the [diff coverage checks](.agents/skills/diff-coverage/SKILL.md).

## TDPXL components (packages/ui)

`@crrt/ui` primitives (`packages/ui/src/components`) are [TDPXL](https://tdpxl.designproject.io) components, copied in by its CLI and edited to Studio's sizes. Screens import from `packages/ui` only, never from TDPXL or `radix-ui` directly; CRRT patterns stay in `src/crrt`.

- Before writing a new component, follow `packages/ui/.claude/skills/tdpxl-find-components/SKILL.md`: add from the registry (`cd packages/ui && bunx tdpxl add <name>`) when it has one. The `tdpxl` MCP server (`.mcp.json`) answers registry, API and rules questions.
- Read `<component>.meta.json` next to each component before composing a screen. Check the request against its `antiPatterns` and `whenNotToUse`; do what was asked, and name any conflict in one line with the alternative it gives.
- Colors come from Studio: `src/tokens/tokens.css` (dark-first) is the only place to change a color. `src/styles/tdpxl.css` maps TDPXL roles onto those tokens; never edit its managed `tdpxl:theme` section, and keep its fallback literals equal to tokens.css (`tdpxl-theme.test.ts` checks).
- Style with roles (`bg-white-0`, `text-sub-600`, `bg-primary-base`) or Studio tokens, never raw palette classes or hex. Text uses text roles only (`text-strong-950`, `text-sub-600`, `text-soft-400`, `text-disabled-300` for disabled controls); `weak-*`, `soft-200`, `sub-300` and tint roles never color text. Keep 4.5:1 contrast.
- Button meaning is `intent` (primary, neutral, error); loudness is `emphasis` (filled, stroke, lighter, ghost, link). Sizes are Studio's 24/28/32/36px (`xs`–`lg`), shared by Input and SelectTrigger; add a variant rather than overriding size per screen.
- A change to a shared component changes every use. For one screen pass `className`; edit the component only when the change is meant everywhere. Keep labels, titles, descriptions, focus and keyboard behavior. If you change behavior or API, update its `.meta.json`.
- After token or component changes run `bun run tdpxl:check` in `packages/ui` (contrast in both themes, style rules, metadata; CI runs it too).

## Ship widget changes to npm

Changes affecting the published widget need an npm release, not just a merge.
Related PRs can share one release; dashboard/backend/landing-only changes do not need one.

Update the version and changelog, merge the release PR, then **create and push its tag**.
Follow [the release commands](docs/npm-releases.md). Only call it released after npm
shows the new version. Customers must update their dependency and redeploy.

## Customer widget updates

When installing or updating CRRT in a customer project, check the installed npm version against the latest published release. Apply compatible updates within the authorized scope and run the project's relevant checks. For scheduled updates, follow the [widget update skill](apps/landing/public/widget-updates/SKILL.md): reuse existing automation, keep human review by default, and enable patch auto-merge only when explicitly requested. These instructions do not run a background schedule by themselves.
