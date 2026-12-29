# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.31] - 2026-12-29

This release also covers the Storybook addon (0.2.2) and the Chrome extension (1.1.3). Each is published separately.

To get the widget changes, update `@thedesignproject/crrt` and redeploy. Script tags that use `@0` pick up the new version once the CDN refreshes. Public props, types and defaults are the same. If you host the CRRT API yourself, update it first. Otherwise signing in again after an expired session clears the draft. That can also happen once to people who signed in before the update: when that older session expires, their next sign-in clears an unsent comment.

### Security
- Clear private feedback and unsent drafts when the person signs out, the signed-in account is replaced by another, or the project or API changes, and discard responses from the previous account. Changes made while React's `<Activity>` hides the widget apply before it is shown again.
- Keep the list, unsent drafts and pending sends when the app rebuilds its adapter, the same session is saved again or, in the npm widget, the page address changes.
- When a guest signs in from the widget, keep the draft and pending send and reload the list.
- An expired session hides private feedback but keeps the draft, also while the widget is hidden, unless another tab has already removed the session. The draft stays when the same person signs in again in the same tab. It is cleared when someone else signs in, or when the new sign-in happens in another tab. The same goes for an open edit of feedback that guests can also see, if the guest list has loaded by then.
- Apps that pass `personalComments` need to pass `viewerEmail` too, so a change of person is noticed. Pass it from the first render, because any later change clears the draft.
- Apps that pass `personalComments` or `viewerEmail` need to keep the widget mounted until the comment is sent. If it is still hidden when the screenshot is ready, the draft stays and the widget asks to send again.
- If the browser blocks storage, people who sign in need to keep the widget visible until their comment is sent. Hiding it signs them out and clears the draft. A comment that was still being prepared when the widget was hidden or removed is not sent.
- If a session expires in a tab still running an older widget version, updated tabs on the same site clear their draft, because the older version reports it the same way as a sign-out.
- Links to commented pages and to GitHub, Linear or Jira issues open only when they are full `http://` or `https://` addresses. Billing links from the agent panel open only `checkout.stripe.com` and `billing.stripe.com`, also with a self-hosted API.

### Fixed
- The "Saved" hint and send animations end when the widget is removed, or hidden with React's `<Activity>`. When you send two comments quickly, the second hint stays for its full time.
- A double click on Send counts as one.
- The recorder hint and launcher hover no longer stay on after `<Activity>` hides the widget and shows it again.

### Storybook addon 0.2.2
To get these changes, update `@thedesignproject/crrt-storybook` and redeploy your Storybook. If you host the CRRT API yourself, update it first.

- Signing out ends the session on the CRRT server too. If CRRT can't be reached, you stay signed in, see a message and can try again.
- The Sign out button appears as soon as sign-in finishes. Sign in and Sign out can't run at the same time for the same connection.
- New `signOutStorybook` export for custom integrations. It ends sessions started through the same import, not the panel's own session.

### Chrome extension 1.1.3
If you use the extension from the Chrome Web Store, Chrome installs this update by itself after the store approves it. If you build the extension for your own CRRT server, update the API first. Otherwise you can't send feedback to Linear or Jira from the extension.

- Includes the widget changes above for switching accounts, opening links, Send and the "Saved" hint.
- While the widget is open, the Internal and list scope choices stay until the person or project changes. The audience shown is the one sent. If Internal is not allowed, nothing is sent and the draft stays.
- Recording needs a CRRT account, which is free. Recordings on your computer belong to the account that made them. Older recordings without an account stay on your computer, and you can download them from the Recordings page after you sign in.
- Recording starts only after you accept the privacy notice, as commenting already does.
- Closing a tab while you record it saves the recording. Signing out during a recording asks first, and discards that recording if you confirm.
- If the Linear or Jira destination changes while you prepare an issue, nothing is sent. Copy your edits and open the draft again.

## [0.3.30] - 2026-12-20

### Added
- A script-tag install for sites not built with React, such as Astro, Webflow, Framer, WordPress or static HTML. `dist/crrt.js` bundles its own React and mounts from data attributes:
  `<script src="https://cdn.jsdelivr.net/npm/@thedesignproject/crrt@0/dist/crrt.js" data-project="proj_…" defer></script>`.
  Optional `data-api-base`, `data-theme` (`light`, `dark` or `system`) and `data-disabled` match the component props. `window.CRRT.mount()` and `window.CRRT.unmount()` handle pages that set the project at runtime. The React component install is unchanged.

### Changed
- The package's bare CDN URL (`cdn.jsdelivr.net/npm/@thedesignproject/crrt` or `unpkg.com/@thedesignproject/crrt`) now serves the self-contained `dist/crrt.js` instead of `dist/crrt.umd.js`. Link `dist/crrt.umd.js` directly to keep the build that expects React as a page global.

## [0.3.29] - 2026-12-14

### Changed
- The widget and Storybook addon (0.2.1) now use npm trusted publishing through GitHub Actions. Both releases update development tools and keep the same public APIs.

## [0.3.28] - 2026-12-04

### Added
- Touch screens show an Exit button while choosing what to comment on, so you can leave comment mode without a keyboard.

### Changed
- New comments save a selector that points at the clicked element even when an active state moves to another tab or card, or nearby ids repeat. Classes that usually mark state, such as `active`, `is-open` or `tab--selected`, are left out of new selectors. If a page names its active state another way, the pin hides instead of moving to the other tab. Selectors shown in the dashboard, issues and agent context can look different from before; saved selectors still resolve.
- Comment thumbnails show the whole screenshot instead of cropping it to fill the preview.

### Fixed
- Comment screenshots show the element you selected. Previously, scrolling right after a click, smooth scrolling, or entrance animations could capture a different part of the page or a blank area, as on the crrt.ai home page.
- Comments on selected text now include a screenshot of the selection.
- In comment mode, links that navigate as soon as they are pressed (as in the Next.js docs sidebar) no longer leave the page; the click drops a comment instead.
- In comment mode, dragging a carousel or slider moves it without opening a comment. Click a slide afterwards to comment on it.
- Screenshots no longer fail on pages using some multi-value font settings (as in the Vercel docs), and no longer paint closed menus kept in hidden web-component slots over the selected element (as on MDN).
- No screenshot is attached when the selected element is entirely outside the visible area, instead of a picture of something else.
- Pins stay on their spot in the element through scrolling, resizing, switching between desktop and mobile widths, and content loading above them, including on iPhone Safari. Pins hide while their element is hidden, removed, or scrolled out of its panel.
- Saved screenshots stored in the page open when clicked, instead of opening a blank tab.
- On narrow screens, the launcher no longer covers the screenshot while you write a comment.

## [0.3.27] - 2026-11-24

### Fixed
- Public widgets now show an error when the server rejects a new comment, keeping the draft so it can be sent again. Previously the send failed silently.
- Public widgets no longer offer Edit, which only changed the text on screen and was lost on reload. Widgets with a comments adapter keep Edit.
- Public widgets now show an error and undo the change when the server rejects an approval, instead of showing it as approved until the next reload.
- Public widgets keep a comment and show an error when the server rejects a delete, instead of hiding it until the next reload.
- The feedback name dialog keeps keyboard focus on "Log in to CRRT" while it connects, instead of dropping focus out of the dialog.
- Pin popovers near the bottom of the window open upward, and their action menu opens above the button when there is no room below, so Approve, Edit and Delete stay reachable.
- Escape closes the "Send feedback to…" and "Send to GitHub/Linear/Jira" dialogs, instead of closing the pin popover behind them. A send in progress can't be dismissed.
- The widget keeps you signed in across reloads and when opening the agent.
- Avatar initials keep emoji and other non-basic characters whole, instead of showing a broken character for names that start with one.

This version is prepared for review. Publishing requires the reviewed release commit, release tag, and successful npm workflow.

## [0.3.26] - Unreleased

### Fixed
- Hosted documents open text feedback only after activating capture with C or the feedback menu, preserving ordinary text selection and copying.
- Hosted reply and note composers stay within the viewport when their document target is offscreen.
- Escape dismisses an unsent hosted comment or reply while preserving the draft; C or Resume draft restores it.
- New hosted comments no longer display the redundant "open" status label.

### Added
- Conversation adapters can validate and capture quote context through `onTextSelection` during explicit feedback capture.

This version is prepared for review. Publishing requires the reviewed release commit, release tag, and successful npm workflow.

## [0.3.25] - Unreleased

### Added
- `FeedbackWidget` supports an optional `conversation` data adapter for its standard launcher, pins, composer, and sidebar; it supports host-owned feedback, replies, review actions, and in-memory draft recovery. Hosted documents import this package's source entry point, so shared widget UI changes apply to documents without copying components or updating a second widget dependency.
- Exported TypeScript types describe the widget props and conversation adapter.

### Changed
- Hosted document feedback uses the existing widget UI. Pin positions are persisted relative to the clicked element and preserved through reloads, layout changes, and in-memory draft recovery.

### Fixed
- Starting a whole-document note or a new point clears an abandoned passage, so feedback is saved against the intended target. Pending submissions retain their original selection.
- Hosted feedback preserves the actual captured text range and content-relative selector, including repeated text and nested paragraphs.
- Document reader confirmations respect newer session and access decisions; the workspace Feedback tab displays the published body for pinning while keeping unpublished edits separate.

This version is prepared locally. Publishing still requires the release PR, release tag, and successful npm workflow.

## [0.3.24] - Unreleased

### Added
- The feedback composer includes a Record action. Integrations can supply the optional `onRecord` callback to launch the Chrome-extension recorder; otherwise the widget dispatches `crrt:record-request` and displays instructions for opening the extension.

This version is prepared for the Record stack and is not published until its release tag and npm publish workflow complete. Recording storage, processing, and the Chrome extension are deployed separately from the widget package.

## [0.3.23] - 2026-10-29

Scope: changes that ship in the published `@thedesignproject/crrt` package. Dashboard, API, extension, Storybook addon, and MCP work since `v0.3.22` moves on `trunk` and is not part of this tarball. No public API change — `src/index.ts` still exports only `FeedbackWidget`, with unchanged props — hence a patch release.

### Fixed
- Modified `C` keypresses no longer open feedback mode. `Cmd`/`Ctrl`/`Alt`/`Shift`+`C` are ignored, so browser and OS shortcuts such as copy pass through to the host app.
- Screenshot capture supports modern CSS color functions (`oklab()` / `oklch()`). Capture now renders through `html2canvas-pro` 2.5.2, replacing the hand-rolled color-function parser that rewrote inline styles on a cloned document.
- A comment POST rejected by a Cloud plan limit (HTTP 402/409 with `code: "plan_limit"`) now throws the server's error message instead of returning `null`, so the widget surfaces the limit instead of appearing to fail silently.

### Changed
- `html2canvas` is gone; screenshot capture bundles `html2canvas-pro` (dev dependency, inlined into `dist/`, not externalized).
- Agent seat-limit copy now describes the plan's internal-user capacity rather than a fixed five-collaborator limit.

### Added
- Internal design-system primitives under `src/design-system/` (button, segmented control, section intro). Not part of the published entry point.

## [0.3.17] - 2026-08-13

### Added
- `<FeedbackWidget theme="light | dark | system">` lets integrations match the host application's appearance while preserving the existing dark theme by default.

## [0.3.7] - 2026-04-24

### Added
- `api/comments.ts` handles both `GET` and `POST` on one route.
- Handler unit tests (vitest) covering method dispatch, validation, and the silent-RLS failure mode.
- Widget unit tests (@testing-library/react + happy-dom) covering mount, fetch URL encoding, offline resilience, projectId refetch, and the full comment-submit path (POST body shape, duplicate-Send guard, failure-does-not-ghost).
- `getSelector` unit tests guarding the `INVALID_IDENT_CHARS` rename.
- `DELETE /api/comments?projectId=smoke-...` handler gated by a `SMOKE_CLEANUP_TOKEN` secret and scoped to `smoke-*` projectIds only. Smoke workflow uses it to remove its probe row after every round-trip.
- `.github/dependabot.yml` groups weekly dev / prod / actions updates so advisory churn does not drown signal.
- `scripts/bootstrap-branch-protection.sh` + `scripts/branch-protection.json` codify the required-checks rule so the protection config is reproducible from disk rather than tribal `gh api` lore.
- `consumer-smoke` job in the publish pipeline: `npm pack` the tarball, install it into a throwaway React 18 and React 19 app, and typecheck the import. Catches `exports` / `peerDependencies` / types mistakes that in-repo tests cannot.
- `npm run typecheck` script that type-checks `src/`, `api/`, and app surfaces together.
- `npm run test:coverage` script + v8 coverage reporter.
- GitHub Actions CI workflow:
  - `check (react 18)` / `check (react 19)` — matrix job running typecheck, tests-with-coverage, build, and a hard 50 KB ceiling on `dist/crrt.es.js`.
  - `audit` — `npm audit --omit=dev --audit-level=high` fails on high/critical advisories in **shipped runtime** deps. Dev-tool advisories are tracked via Dependabot rather than blocking merges on upstream churn the maintainers cannot fix.
  - `secrets` — gitleaks (pinned by `sha256`) scans the full history for committed credentials.
  - Concurrency cancellation on repeat pushes to the same ref.
  - Node version pinned via `.nvmrc`.
- Smoke workflow (`.github/workflows/smoke.yml`): on every successful Production deployment, probes `environment_url` with a unique `smoke-<ts>-<sha>` projectId, asserts the POSTed row round-trips through GET (matched by the unique probe id, not a shared string), and deletes the probe row on exit via the gated DELETE endpoint.
- Publish workflow (`.github/workflows/publish.yml`): on `v*` tags, verifies the tag matches `package.json`, runs the full check pipeline, and publishes to npm with provenance. Requires `NPM_TOKEN` secret.
- Branch protection requires `check (react 18)`, `check (react 19)`, `audit`, and `secrets` to pass before merging to `main`.
- Vercel build runs `npm run typecheck` before `vite build`, so type errors in `api/` block deploys.
- README section describing the library-vs-demo repo layout and the reference backend.

### Changed
- **BREAKING:** `apiBase` is now a required prop on `<FeedbackWidget>`. Previously the library fell back to a hardcoded URL pointing at the maintainer's Vercel deployment, silently funneling every consumer's data into one shared backend. Consumers must now point at their own deployment.
- `api/comments.ts` uses `.insert([...]).select()` so the server sends back the inserted row. Without `.select()`, Supabase responds `201` with no body even when RLS blocks the write, causing silent data loss.
- `INVALID_CLASS_CHARS` → `INVALID_IDENT_CHARS` in `src/lib/getSelector.ts`; the regex applies to both id and class selectors.
- `peerDependencies` widened to `react@^18 || ^19`.

### Removed
- `api/comment.ts` (singular). Collapsed into `api/comments.ts` (plural) with method dispatch.
- `src/lib/supabase.ts` — unused dead code.
- `sent` state and `fw-pop` keyframe — dead code.
- Hardcoded `API_BASE` constant in the widget.

### Fixed
- `res.set()` calls that crashed every non-`OPTIONS` response path with `FUNCTION_INVOCATION_FAILED` on Vercel. `res.set()` is an Express-style method not implemented on `VercelResponse`. Removed; CORS headers are set globally by `vercel.json`.
- `handleSend` now awaits the fetch with a synchronous `sendingRef` guard, preventing duplicate submissions from rapid Cmd+Enter. Optimistic sidebar update only runs on HTTP success, so failed requests no longer leave ghost comments in the UI.
- `x` / `y` fields are validated as finite numbers on the server; non-numeric values now return a clean 400 instead of leaking the underlying Postgres error.

### Security
- Leaked Supabase anon key (committed in the initial commit and accidentally pushed) has been rotated. `.gitleaksignore` carries the single fingerprint for that historical blob so the `secrets` gate still fails on any *new* leak without re-firing on the rotated one. The blob remains in git history for traceability; only the live credential matters and that one is gone.
- Row Level Security is enabled on the `comments` and `projects` tables; the deployed API uses the `service_role` key to bypass RLS legitimately. Anon-key traffic to the DB is denied by default.

## [0.3.4] - 2026-04-13

Initial published prototype. See git history before the `1.0.0-pre` window for early changes.
