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

<!-- agentic-design-system:start -->
## Design system

- Components come from TDPXL (`packages/ui/tdpxl.json`; the TDPXL section above has the rules for changing them); read the installed ones through the Storybook MCP. When the library lacks one, find it through the `tdpxl` MCP (`list_items`, `get_item`, `get_examples`), add it with `bunx tdpxl add <name>` in `packages/ui` and give it a story (the `create-component` skill), so the Storybook MCP shows it. Each component's `.meta.json` has its props and rules. Edits to a TDPXL component are JSDoc and Studio-parity variants (sizes, focus ring), which `tdpxl update` merges through `.tdpxl/base/`. Never hand-write one TDPXL has.
- UI is built from this repo's component library. Before writing UI, list and read components through the Storybook MCP (`storybook` server, `docs-list` then `docs-show`); verify props there instead of guessing. If this session has no `storybook` MCP tools (Storybook wasn't running when it started, or the client has no MCP), start Storybook (`cd packages/ui && bun run storybook`) and read the same server through `bun run mcp-check -- --list` (`--list-stories` for story ids), `-- --show <id>` and `-- --show-story <story id>` in `packages/ui`: these are the MCP's own `docs-list`, `docs-show` and `docs-show-story` replies, so they count as reading the docs through the Storybook MCP, with the same rules. Don't write UI from memory or source alone while Storybook can be started.
- Never hand-roll a component the library has (headers, tables, tabs, panels, dialogs, menus, inputs). If nothing fits, say so instead of inventing one.
- When the user asks for a new library component, follow `.claude/skills/create-component/SKILL.md` (the `create-component` skill in Claude Code): it covers building it from the library's parts and tokens, its docs and stories, and the checks it must pass. Building a screen is not that; screens use existing components.
- Start screens from the closest page pattern (stories tagged `page-pattern`, listed on the `Page patterns/Overview` docs page).
- Screenshots and mockups are requirements, not pictures to copy: map each region to a library component (or `UNKNOWN`), take content from the image and styling from the components.
- Use tokens, never raw hex, rgb(), arbitrary Tailwind values or palette classes (`text-green-700`, `bg-slate-50`). If the theme has no token for a colour you need (a success or warning status), add one to `packages/ui/src/tokens/tokens.css` rather than using the palette. No placeholder text, and every field gets a visible label (a placeholder isn't one).
- Import components from `@crrt/ui/components/<name>` (primitives) and `@crrt/ui/crrt` (CRRT patterns). The MCP's snippets use the same paths.
- Never write or grow the ds-audit baseline (`packages/ui/.ds-audit-baseline.json`), and never add `ds-audit-ignore-next-line` comments, to make a check pass, unless the user asks: fix the finding instead. After fixing old findings, `--prune-baseline` (which only shrinks it) is fine.
- Check your work in `packages/ui`: `bun run ds-audit -- <changed files>` must report no violations (it reads the built manifest, so run `bun run build-storybook` first if `storybook-static/` is missing or stale). This package has no Storybook story tests (no `@storybook/addon-vitest`); its Vitest suite is `bun run test`.
- When Storybook or the app's dev server is running, also check the rendered result with the design system lens: `node .storybook/ds-lens/shots.mjs --json --app http://localhost:<app port> <changed routes>` from `packages/ui` (start the dashboard in mock mode with `bun run dev:mock -- --port <app port>` there) (or `--url http://localhost:6007 <story ids>`). In Git Bash on Windows, prefix the command with `MSYS_NO_PATHCONV=1` to keep route arguments like `/` intact. Each line has the score, the number of problems (on app pages including accessibility: contrast, labels, alt text) and a fix prompt; fix what it lists and run it again until `toFix` is 0. The design system Stop hook runs this check (with `ds-audit` on your changed lines) when you finish and sends you back with what your change still has to fix. Problems under "Already there before this change" were on the page before your change (the app shell, lines you didn't touch): leave them and mention them in your summary. A contrast failure between two theme colours is fixed in the theme's tokens (`packages/ui/src/tokens/tokens.css`), even when it shows inside a library component; never in the component. Its findings are heuristics: skip one inside a library component that the theme can't fix, or one that would make the page worse, and say why.
<!-- agentic-design-system:end -->

## Ship widget changes to npm

Changes affecting the published widget need an npm release, not just a merge.
Related PRs can share one release; dashboard/backend/landing-only changes do not need one.

Update the version and changelog, merge the release PR, then **create and push its tag**.
Follow [the release commands](docs/npm-releases.md). Only call it released after npm
shows the new version. Customers must update their dependency and redeploy.

## Customer widget updates

When installing or updating CRRT in a customer project, check the installed npm version against the latest published release. Apply compatible updates within the authorized scope and run the project's relevant checks. For scheduled updates, follow the [widget update skill](apps/landing/public/widget-updates/SKILL.md): reuse existing automation, keep human review by default, and enable patch auto-merge only when explicitly requested. These instructions do not run a background schedule by themselves.
Always use the `create-pr` skill when creating or updating a pull request.
