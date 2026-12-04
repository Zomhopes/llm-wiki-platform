#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC_DIR="${1:-$ROOT_DIR/opencode-dev}"
OUT_BIN="${2:-$ROOT_DIR/resources/bin/darwin-arm64/opencode}"

if ! command -v bun >/dev/null 2>&1; then
  echo "ERROR: bun is not installed (expected ~/.bun/bin/bun)" >&2
  exit 1
fi

echo "[build-opencode] Using bun $(bun --version) on $SRC_DIR"
cd "$SRC_DIR"
bun install

echo "[build-opencode] Compiling darwin-arm64 single binary (--single --skip-web-ui)..."
PKG_VER="$(node -p "require('./package.json').version" 2>/dev/null || echo "2.4.3")"
OPENCODE_CHANNEL="${OPENCODE_CHANNEL:-local}" OPENCODE_VERSION="${OPENCODE_VERSION:-$PKG_VER}" bun run packages/cli/script/build.ts --single --skip-web-ui

BUILT_BIN="$(find "$SRC_DIR/packages/cli/dist" -type f -path "*/bin/opencode" | head -n 1)"
if [ -z "$BUILT_BIN" ] || [ ! -f "$BUILT_BIN" ]; then
  echo "ERROR: Could not locate built opencode binary under $SRC_DIR/packages/cli/dist" >&2
  find "$SRC_DIR/packages/cli/dist" -maxdepth 4 2>/dev/null || true
  exit 1
fi

mkdir -p "$(dirname "$OUT_BIN")"
cp -f "$BUILT_BIN" "$OUT_BIN"
chmod +x "$OUT_BIN"

echo "[build-opencode] Installed binary to $OUT_BIN"
ls -lh "$OUT_BIN"
"$OUT_BIN" --version || true
