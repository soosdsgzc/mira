#!/bin/bash
set -eu
cache="$HOME/Library/Caches/AI-Studio-dev"
if [ -x "$cache/cargo/bin/cargo" ]; then
  export CARGO_HOME="$cache/cargo" RUSTUP_HOME="$cache/rustup" PATH="$cache/cargo/bin:$PATH"
fi
export CARGO_TARGET_DIR="$cache/target"
export STUDIO_DESKTOP=1
exec node_modules/.bin/tauri dev
