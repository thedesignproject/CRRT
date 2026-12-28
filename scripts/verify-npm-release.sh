#!/usr/bin/env bash
set -euo pipefail

tag_prefix=$1
manifest=$2
version=$(node -p 'require(process.argv[1]).version' "$manifest")
tag="${tag_prefix}${version}"
release_commit=$(git rev-parse --verify --quiet "refs/tags/${tag}^{commit}") || {
  echo "::error::Missing release tag ${tag} in the repository" >&2
  exit 1
}

if [[ "$release_commit" != "$(git rev-parse HEAD)" ]]; then
  echo "::error::Release tag ${tag} must point to the checked-out trunk commit" >&2
  exit 1
fi
