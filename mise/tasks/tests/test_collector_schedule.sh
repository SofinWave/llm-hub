#!/usr/bin/env bash
# Tests for scripts/collector-schedule.sh and scripts/pack-collector.sh.
# launchctl and systemctl are PATH shims that log their arguments, and HOME is
# a scratch directory, so no real job is touched.
# Run via `mise run test` (or `bash mise/tasks/tests/test_collector_schedule.sh`).

set -uo pipefail

TESTS=0
FAILS=0

assert() {
    local label="$1" actual="$2" expected="$3"
    TESTS=$((TESTS + 1))
    if [ "$actual" = "$expected" ]; then
        printf '  ok   - %s\n' "$label"
    else
        printf '  FAIL - %s (expected %q, got %q)\n' "$label" "$expected" "$actual"
        FAILS=$((FAILS + 1))
    fi
}

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCRIPT="$ROOT/scripts/collector-schedule.sh"
WORK="$(mktemp -d)"
cleanup() {
    case "$WORK" in
        */tmp.*) command rm -r -- "$WORK" ;;
    esac
}
trap cleanup EXIT

export HOME="$WORK/a & b"
export SHIM_LOG="$WORK/shims.log"
unset XDG_CONFIG_HOME XDG_STATE_HOME LLM_HUB_COLLECTOR_BIN
mkdir -p "$WORK/bin" "$HOME/.local/bin"
for tool in launchctl systemctl; do
    cat > "$WORK/bin/$tool" <<'SHIM'
#!/usr/bin/env bash
echo "$(basename "$0") $*" >> "$SHIM_LOG"
# `launchctl print` fails when the job is not loaded.
[ "$1" != print ]
SHIM
    chmod +x "$WORK/bin/$tool"
done
export PATH="$WORK/bin:/usr/bin:/bin"

run() { UNAME_S="$1" bash "$SCRIPT" "$2" 2>&1; }
logged() { grep -cF -- "$1" "$SHIM_LOG" 2>/dev/null; }
yes_no() { if "$@" >/dev/null 2>&1; then echo yes; else echo no; fi; }

PLIST="$HOME/Library/LaunchAgents/dev.llm-hub.collector.plist"
UNITS="$HOME/.config/systemd/user"
CONFIG="$HOME/.config/llm-hub/collector.toml"

# --- refusals -------------------------------------------------------
out="$(run Darwin install)"; rc=$?
assert "install refuses without the binary" "$rc" "1"
assert "... and says so" "$(grep -c 'not installed' <<< "$out")" "1"

printf '#!/bin/sh\n' > "$HOME/.local/bin/llm-hub-collector"
chmod +x "$HOME/.local/bin/llm-hub-collector"
out="$(run Darwin install)"; rc=$?
assert "install refuses before the first run wrote a config" "$rc" "1"
assert "... and names the config" "$(grep -cF 'collector.toml' <<< "$out")" "1"
assert "a refused install writes no plist" "$(yes_no test -f "$PLIST")" "no"

mkdir -p "$(dirname "$CONFIG")"
: > "$CONFIG"
run Plan9 install >/dev/null; rc=$?
assert "an unsupported OS is refused" "$rc" "1"
run Darwin nonsense >/dev/null; rc=$?
assert "an unknown command is refused" "$rc" "1"

# --- macOS ----------------------------------------------------------
mkdir -p "$(dirname "$PLIST")"
: > "$PLIST"
chmod 666 "$PLIST"
(umask 000; run Darwin install >/dev/null); rc=$?
assert "macOS install succeeds" "$rc" "0"
assert "plist is writable only by its owner (launchd refuses others)" \
    "$(find "$PLIST" -perm 644 | wc -l | tr -d ' ')" "1"
plist_value() {
    python3 -c 'import plistlib,sys
p = plistlib.load(open(sys.argv[1], "rb"))
v = p.get(sys.argv[2])
print(v[0] if isinstance(v, list) else v)' "$PLIST" "$1"
}
assert "plist runs the binary, special characters kept" \
    "$(plist_value ProgramArguments)" "$HOME/.local/bin/llm-hub-collector"
assert "plist runs every 15 minutes" "$(plist_value StartInterval)" "900"
assert "plist sets no environment by default" "$(plist_value EnvironmentVariables)" "None"
assert "macOS install loads the job" "$(logged 'launchctl bootstrap')" "1"

mkdir -p "$WORK/cfg/llm-hub"
: > "$WORK/cfg/llm-hub/collector.toml"
XDG_CONFIG_HOME="$WORK/cfg" run Darwin install >/dev/null
assert "plist passes on XDG_CONFIG_HOME" \
    "$(plist_value EnvironmentVariables)" "{'XDG_CONFIG_HOME': '$WORK/cfg'}"

run Darwin uninstall >/dev/null
assert "macOS uninstall removes the plist" "$(yes_no test -f "$PLIST")" "no"
assert "uninstall keeps the config" "$(yes_no test -f "$CONFIG")" "yes"
run Darwin uninstall >/dev/null; rc=$?
assert "uninstalling twice is fine" "$rc" "0"

# --- Linux ----------------------------------------------------------
run Linux install >/dev/null; rc=$?
assert "Linux install succeeds" "$rc" "0"
assert "service runs the binary" \
    "$(grep -cF "ExecStart=\"$HOME/.local/bin/llm-hub-collector\"" "$UNITS/llm-hub-collector.service")" "1"
assert "timer runs every 15 minutes" \
    "$(grep -cF 'OnUnitActiveSec=15min' "$UNITS/llm-hub-collector.timer")" "1"
assert "Linux install enables the timer" "$(logged 'enable llm-hub-collector.timer')" "1"
run Linux uninstall >/dev/null
assert "Linux uninstall removes both units" \
    "$(find "$UNITS" -name 'llm-hub-collector.*' | wc -l | tr -d ' ')" "0"

# --- packing --------------------------------------------------------
PACK="$WORK/repo"
mkdir -p "$PACK/scripts" "$PACK/target/some-target/release"
cp "$SCRIPT" "$ROOT/scripts/pack-collector.sh" "$PACK/scripts/"
cp "$HOME/.local/bin/llm-hub-collector" "$PACK/target/some-target/release/"
bash "$PACK/scripts/pack-collector.sh" some-target linux-x64 "$WORK/dist"
assert "only the archive is left in the output" "$(ls "$WORK/dist")" "llm-hub-collector-linux-x64.tar.gz"
assert "the archive holds the binary and the scheduler" \
    "$(tar -tzf "$WORK/dist/llm-hub-collector-linux-x64.tar.gz" | grep -v '/$' | sort | tr '\n' ' ')" \
    "llm-hub-collector-linux-x64/collector-schedule.sh llm-hub-collector-linux-x64/llm-hub-collector "

printf '\n%d tests, %d failures\n' "$TESTS" "$FAILS"
[ "$FAILS" -eq 0 ]
