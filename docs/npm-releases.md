# Publish the widget and Storybook addon to npm

Both workflows use [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)
with GitHub Actions OIDC. npm generates provenance automatically. Neither
workflow needs an npm token.

| Package | Release tag | Trusted workflow filename |
| --- | --- | --- |
| `@thedesignproject/crrt` | `v<version>` | `publish.yml` |
| `@thedesignproject/crrt-storybook` | `crrt-storybook-v<version>` | `publish-storybook-addon.yml` |

## Trusted publishing setup

Keep publishing paused until the checks below are complete.

1. In GitHub, create the `npm-release` environment. Under **Deployment branches
   and tags**, choose **Selected branches and tags**. Verify that its only rule
   is a branch rule for `trunk` and that branch protection is enabled.
2. Verify that the legacy `NPM_TOKEN` cannot publish either package. Record
   revocation or expiry of the credential, or confirm token publishing is
   disabled in both packages' npm settings. Remove the obsolete GitHub Actions
   secret after confirming it has no remaining consumers.
3. In each package's npm settings, configure the trusted publisher for
   `thedesignproject/CRRT` with the exact workflow filename above, set the
   environment to `npm-release` and allow `npm publish`. Replace any
   environment-less configuration and read back both bindings.
4. Validate each new binding on its next authorized release. A new connection
   expires unless its first publish succeeds within 48 hours.

Both packages can share one release PR. For the addon, update the version in
`packages/crrt-storybook/package.json` and its lockfile. Push both release tags
on the same merge commit and manually run the matching workflows from `trunk`.

## Widget release

Merging to `trunk` deploys crrt.ai. Publishing `@thedesignproject/crrt` is a separate step.

1. Include the intended widget changes in a release PR. Update the root
   `package.json` version and `docs/CHANGELOG.md`; related changes can ship together.
2. Merge that PR after review and required checks pass.
3. When publishing is authorized, create and push the tag on that exact merge commit
   while it is the tip of `trunk`. Use the version in that commit's `package.json`.

   ```bash
   release_version='0.3.23' # Example: replace with the release version.
   release_commit='REPLACE_WITH_RELEASE_MERGE_COMMIT_SHA'
   git fetch origin trunk --tags
   git show "${release_commit}:package.json"
   test "$release_commit" = "$(git rev-parse origin/trunk)" &&
     git tag "v${release_version}" "$release_commit" &&
     git push origin "refs/tags/v${release_version}"
   ```

4. Dispatch the widget publish workflow on `trunk`. For Storybook, use
   `publish-storybook-addon.yml` with the same `--ref trunk`. Each workflow
   checks that the tag for its package version points to the commit it builds.
   If `trunk` advanced before dispatch, prepare a new release commit with a new
   version and tag. Keep the original tag in place.

   ```bash
   gh workflow run publish.yml --ref trunk
   ```

5. Confirm that the matching publish run succeeds and npm shows the new version.

   ```bash
   gh run list --workflow=publish.yml --commit "$release_commit" --limit 3
   npm view "@thedesignproject/crrt@${release_version}" version
   npm view @thedesignproject/crrt dist-tags.latest
   ```

Only then report it as released. Customers still need to update the dependency and redeploy.
