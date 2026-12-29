#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
arch=$(uname -m)
tool=$(Scripts/build-cli.sh)
swift build -c release
out=$(swift build -c release --show-bin-path)
stage=$(mktemp -d "$PWD/.build/distribution.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
app="$stage/ModelSell.app"
contents="$app/Contents"
res="$contents/Resources"
mkdir -p "$contents/MacOS" "$contents/Helpers" "$res" "$stage/AppIcon.iconset" dist
cp Info.plist "$contents"
cp "$out/ModelSell" "$contents/MacOS/"
strip -x "$contents/MacOS/ModelSell"
cp "$tool" "$contents/Helpers/modelsell"
cp ../LICENSE "$res/CLI-LICENSE"
cp ../node_modules/@iarna/toml/LICENSE "$res/TOML-LICENSE"
cp ../node_modules/ws/LICENSE "$res/WS-LICENSE"
ditto "$out/ModelSell_ModelSell.bundle/Branding" "$res/Branding"
swift Scripts/icon.swift "$res/Branding/modelsell.png" "$stage/icon.png"
for side in 16 32 128 256 512; do
    sips -z "$side" "$side" "$stage/icon.png" --out "$stage/AppIcon.iconset/icon_${side}x${side}.png" >/dev/null
    sips -z "$((side*2))" "$((side*2))" "$stage/icon.png" --out "$stage/AppIcon.iconset/icon_${side}x${side}@2x.png" >/dev/null
done
iconutil -c icns "$stage/AppIcon.iconset" -o "$res/AppIcon.icns"
plutil -lint "$contents/Info.plist"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict --verbose=2 "$app"
test "$(env -i HOME="$stage" "$contents/Helpers/modelsell" --version)" = "$(node -p "require('../package.json').version")"
node Scripts/verify-packaged-mcp.mjs "$app"
archive="ModelSell-Mac-$(plutil -extract CFBundleShortVersionString raw Info.plist)-$arch.zip"
ditto -c -k --norsrc --keepParent "$app" "$stage/$archive"
if [[ -d dist/ModelSell.app ]]; then mv dist/ModelSell.app "$stage/previous.app"; fi
mv "$app" dist/
mv "$stage/$archive" "dist/$archive"
(cd dist && shasum -a 256 "$archive" > "$archive.sha256")
du -h "dist/$archive"
