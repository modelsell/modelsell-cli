#!/bin/bash
# Build the current checkout for this Mac. Only the verified path goes to stdout.
set -euo pipefail
cd "$(dirname "$0")/../.."
arch=$(uname -m)
case "$arch" in
    arm64) target=node20-macos-arm64 ;;
    x86_64) target=node20-macos-x64 ;;
    *) echo "Unsupported Mac architecture: $arch" >&2; exit 1 ;;
esac

if [[ ! -x node_modules/.bin/esbuild || ! -x node_modules/.bin/pkg ]]; then
    echo "Run npm ci in the repository root to install the CLI build tools." >&2
    exit 1
fi
version=$(node <<'NODE'
const manifest = require('./package.json');
const lock = require('./package-lock.json');
if (manifest.version !== lock.version || manifest.version !== lock.packages[''].version) {
    throw new Error('CLI package and lockfile versions differ.');
}
for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
    const dir = 'node_modules/' + name;
    if (require('./' + dir + '/package.json').version !== lock.packages[dir].version) {
        throw new Error('Run npm ci to install the locked version of ' + name);
    }
}
console.log(manifest.version);
NODE
)

out="$PWD/macOS/.build/cli-$arch"
mkdir -p "$out"
stage=$(mktemp -d "$out/build.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
node_modules/.bin/esbuild bin/modelsell.js --bundle --platform=node --target=node20 \
    --format=cjs --outfile="$stage/modelsell.cjs" >&2
node_modules/.bin/pkg "$stage/modelsell.cjs" --targets "$target" --output "$stage/modelsell" >&2
lipo "$stage/modelsell" -verify_arch "$arch" >&2
codesign --verify --strict "$stage/modelsell" >&2
if [[ "$(env -i HOME="$stage" "$stage/modelsell" --version)" != "$version" ]]; then
    echo "Built CLI does not match package version $version." >&2
    exit 1
fi
mv -f "$stage/modelsell" "$out/modelsell"
printf '%s\n' "$out/modelsell"
