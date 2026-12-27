# Screen visual tests

This is a local, screen-level Chromatic setup. It uses real CRRT views with fixed
fixture data; there is no component Storybook to maintain. The Playwright adapter
turns the captured screens into a temporary Storybook archive for Chromatic.

## Run locally

```sh
bun install
bunx playwright install chromium
bun run test:visual
bun run test:visual:types
```

`test:visual` builds the production harness, captures the selected states, builds
the archive, and compares every archive replay with its source PNG. It clears only
`artifacts/chromatic-simple/`. Screenshots, reports, and the static archive stay in
that ignored directory. Retries are disabled and a failed capture/replay fails the
command. Source PNGs are fidelity checks, not approved change baselines. Nonempty
adapter resource-error reports stop the archive build and upload.

## Scope

The explicit selection is in `tests/visual/inventory.ts`: 66 primary captures plus
three mobile checks, for 69 total.

| Surface | Captures | Examples |
| --- | ---: | --- |
| Public site | 16 | Homepage, docs, install, resources, article template, three tools, public audit states; mobile homepage |
| Dashboard | 23 | Feedback, details, settings, onboarding, inbox, billing, auth, MCP connections/consent, audit states; mobile feedback |
| Widget | 15 | Menu, selection, composer, sending/error/success, identity, sidebar, edit, tracker picker; mobile sidebar |
| Widget Agent | 4 | Ready, handoff, upgrade, service error |
| Extension popup | 8 | Disclosure, sign-in, project selection, restricted page, local feedback, import error |
| Storybook addon | 3 | Connected, sign-in required, offline |

There is one primary theme/viewport per surface. Add another only when it exercises
a distinct layout. Articles share one template baseline instead of repeating the
same screen for every content slug. The homepage captures its first viewport,
not dozens of overlapping scroll positions. Marketing videos use their shipped
poster images; playback is outside visual coverage.

The extension cases render the real popup source with browser API fixtures. They
do not test installing an extension or Chrome's background/permission lifecycle.
Normal unit and integration tests remain responsible for behavior beyond this
selected visual inventory. Adding a visual case is an explicit inventory change.

## Manual upload

Run from an up-to-date checkout of `trunk` so the upload does not publish a second
result on a PR commit.

```sh
bun run chromatic:local
```

This first repeats all local checks, then uses `CHROMATIC_PROJECT_TOKEN` from the
ignored `.env.docker.local` to upload to the existing CRRT project. Capture/build
steps do not load that environment file. Never commit the token. Chromatic's
baseline approval remains manual; visual differences do not automatically pass.

## GitHub Actions

Every PR, including forks and Dependabot, runs local capture and replay in
**Visual screens**. The read-only **UI Tests**, **UI Review**, and **PR result**
jobs report that local result. **PR comment** posts a summary only on
same-repository PRs from contributors other than Dependabot. Use the
**Visual screens** artifact to inspect PR reports and failure diagnostics.
Chromatic cloud snapshot approval runs on `trunk`.

A successful local run on a `trunk` push or a manual dispatch from `trunk`
passes captures to **Chromatic cloud** in the same run. The cloud job checks
out that run's commit and publishes the captures. A cloud failure or unavailable
comparison leaves diagnostics in the run and does not replace the local check.

Before merging, create the `chromatic-cloud` Actions environment with a selected
deployment branch rule for `trunk` and no tag rules. Add
`CHROMATIC_PROJECT_TOKEN` as an environment secret and remove the repository
copy and any organization copy available to this repository. Rotate the token
in Chromatic if replacing a credential previously available to branch workflows.
Before changing branch protection, confirm the required visual contexts resolve
to GitHub Actions checks. The checked-in contexts and live requirements can
differ. After the merge, watch a `trunk` run and verify the upload from the
existing CRRT Chromatic project. Baselines still require explicit approval in Chromatic.

## Verified cloud run

[Build 8](https://www.chromatic.com/build?appId=6aeae810ce4e3a1237160876&number=8)
on `test/chromatic-screens` captured all 69 snapshots with zero rendering errors
and zero skipped tests. Uploading 12 changed files (780.21 kB) took 11 seconds;
299 unchanged files were reused. Cloud capture took 44 seconds.
All 69 initial baselines were subsequently accepted manually in Chromatic.
During the initial run, the CLI's exit code 1 and JUnit `PENDING` failures
represented that review requirement, not rendering failures.

[Build 9](https://www.chromatic.com/build?appId=6aeae810ce4e3a1237160876&number=9)
passed all 69 tests with no visual changes and CLI exit code 0 using the CI
`--exit-zero-on-changes` flag. Upload took 55 seconds; cloud capture took 42
seconds. GitHub received `UI Tests: success` and `Test suite publish: success`
on the tested commit, confirming the linked project's native status delivery.

Local replay comparisons wait for stable consecutive frames. The renderer also
waits for layout/fonts after finishing entrance animations, preventing a cold
font-load frame from being used as the final checkpoint.
