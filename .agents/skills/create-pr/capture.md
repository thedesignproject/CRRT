# Show what changed

1. Read the complete diff and the numbered files from the plan. Combine changes on the same page. Include each affected screen once, including screens affected by shared styles. For an isolated component use its Storybook iframe. When the detector misses a UI path, document the gap, fix the local rule in `review/plan.mjs` and include evidence. The base branch rules govern CI until merged.
2. Serve the plan's before and after commits separately from clean temporary copies with the project's normal setup and mock data. Check for free local ports. Leave 3000, 3001, 6006 and 6106 alone. Record each PID as you start it. In cleanup stop its children first, then that PID. Never stop a server by name or port. Never capture real accounts, secrets or personal information. Use the same viewport, fixtures and comparable states. For a new screen only run after, for a removed screen only before.
3. On a new machine or after tool changes, run `node .agents/skills/create-pr/review/ready.mjs`. If Playwright or Chromium is missing, install it without asking: rerun with the root package manager appended (npm, pnpm, yarn or bun) and fix what it reports. FFmpeg is only needed for clips. Check the relevant `gh` command supports `--attach`. Keep drafts and media in ignored `.pr-preview/`. Write `.pr-preview/flow.mjs` for this change. Example for a filter on one page with two changed files

```js
export const focus = 'reading-list'
export const views = [
  { id: focus, files: [0, 1], before: 'http://localhost:5211/', after: 'http://localhost:5212/', interactive: true }
]
export async function prepare(page, id, side, pointer) {
  await page.getByRole('heading', { name: 'Reading list' }).waitFor()
}
export async function demonstrate(page, id, pointer) {
  await pointer.click(page.getByRole('button', { name: 'Unread only' }))
  await page.getByRole('button', { name: 'Show all' }).waitFor()
}
```

Use descriptive lowercase hyphenated IDs. Map every numbered file to its views, repeating shared file numbers as needed. Use `kind: 'new'` or `kind: 'removed'` for one-sided views. Existing screens require both images. Mark changed interactions with `interactive: true` even if the detector missed them. Set `focus` to the primary view. Optionally export an even-pixel `viewport` with width and height for mobile.

Show at most 6 screens and record at most 2 interactions; the plan refuses more. Pick the screens a reviewer most needs. A view with `shown: false, reason: '…'` still covers its files but gets no screenshots and appears under "Not captured" with the reason. A view with `interactive: false, reason: '…'` gets screenshots and no recording, even if the detector flagged it. Use these when one screen already shows the change (a shared token or component on many pages) or nothing behaves differently. Setup, tooling and docs-only PRs show 1–3 representative screens and no recording unless behavior changed. Never stage a demonstration just to have a video. A missing or broken browser is not a reason to skip screens or recordings: use it only after `ready.mjs` with the package manager still fails, and quote that error in the reason. Standalone comment edits in JS/TS files (JSDoc, notes) don't count as UI changes.

In `prepare`, wait for the relevant UI and reach the state that makes the change obvious. Screenshots get no pointer, so use ordinary locator actions there. During recording use `pointer.click(locator)` and only use `pointer.moveTo(locator)` for a meaningful hover. In `demonstrate`, branch by ID and verify the outcome. Keep related actions in one clip per page. Aim for 5–15 seconds and stay within 60 seconds.

4. For an existing PR, read its latest body. For a new PR, fill out the applicable project template using its instructions. If multiple templates fit equally well, ask which to use. Keep the title rules, required fields, checklist states, comments and links. Save this draft in `.pr-preview/draft.md`. Never edit the template file.

5. Run `node .agents/skills/create-pr/review/capture.mjs origin/<target> .pr-preview/draft.md`. Inspect every image and recording for accuracy and privacy. Fix blank, identical, misleading or sensitive captures and regenerate. Each file must fit within 10 MB.
6. Review the generated `body.md` against the draft before publishing. Only the preview block should change on refresh. Preserve handwritten material and the hidden evidence markers. For unusual headings, move the block to the correct slot without duplicating a heading. Reconcile any newer edits first. Use the printed attachment flags with `gh pr create --draft --base <target> --head <branch> --title <title> --body-file <file>` or `gh pr edit <number> --body-file <file>`. Verify that GitHub actually renders all images and inline players. Repair the same PR if needed. Report blockers honestly and never fabricate evidence or edit markers to bypass a check.

## When the template forbids visuals in the body

Leave the PR body intact. Use the same capture command without the draft argument. As the PR author, start a separate comment with `<!-- agentic-ds:preview-comment -->` on its own line followed by the generated `preview.md`. With authorization to publish, use `gh pr comment <number> --body-file <file>` with the printed attachment flags. Check that `gh pr comment --help` supports attachments. When refreshing, edit only your own marked comment if it is your latest comment, or post a new marked one. Do not overwrite unrelated discussion.

The check runs on PR events. After posting the comment, rerun the UI evidence job if it ran before the preview was available. Verify that the job passed. Edits to comments alone do not trigger a new check.
