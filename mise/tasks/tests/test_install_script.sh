#!/usr/bin/env bash
# Tests for apps/site/install.sh against a fake download server (file://).
# Run via `mise run test`.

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
WORK="$(mktemp -d)"
trap 'command rm -r -- "$WORK"' EXIT
mkdir -p "$WORK/bin" "$WORK/home" "$WORK/tmp"

# publish <version>: archives whose collector prints "<version> <platform>".
publish() {
    local out="$WORK/r2/$1" p n
    mkdir -p "$out"
    for p in macos-arm64 macos-x64 linux-x64 linux-arm64; do
        n="llm-hub-collector-$p"
        mkdir -p "$WORK/pack/$n"
        printf '#!/bin/sh\necho "%s %s"\n' "$1" "$p" > "$WORK/pack/$n/llm-hub-collector"
        cp "$ROOT/scripts/collector-schedule.sh" "$WORK/pack/$n/"
        tar -C "$WORK/pack" -czf "$out/$n.tar.gz" "$n"
    done
    (cd "$out" && { sha256sum -- *.tar.gz 2>/dev/null || shasum -a 256 -- *.tar.gz; } > SHA256SUMS)
}
cat > "$WORK/bin/uname" <<'SH'
#!/bin/sh
case "$1" in -s) echo "$FAKE_OS" ;; -m) echo "$FAKE_ARCH" ;; esac
SH
cat > "$WORK/bin/sysctl" <<'SH'
#!/bin/sh
echo "${FAKE_ARM64:-0}"
SH
chmod +x "$WORK/bin/uname" "$WORK/bin/sysctl"

# run <os> <arch> [VAR=value...]: installs, prints the exit code.
run() {
    local os="$1" arch="$2"
    shift 2
    env -u XDG_CONFIG_HOME PATH="$WORK/bin:$PATH" HOME="$WORK/home" TMPDIR="$WORK/tmp" \
        FAKE_OS="$os" FAKE_ARCH="$arch" LLM_HUB_DOWNLOAD_URL="file://$WORK/r2" "$@" \
        sh < "$ROOT/apps/site/install.sh" > "$WORK/out" 2>&1
    echo $?
}
BIN="$WORK/home/.local/bin"
publish latest
publish v0.0.9

assert "installs on Linux x64" "$(run Linux x86_64)" "0"
assert "... the matching build" "$("$BIN/llm-hub-collector")" "latest linux-x64"
assert "... with the scheduler" "$([ -x "$BIN/collector-schedule.sh" ] && echo yes)" "yes"
assert "... and says what to do next" "$(grep -c 'collector-schedule.sh install' "$WORK/out")" "1"
run Linux aarch64 > /dev/null
assert "Linux arm64" "$("$BIN/llm-hub-collector")" "latest linux-arm64"
run Darwin x86_64 > /dev/null
assert "macOS on Intel" "$("$BIN/llm-hub-collector")" "latest macos-x64"
run Darwin x86_64 FAKE_ARM64=1 > /dev/null
assert "macOS on Apple silicon under Rosetta" "$("$BIN/llm-hub-collector")" "latest macos-arm64"
run Darwin arm64 LLM_HUB_VERSION=v0.0.9 > /dev/null
assert "a chosen version" "$("$BIN/llm-hub-collector")" "v0.0.9 macos-arm64"

mkdir -p "$WORK/home/.config/llm-hub"
touch "$WORK/home/.config/llm-hub/collector.toml"
run Darwin arm64 > /dev/null
assert "an upgrade replaces the binary" "$("$BIN/llm-hub-collector")" "latest macos-arm64"
assert "... without the first-run steps" "$(grep -c 'Next:' "$WORK/out")" "0"

publish v0.0.8
echo tampered >> "$WORK/r2/v0.0.8/llm-hub-collector-linux-x64.tar.gz"
assert "a checksum mismatch fails" "$(run Linux x86_64 LLM_HUB_VERSION=v0.0.8)" "1"
assert "... and keeps the installed binary" "$("$BIN/llm-hub-collector")" "latest macos-arm64"
assert "a missing version fails" "$(run Linux x86_64 LLM_HUB_VERSION=v9.9.9)" "1"
assert "an unsupported system fails" "$(run FreeBSD x86_64)" "1"
assert "an unsupported CPU fails" "$(run Linux riscv64)" "1"
assert "no temporary files are left" "$(ls -A "$WORK/tmp")" ""

printf '\n%s assertions, %s failed\n' "$TESTS" "$FAILS"
[ "$FAILS" -eq 0 ]
