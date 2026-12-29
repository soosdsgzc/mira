#!/bin/bash
set -eu
cd "$(dirname "$0")"
test "$#" = 1
/usr/bin/xcrun --sdk macosx clang -arch arm64 -mmacosx-version-min=14.0 -O2 -fobjc-arc \
  -framework Foundation -framework Vision -framework CoreGraphics -framework CoreVideo read_text.m -o "$1"
