#!/usr/bin/env bash
# Downloads release assets (also from a draft release) by release id.
#
#   download-assets.sh <release-id> <dest-dir> <name-regex>...
#
# Each regex must match exactly one asset; a missing or ambiguous match
# fails with the list of assets, so a renamed bundle is caught at once.
# Needs GH_TOKEN and GITHUB_REPOSITORY (both set in GitHub Actions).
set -euo pipefail

release_id=$1
dest=$2
shift 2
mkdir -p "$dest"

assets=$(gh api "repos/$GITHUB_REPOSITORY/releases/$release_id/assets?per_page=100" \
  --jq '.[] | "\(.id)\t\(.name)"')

for pattern in "$@"; do
  matches=$(printf '%s\n' "$assets" | awk -F'\t' -v re="$pattern" '$2 ~ re')
  count=$(printf '%s' "$matches" | grep -c . || true)
  if [ "$count" -ne 1 ]; then
    echo "::error::Expected exactly one release asset matching /$pattern/, found $count."
    printf 'Assets of release %s:\n%s\n' "$release_id" "$(printf '%s\n' "$assets" | cut -f2)"
    exit 1
  fi
  id=$(printf '%s' "$matches" | cut -f1)
  name=$(printf '%s' "$matches" | cut -f2)
  gh api -H 'Accept: application/octet-stream' \
    "repos/$GITHUB_REPOSITORY/releases/assets/$id" > "$dest/$name"
  echo "Downloaded $name ($(wc -c < "$dest/$name") bytes)"
done
