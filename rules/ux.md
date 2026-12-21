# UX Rules

## Design Tokens

Source: `packages/ui/src/tokens/tokens.css`, `branding/crrt/tokens.css`, `brain/design/foundations/`, `branding/BRAND.md`.

- Each app has its own tokens, never mixed. The dashboard uses Studio's `packages/ui/src/tokens/tokens.css`, the only place to change a dashboard colour (TDPXL roles map onto it in `packages/ui/src/styles/tdpxl.css`). The landing page and extension use `branding/crrt/tokens.css`.
- Use token values only; add a token to the app's token file before using it.
- Themes switch with `[data-theme="light"]` on the root. Every change must work and pass contrast in both themes.
- Typography follows `brain/design/foundations/typography.md` in the dashboard and `branding/BRAND.md` on brand surfaces. VT323 is only for CRT or agent-voice moments.
- Use the token scale for spacing, radius, elevation and motion instead of raw values.
- Render pixel-art images with pixelated rendering (`.crrt-pixelated` or `--crrt-image-rendering`), per `branding/BRAND.md`.

## UI Feedback Handling

Source: `apps/landing/public/skill.md:3-31`, `apps/landing/public/skill.md:43-55`, `apps/landing/public/skill.md:74-110`.

- Use this skill only for UI, visual hierarchy, layout, copy clarity, interaction polish, or product experience feedback.
- For non-UI work, follow the CRRT handoff prompt, local repo conventions, and the smallest relevant verification.
- For ambiguous feedback, make the smallest reversible change or ask when risk is high.
- Preserve the product's existing design system when changing UI.
- Reuse existing components, tokens, variants, spacing rules, and nearby page patterns before creating new visual patterns.
- Do not redesign surrounding screens unless the feedback asks for it.
- Reuse existing components before creating new ones.
- Reuse existing tokens before adding raw colors, spacing, shadows, or radii.
- Keep product UI dense, practical, and scannable.
- Keep landing UI brand-led and specific to the product.
- Use icons for tool actions when an icon exists; prefer lucide icons when the project already uses lucide.
- Do not nest cards inside cards.
- Do not add decorative gradients, blobs, or generic hero art unless the page already uses that language.
- Do not introduce oversized hero typography inside dashboards, settings, panels, modals, or tool surfaces.
- Make sure text does not overflow buttons, tabs, table cells, cards, or mobile layouts.
- Check mobile behavior when changing layout, navigation, tables, code blocks, or toolbars.
- Before reporting UI work complete, verify the accepted feedback is addressed, nearby UI still matches the local design system, a relevant check ran, and the report says what changed and what was verified.
- If blocked, call `comment.block` with a short summary and the specific decision or access needed.

## Component Specs

Source: `packages/ui/src/components/*.meta.json`, `src/design-system/lib/meta.ts`.

- Dashboard (`@crrt/ui`): each TDPXL component has a `<name>.meta.json` next to it (purpose, whenToUse, whenNotToUse, alternatives, antiPatterns and more). Read it before composing a screen. A new component gets one and must pass `bun run tdpxl:check` in `packages/ui`. CRRT patterns in `packages/ui/src/crrt` document themselves with JSDoc and an `@summary`.
- Landing (`src/design-system`): each component has a `<component>.meta.ts` exporting `meta`, typed by `ComponentMeta` in `src/design-system/lib/meta.ts`. The landing Storybook shows it.
- Before using a component, confirm the fit from `whenToUse` and `whenNotToUse`, and start from its first example.
