#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
cache="$HOME/Library/Caches/AI-Studio-dev"
if [[ "$(uname -m)" != arm64 ]]; then echo '需要 Apple Silicon Mac'; exit 1; fi
if [ -x "$cache/cargo/bin/cargo" ]; then
  export CARGO_HOME="$cache/cargo" RUSTUP_HOME="$cache/rustup" PATH="$cache/cargo/bin:$PATH"
fi
export CARGO_TARGET_DIR="$cache/target"
mkdir -p "$cache" releases
bash scripts/build-runtime.sh
(cd frontend && node_modules/.bin/tauri build --bundles app)
app="$CARGO_TARGET_DIR/release/bundle/macos/AI Studio.app"
ditto "$cache/runtime/studio-api" "$app/Contents/Resources/runtime"
xattr -cr "$app"
codesign --force --deep --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"
backend/.venv/bin/python scripts/check-bundle.py "$app"
stage=$(mktemp -d "$cache/dmg.XXXXXX")
trap 'rm -rf "$stage"' EXIT
ditto "$app" "$stage/AI Studio.app"
ln -s /Applications "$stage/Applications"
dmg="$root/releases/AI-Studio-$(node -p "require('./frontend/package.json').version")-arm64.dmg"
hdiutil create -volname "AI Studio" -srcfolder "$stage" -format UDZO -ov "$dmg"
hdiutil verify "$dmg"
echo "$dmg"
