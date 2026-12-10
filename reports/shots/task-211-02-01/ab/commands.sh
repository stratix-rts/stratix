#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"

case "${1:-all}" in
  all)
    # Creates an isolated detached A worktree, starts A/B Gateway + Vite, captures,
    # stitches, then stops only its recorded PID trees and removes temporary data.
    exec node "$HERE/run-ab.mjs"
    ;;
  check)
    node --check "$HERE/capture.mjs"
    node --check "$HERE/run-ab.mjs"
    ;;
  capture-a|capture-b)
    # For an already running isolated instance only; all starts and captures above.
    version="${1#capture-}"
    version="${version^^}"
    if [[ "$version" == "A" ]]; then
      commit="54a38870c7a2b62d2c337b316be13da9f4ca6cc4"
      app_port=17681
      service_port=17881
    else
      commit="2e5c517a7460953f0b4466c233eb712f576291de"
      app_port=17682
      service_port=17882
    fi
    TASK_211_VERSION="$version" \
    TASK_211_COMMIT="$commit" \
    TASK_211_APP_URL="http://127.0.0.1:$app_port/" \
    TASK_211_WORLD_SYNC_URL="ws://127.0.0.1:$service_port/ws/world-sync" \
    TASK_211_OUTPUT_DIR="$HERE/$version" \
    TASK_211_CHROMIUM_EXECUTABLE="${TASK_211_CHROMIUM_EXECUTABLE:-/usr/bin/chromium}" \
      node "$HERE/capture.mjs"
    ;;
  stitch)
    for scenario in empty preview long-goal service-failure large-roster; do
      for width in 1440 640; do
        python3 /home/hotjp/Work/stratix-docs/scripts/ab-stitch.py \
          "$HERE/A/$scenario-${width}x900.png" \
          "$HERE/B/$scenario-${width}x900.png" \
          "$HERE/$scenario-${width}x900.png" \
          "A 54a38870 baseline - no TeamPlan preview" \
          "B 2e5c517a candidate"
      done
    done
    ;;
  *)
    printf 'Usage: %s [all|check|capture-a|capture-b|stitch]\n' "$0" >&2
    exit 2
    ;;
esac
