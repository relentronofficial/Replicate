#!/usr/bin/env bash
# Starts the stack and runs the Playwright happy path (roadmap task 14).
# Usage: scripts/e2e.sh   (SKIP_BUILD=1 to reuse images, KEEP_UP=1 to leave the stack running)
set -euo pipefail
cd "$(dirname "$0")/.."

# The e2e clips have no speech; skip the multi-GB speech model.
export ASR_PROVIDER="${ASR_PROVIDER:-none}"
build_flag=--build
[[ "${SKIP_BUILD:-}" == 1 ]] && build_flag=--no-build
[[ "${KEEP_UP:-}" == 1 ]] || trap 'docker compose down -v >/dev/null 2>&1' EXIT

docker compose up -d "$build_flag" --wait
pnpm --filter @replicut/e2e --fail-if-no-match e2e
