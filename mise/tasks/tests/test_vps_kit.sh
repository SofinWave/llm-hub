#!/usr/bin/env bash
# Tests for the VPS deploy kit: the env tooling, the deploy library and the
# packed kit itself. The first two are the kit's own suites, shared with the
# other projects on the server.

set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
FAILS=0

# Straight to jq: a mise shim adds a noticeable start-up time to each of the
# suite's many calls.
if jq_bin="$(mise which jq 2>/dev/null)"; then
    PATH="$(dirname "$jq_bin"):$PATH"
fi

run() {
    printf '%s\n' "--- $1"
    shift
    "$@" || FAILS=$((FAILS + 1))
}

run "env tooling" bash "$ROOT/tools/env/test/run.sh"
# The library runs on the server only and uses GNU find, mv and touch.
if mv --version 2>/dev/null | grep -q GNU; then
    run "deploy library" bash "$ROOT/tools/deploy/vps.test.sh"
else
    echo "skip - deploy library tests need GNU coreutils (CI runs them)"
fi
if docker info >/dev/null 2>&1; then
    run "kit" bash "$ROOT/deploy/vps/check-kit.sh"
else
    echo "skip - docker not available"
fi

[ "$FAILS" -eq 0 ]
