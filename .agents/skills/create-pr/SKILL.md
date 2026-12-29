---
name: create-pr
description: Create or update a GitHub draft pull request in plain language when the user asks to open a PR, put finished work up for review, or refresh a PR. For wording alone, draft the text locally. Finishing an edit or answering a question never triggers publication.
---

# Create a pull request

## Check the scope

- Use the request, any linked issue, and the complete change since the branch split from its target. Check the remote, target branch, current branch, working tree and any open PR for this branch. Check for project PR templates, documented rules, PR skills and title or description checks. Follow explicit requirements first. Never infer a requirement from previous PRs. Use the writing suggestions below only where the project leaves the choice open.
- If asked only for a description or preview, return text without committing, uploading, pushing or creating a PR. For a PR request, keep unrelated edits out. Ask only when a material decision cannot be resolved from the work.
- Work on a feature branch. Stage specific files, inspect the staged changes for secrets and unintended output, and run the relevant checks using this project's documented commands. Commit only the requested work. Keep media and local drafts out of commits.

## Write for the person reviewing the change

Give the title one concrete outcome in everyday language. Use the words people see in the product. The title should make sense on its own in a list.

Start with the problem and what people can do now, usually in one or two sentences. If the reason is unknown, describe the observed change without inventing a motivation. A small correction may need just that sentence.

Add only the parts that help this reviewer, in this order.

- **How to try it** when someone can verify the result. Give a starting point, the action and the expected result. Use actual button labels. Keep prerequisites and limitations visible.
- **What I checked** when useful. Describe what actually passed, failed or remains untested. Separate a suggestion for the reviewer from a check you ran.
- **Worth knowing** for a real limitation, risk, rollout step or decision. Put a blocking concern at the top. Link a related issue or design when available.

For internal changes, describe who is affected and what gets easier or safer. Keep exact technical details when they matter to a decision. Avoid file inventories, unexplained acronyms, copied commit messages, empty headings and filler. Never claim the change is live just because a PR exists.

## Include visuals when the interface changes

Run `node .agents/skills/create-pr/review/plan.mjs origin/<target>` from the repo root after committing the intended changes and refreshing the target. Compare its output with the real diff. Skip media for non-UI work. If UI changed, follow the [capture guide](capture.md) before publishing: at most 6 screens and 2 recordings, and setup or tooling PRs show 1–3 representative screens with no video. If the UI changed but the plan is empty, check the detection rules before continuing. Use the project’s screenshots section when present. Otherwise add “See the change” before the checklist or after the opening explanation. If the body cannot contain media, use the author comment option in the guide. Keep the other pages collapsed. On updates preserve current evidence and replace outdated evidence.

## Publish and verify

Use the requested target. Push only the intended feature branch. Never force push or push to the default branch. Open one draft PR, or update the existing PR in place. Preserve the author's edits, required template fields and relevant links. If a command fails, check for a partially created PR before retrying. Read back the result, then return the PR link and any unresolved checks. Leave merging, reviewer requests and marking ready to the user unless specifically requested.
