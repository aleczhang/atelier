#!/usr/bin/env bash
# Install this package into a fresh DSH home and check the web profile layer.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SPEC="${1:-file:${ROOT}}"

if [[ -x "$HOME/.nvm/versions/node/v24.24.0/bin/node" ]]; then
  export PATH="$HOME/.nvm/versions/node/v24.24.0/bin:$PATH"
fi

node -e '
const [major, minor, patch] = process.versions.node.split(".").map(Number)
const ok = major > 24 || (major === 24 && (minor > 9 || (minor === 9 && patch >= 0)))
if (!ok) {
  console.error(`Node ${process.versions.node} is too old. DSH 0.2.2 needs >=24.9.0. DSH 0.3 needs ^24.22.3 or >=26.13.1.`)
  process.exit(1)
}
'

if ! command -v pnpm >/dev/null 2>&1; then
  corepack enable
  corepack prepare pnpm@10 --activate
fi

if ! command -v dsh >/dev/null 2>&1; then
  PREFIX="${TMPDIR:-/tmp}/atelier-dsh-prefix"
  mkdir -p "$PREFIX"
  if [[ ! -x "$PREFIX/node_modules/.bin/dsh" ]]; then
    npm install --prefix "$PREFIX" "${DSH_PACKAGE:-@deepseek-ai/dsh@0.3.0-rc.2}"
  fi
  export PATH="$PREFIX/node_modules/.bin:$PATH"
fi

HOME_DIR="$(mktemp -d "${TMPDIR:-/tmp}/atelier-dsh-home.XXXXXX")"
export DSH_HOME="$HOME_DIR"
export CI=1

echo "DSH $(dsh --version)"
echo "install spec: $SPEC"
dsh plugin --profile web add "$SPEC"

DUMP="$(dsh --profile web --dump-config)"
printf '%s\n' "$DUMP" > "$HOME_DIR/dump-config.txt"

require() {
  # grep -q in a pipe exits early and, with pipefail, looks like a miss.
  if ! grep -F -q -- "$1" <<<"$DUMP"; then
    echo "dump-config is missing: $1" >&2
    echo "---- dump-config ----" >&2
    printf '%s\n' "$DUMP" >&2
    exit 1
  fi
}

require "atelier"
require "defaultEnabled: true"
require "atelier-lead"
require "atelier-architect"
require "atelier-implementer"
require "atelier-verifier"
require "atelier-adversary"
require "atelier-shipper"
require "name: lead"
require "name: implementer"
require "name: verifier"

# Boot far enough to construct the plugin. --help must not start the server.
timeout 30 dsh --profile web --help >/dev/null

echo "verify-install ok"
echo "DSH_HOME=$DSH_HOME"
echo "dump=$HOME_DIR/dump-config.txt"
