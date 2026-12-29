#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
tool=$(Scripts/build-cli.sh)
swift build
bin=$(swift build --show-bin-path)
root=$(mktemp -d "$PWD/.build/studio-test.XXXXXXXX")
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/.local/bin" "$root/.config/modelsell" "$root/tmp" .build/shots
cp "$tool" "$root/.local/bin/modelsell"
objs=("$bin/ModelSell.build/resource_bundle_accessor.swift.o")
for file in Sources/ModelSell/*.swift; do
  [[ "$file" == */Entry.swift ]] || objs+=("$bin/ModelSell.build/${file##*/}.o")
done
swiftc -parse-as-library -swift-version 5 -target "$(uname -m)-apple-macos14.0" -I "$bin/Modules" \
  "${objs[@]}" Scripts/Smoke.swift -o "$root/Smoke"
SMOKE_ROOT="$root" node Scripts/fixture.mjs "$root/Smoke" "$PWD/.build/shots" "$@"
