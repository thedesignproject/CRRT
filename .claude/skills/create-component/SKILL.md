---
name: create-component
description: Add a new component to this repo's design system library so it fits the existing library and is ready for agents, docs and checks: built from the library's own primitives and tokens, documented with JSDoc, given stories, exported, and verified with the repo's checks. Use when the user asks to create, add or build a new library component (or a new variant big enough to be its own component). Not for building screens or pages; those use existing components.
---

# Create a library component

A new component is done only when it looks and behaves like the rest of the library, agents can find and use it (Storybook manifest and MCP), and the repo's checks pass on it.

This repo:
- Library folder: `packages/ui/src/components` (TDPXL primitives) and `packages/ui/src/crrt` (CRRT patterns); screens import from `@crrt/ui/components/<name>` and `@crrt/ui/crrt`.
- Stories: `packages/ui/src/components`, titled under `Components/`.
- Package manager: `bun`, run from `packages/ui`. Storybook port: `6007`.

## 1. Make sure it should exist

- List what the library has: the Storybook MCP's `docs-list` and `docs-show`. Without those tools in this session, start Storybook and use `bun run mcp-check -- --list` and `-- --show <id>` (`--show-story <story id>` for one story): the same server's replies, so they count as reading the docs through the MCP. If a component already does the job, or a new prop or variant on one would, say so and ask before adding a new one.
- Ask the user what you can't infer: the name, the variants and states, where it will be used. Don't invent requirements.
- The primitives come from TDPXL (`packages/ui/tdpxl.json`), so look there first: through the `tdpxl` MCP server, or `packages/ui/.claude/skills/tdpxl-find-components/SKILL.md`. If it has the component, add it with the CLI at the repo's pinned version (`bunx tdpxl add <name>` in `packages/ui`; it writes relative imports), keep its code as it comes (JSDoc aside; Studio sizes belong in a variant, as in Button), and skip section 2: write its JSDoc (3) and stories (4), then check it (5) with `ds-audit` on the stories file only, since the added component's own arbitrary values are the library's.

## 2. Build it like its siblings

- Read two or three similar components first and copy their conventions: file name and location, export style, how variants are written (`cva`, variant props), `className` and prop passthrough, refs, `data-slot` or similar attributes, how they use the headless package the library is built on.
- Compose from library components and that headless package. No new dependency without asking.
- Tokens only: the library's colour, spacing, radius and type tokens or scale classes. No raw hex, `rgb()` or arbitrary values. If a token you need doesn't exist (a success colour, say), stop and ask: propose its name and values for light and dark. New tokens are a design decision, not part of the component. Until the user answers, build it with what exists (neutral instead of the missing colour) and say what's waiting on the token.
- Accessible by default: the right element or ARIA pattern, keyboard support, a visible focus style, labels for icon-only controls, Escape and focus return for anything that opens, and no meaning carried by colour alone (say "up, good" in text or for screen readers, not only in green).

## 3. Document it for agents

JSDoc on the component, in the library's convention:

```tsx
/**
 * <What it is, in plain words.>
 *
 * Use when: <the situations it is for>.
 * Don't use for: <a near miss>; use `<OtherComponent>`.
 *
 * @summary <One line under ~120 characters: what it is and its main "don't use for".>
 */
```

- `@summary` comes last; nothing may follow it.
- Document each prop whose use isn't obvious from its name and type. Agents see an object-typed prop only by its type name (`trend?: Trend`), so describe its fields in that prop's comment.
- Update the near misses: where an existing component's JSDoc has a "Don't use for" list that the new one belongs in, add a line pointing to it. Don't write JSDoc for components that have none; list them in the report instead.

## 4. Stories

`packages/ui/src/components/<name>.stories.tsx`, following the existing stories files:

- `title` in the same form as the existing stories (folder and casing; none when they are auto-titled from their path), and `component: <Name>` in `meta`. Without `component` it isn't in the manifest, so agents can't see it.
- A `Default` story with realistic content and no `play` function, then one story per variant and important state (disabled, error, loading, empty, long content).
- No doc comment above `const meta`: it hides the component's JSDoc in the manifest. No `!manifest` tag.
- Interaction tests, if you write them, go in their own story, never in `Default`. Popups, dialogs and toasts animate in and out: wrap `toBeVisible()` and `not.toBeInTheDocument()` in `waitFor`, or the accessibility check runs mid-transition.
- Keep helper components and TypeScript-annotated functions out of the stories file; put them in a module next to it. Storybook's indexer can't parse type annotations there.

Export the component the way the library exports its others: an index or barrel file, or a package `exports` entry, if it has one.

## 5. Check it

Run each check and fix what it finds. If one can't run here, say which and why; don't skip it silently.

1. The repo's typecheck and lint on the new files.
2. Storybook builds (`bun run build-storybook`; `ds-audit` reads that build's manifest), and agents see the component: with Storybook running, `bun run mcp-check` passes, and `docs-list` shows the new component with its summary.
3. `bun run ds-audit -- --warn hand-rolled <new files>`: no token violations, unknown components or placeholder text. A library component may use raw HTML elements, so that rule only warns. Existing files you only edited (a sibling's JSDoc) may have old findings: check them with the repo's baseline script (`ds-audit:ci`) if it has one, which fails only on new findings.
4. The design system lens, with Storybook running. The build in step 2 refreshed `.storybook/ds-lens/components.json` (the `postbuild-storybook` script; without one, run `node .storybook/ds-lens/components.mjs` after the build), so the lens knows the new component: keep that file, and check the new component is in it (a running Storybook's manifest can lag, so don't regenerate it with `--url`). Then `node .storybook/ds-lens/shots.mjs --json --url http://localhost:6007 <story ids>`: each story must report `"subject":"component"` (the lens recognised it as library) and `toFix: 0` (all colours are tokens, no dummy text). For a component added from a registry, findings in its own code are the registry's (shadcn's dialog overlay is `bg-black/10`): leave them and list them in the report; `toFix: 0` applies to what you wrote.
5. Story and accessibility tests, where the repo has them: its Vitest script on the new stories (`npx vitest run --project=storybook <stories file>`) or test-runner; the MCP `test-run` tool only where there's neither (it can report accessibility failures as passing).
6. `bun run tdpxl:check` (contrast in both themes, style rules, `.meta.json`), and `bun run lint` (Studio's anti-slop rules). Give a new component a `<name>.meta.json` like its siblings.
7. `bun run test:coverage` and `bun run test:diff-coverage -- trunk`: the package CI needs 100% line and branch coverage of changed code.

Bombadil in this repo explores the dashboard and the widget, not these stories; it needs no change for a library component.

Skip a check only when its tool isn't installed in this repo, and say so.

## 6. Report

List the files you added or changed, the props, variants and stories, each check's result, and anything you skipped and why.
