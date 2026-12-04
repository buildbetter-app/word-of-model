#!/usr/bin/env bash
set -euo pipefail

scope=${1:-full}
case "$scope" in full|refresh) ;; *) printf '%s\n' 'Unknown verification scope' >&2; exit 2 ;; esac

pnpm typecheck
if [[ "$scope" == full ]]; then
  pnpm verify:workspace
  pnpm check:strings
  pnpm catalog:check
fi
pnpm test:parsers
pnpm build
pnpm check:bundle
if [[ "$scope" == full ]]; then
  node e2e/checks/shipping.ts
fi
pnpm e2e
