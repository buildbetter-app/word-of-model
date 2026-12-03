#!/usr/bin/env bash
set -euo pipefail

out=.cache/wom/release-assets
mkdir -p "$out"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/package"

version=$(node dist/wom.mjs --version)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
IFS= read -r first_line < dist/wom.mjs
if [[ "$first_line" != '#!/usr/bin/env node' ]]; then
  printf '%s\n' 'Bundle needs a Node shebang to work as the tarball bin.' >&2
  exit 1
fi
install -m 0755 dist/wom.mjs "$out/wom.mjs"
cp "$out/wom.mjs" "$tmp/package/wom.mjs"
cp LICENSE THIRD_PARTY_NOTICES.md "$tmp/package/"
printf '{"name":"word-of-model","version":"%s","bin":{"wom":"wom.mjs"},"license":"MIT"}\n' "$version" > "$tmp/package/package.json"
tarball="word-of-model-$version.tgz"
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -C "$tmp" -czf "$out/$tarball" package
(
  cd "$out"
  sha256sum wom.mjs "$tarball" > SHA256SUMS
)
