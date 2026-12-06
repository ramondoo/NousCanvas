#!/usr/bin/env bash
# Run M0 core logic self-tests on JavaScriptCore (no Node required).
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp "${TMPDIR:-/tmp}/nouscanvas-tests.XXXXXX")"
trap 'rm -f "$TMP"' EXIT
cat "$DIR/core.js" "$DIR/tests/core-tests.js" > "$TMP"
osascript -l JavaScript "$TMP" 2>&1
