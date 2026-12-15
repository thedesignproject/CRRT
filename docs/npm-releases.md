# Publish the widget and Storybook addon to npm

Both workflows use [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)
with GitHub Actions OIDC. npm generates provenance automatically. Neither
workflow needs an npm token.

| Package | Release tag | Trusted workflow filename |
| --- | --- | --- |
| `@thedesignproject/crrt` | `v<version>` | `publish.yml` |
| `@thedesignproject/crrt-storybook` | `crrt-storybook-v<version>` | `publish-storybook-addon.yml` |

In each package's npm settings, select GitHub Actions, use `thedesignproject/CRRT`
with the exact filename above, leave the environment empty and allow `npm publish`.
A new connection expires unless its first publish succeeds within 48 hours.

Both packages can share one release PR. For the addon, update the version in
`packages/crrt-storybook/package.json` and its lockfile. Push each tag separately
on the same merge commit and verify the matching workflow and npm version
before pushing the next tag.

## Widget release

Merging to `trunk` deploys crrt.ai. Publishing `@thedesignproject/crrt` is a separate step.

1. Include the intended widget changes in a release PR. Update the root
   `package.json` version and `docs/CHANGELOG.md`; related changes can ship together.
2. Merge that PR after review and required checks pass.
3. When publishing is authorized, create and push the tag on that exact merge commit.
   Replace both values below. The version must match that commit's `package.json`.

```bash
release_version='0.3.23' # Example: replace with the release version.
release_commit='REPLACE_WITH_RELEASE_MERGE_COMMIT_SHA'
git fetch origin trunk --tags
git show "${release_commit}:package.json"
git merge-base --is-ancestor "$release_commit" origin/trunk &&
  git tag "v${release_version}" "$release_commit" &&
  git push origin "refs/tags/v${release_version}"
```

Do not overwrite an existing tag. Pushing the tag triggers `.github/workflows/publish.yml`.
A local tag alone does not publish anything.

4. Confirm that the matching publish run succeeds and npm shows the new version:

```bash
gh run list --workflow=publish.yml --commit "$release_commit" --limit 3
npm view "@thedesignproject/crrt@${release_version}" version
npm view @thedesignproject/crrt dist-tags.latest
```

Only then report it as released. Customers still need to update the dependency and redeploy.
