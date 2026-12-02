#!/usr/bin/env bash
# Compatibility wrapper for existing documentation and muscle memory.
set -euo pipefail
cd "$(dirname "$0")/.."
exec node scripts/dev.mjs "$@"
