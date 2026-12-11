#!/usr/bin/env bash
set -euo pipefail

mkdir -p build

swiftc -O -target arm64-apple-macos12.0 \
  -framework Cocoa -framework ApplicationServices \
  src/native/SyntaxHookMac.swift -o build/syntax-hook-mac-arm64

swiftc -O -target x86_64-apple-macos12.0 \
  -framework Cocoa -framework ApplicationServices \
  src/native/SyntaxHookMac.swift -o build/syntax-hook-mac-x86_64

lipo -create build/syntax-hook-mac-arm64 build/syntax-hook-mac-x86_64 -output build/syntax-hook-mac
rm -f build/syntax-hook-mac-arm64 build/syntax-hook-mac-x86_64
chmod +x build/syntax-hook-mac
codesign -s - --force build/syntax-hook-mac || true

echo "Built universal build/syntax-hook-mac successfully."
