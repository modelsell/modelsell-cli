# GitHub Release Downloads

This source tree targets `v0.8.0`. The pinned download examples below refer to `v0.7.0`. Check the [published releases](https://github.com/modelsell/modelsell-cli/releases) and npm before using these links. Source code is licensed under MIT.

## Latest URLs

- macOS Apple Silicon: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-darwin-arm64
- macOS Intel: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-darwin-x64
- Linux ARM64: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-linux-arm64
- Linux x64: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-linux-x64
- Windows x64: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-win-x64.exe

## Versioned URLs after publication

- macOS Apple Silicon: https://github.com/modelsell/modelsell-cli/releases/download/v0.7.0/modelsell-darwin-arm64
- macOS Intel: https://github.com/modelsell/modelsell-cli/releases/download/v0.7.0/modelsell-darwin-x64
- Linux ARM64: https://github.com/modelsell/modelsell-cli/releases/download/v0.7.0/modelsell-linux-arm64
- Linux x64: https://github.com/modelsell/modelsell-cli/releases/download/v0.7.0/modelsell-linux-x64
- Windows x64: https://github.com/modelsell/modelsell-cli/releases/download/v0.7.0/modelsell-win-x64.exe
- npm package: https://github.com/modelsell/modelsell-cli/releases/download/v0.7.0/modelsell-cli-0.7.0.tgz
- SHA256 checksums: https://github.com/modelsell/modelsell-cli/releases/download/v0.7.0/SHA256SUMS

## Release Command

Validate the checkout before creating a release. Run `npm test` and `node scripts/check-catalog.mjs /path/to/pricing.json` with a public snapshot of `GET /api/pricing`. The latter only checks request shapes. It does not submit model requests.

After release approval, run these commands from the reviewed release commit.

```sh
git tag v0.7.0
git push origin main
git push origin v0.7.0
```

The release workflow tests and builds the tagged source, then uploads all five
binaries, the npm-format package, installers, and checksums to a draft Release.
Verify the workflow, download/check the assets, and publish the draft. Mirror the
same verified artifacts to the static download site; retain the versioned files.
The workflow does not publish to the npm registry; run `npm publish` from the
released commit after `npm login` (package: https://www.npmjs.com/package/modelsell-cli).

## Installer Script URLs

- macOS/Linux GitHub: https://raw.githubusercontent.com/modelsell/modelsell-cli/main/install.sh
- macOS/Linux fallback: https://static.modelsell.com/modelsell-cli/install.sh
- Windows GitHub: https://raw.githubusercontent.com/modelsell/modelsell-cli/main/install.ps1
- Windows fallback: https://static.modelsell.com/modelsell-cli/install.ps1
