#!/usr/bin/env bash
# Safe compatibility wrapper: inspect by default, clean up only with explicit --force.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "${1:-}" == "--force" ]]; then
  exec node scripts/dev.mjs --stop
fi
exec node scripts/dev.mjs --ports
