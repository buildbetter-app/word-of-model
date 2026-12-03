#!/usr/bin/env bash
set -euo pipefail

out=.cache/wom/release-assets
mkdir -p "$out"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/package"

version=$(node dist/wom.mjs --version)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
if [[ $# != 1 || "$1" != "v$version" ]]; then
  printf '%s\n' 'Release tag must match the built version.' >&2
  exit 1
fi
IFS= read -r first_line < dist/wom.mjs
if [[ "$first_line" != '#!/usr/bin/env node' ]]; then
  printf '%s\n' 'Bundle needs a Node shebang to work as the tarball bin.' >&2
  exit 1
fi
install -m 0755 dist/wom.mjs "$tmp/package/wom.mjs"
cp LICENSE THIRD_PARTY_NOTICES.md "$tmp/package/"
printf '{"name":"word-of-model","version":"%s","bin":{"wom":"wom.mjs"},"license":"MIT"}\n' "$version" > "$tmp/package/package.json"
tarball="word-of-model-$version.tgz"
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -C "$tmp" -czf "$out/$tarball" package
(
  cd "$out"
  node --input-type=module -e '
    import { createHash } from "node:crypto";
    import { readFileSync } from "node:fs";
    const file = process.argv[1];
    const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
    process.stdout.write(hash + "  " + file + "\n");
  ' "$tarball" > SHA256SUMS
)
