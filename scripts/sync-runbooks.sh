#!/usr/bin/env bash
# Vendor the Prometheus Operator runbooks (Apache-2.0) into packages/support/data.
# They are committed, so the example works offline and out of the box. To update, bump
# COMMIT, run this script, and review the diff.
set -euo pipefail
REPO=https://github.com/prometheus-operator/runbooks
COMMIT=a685d14cf5128bb30e2bf935c3983decd772d885
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="$ROOT/packages/support/data/prometheus-operator-runbooks"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

git -C "$TMP" init -q
git -C "$TMP" fetch -q --depth 1 "$REPO" "$COMMIT"
git -C "$TMP" checkout -q FETCH_HEAD

rm -rf "$DEST"
mkdir -p "$DEST"
cp "$TMP/LICENSE" "$DEST/LICENSE"
(cd "$TMP/content/runbooks" && find . -name '*.md' ! -name '_index.md' | while read -r f; do
  mkdir -p "$DEST/$(dirname "$f")"
  cp "$f" "$DEST/$f"
done)
cat >"$DEST/SOURCE.md" <<MD
# Source

Runbooks from [prometheus-operator/runbooks]($REPO) at commit
[\`${COMMIT:0:7}\`]($REPO/tree/$COMMIT), licensed under the Apache License 2.0 (see
[LICENSE](LICENSE)). Copied unmodified by \`scripts/sync-runbooks.sh\`; only the
\`content/runbooks/**\` pages (without section index pages) are included.
MD
echo "vendored $(find "$DEST" -name '*.md' ! -name SOURCE.md | wc -l | tr -d ' ') runbooks at ${COMMIT:0:7}"
