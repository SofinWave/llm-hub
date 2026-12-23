#!/usr/bin/env bash
# Tests for tools/deploy/vps.sh — the release, switch, edge and image-prune
# library the vps:* tasks run on the VPS. Offline: a fake docker and a fake
# edge proxy in a mktemp dir. Ported from the store repo.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

FAILED=0
PASSED=0

assert_eq() {
  local label="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    PASSED=$((PASSED + 1)); printf '  ok   %s\n' "$label"
  else
    FAILED=$((FAILED + 1))
    printf '  FAIL %s\n       expected: [%s]\n       actual:   [%s]\n' "$label" "$expected" "$actual"
  fi
}

assert_ok() {
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then
    PASSED=$((PASSED + 1)); printf '  ok   %s\n' "$label"
  else
    FAILED=$((FAILED + 1)); printf '  FAIL %s (expected exit 0)\n' "$label"
  fi
}

assert_fail() {
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then
    FAILED=$((FAILED + 1)); printf '  FAIL %s (expected a non-zero exit)\n' "$label"
  else
    PASSED=$((PASSED + 1)); printf '  ok   %s\n' "$label"
  fi
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Fake docker: pull (fails when FAKE_PULL_FAIL is set), create, cp <id>:/kit
# <dir> (copies $FAKE_KIT), rm, image ls/rm, and compose (logs its env and argv).
STUB="$TMP/docker"
cat > "$STUB" <<'STUBEOF'
#!/usr/bin/env bash
set -eu
cmd="$1"; shift
case "$cmd" in
  pull) [ -z "${FAKE_PULL_FAIL:-}" ] ;;
  create) echo fakeid ;;
  cp) cp -R "$FAKE_KIT" "$2" ;;
  rm) exit 0 ;;
  image)
    sub="$1"; shift
    case "$sub" in
      ls) [ -f "${FAKE_IMAGES:-}" ] || exit 0
          awk -v r="$1" '$1 == r { print $2, $3 }' "$FAKE_IMAGES" ;;
      rm) echo "$1" >> "$IMAGE_RM_LOG"
          if [[ " ${FAKE_IN_USE:-} " == *" $1 "* ]]; then exit 1; fi ;;
    esac ;;
  volume) [ -n "${FAKE_VOLUME:-}" ] ;;
  compose)
    [ -z "${FAKE_COMPOSE_FAIL:-}" ] || exit 1
    printf 'LLM_HUB_VERSION=%s LLM_HUB_BACKUP_DIR=%s LLM_HUB_CODEX_DIR=%s %s\n' \
      "${LLM_HUB_VERSION:-}" "${LLM_HUB_BACKUP_DIR:-}" "${LLM_HUB_CODEX_DIR:-}" "$*" >> "$COMPOSE_LOG" ;;
  *) echo "stub docker: unknown command $cmd" >&2; exit 2 ;;
esac
STUBEOF
chmod +x "$STUB"

export DOCKER="$STUB" COMPOSE_LOG="$TMP/compose.log" IMAGE_RM_LOG="$TMP/image-rm.log"
export LLM_HUB_HOME="$TMP/llm-hub" EDGE_HOME="$TMP/edge"
unset ENV_OUT_ROOT

make_kit() { # <version>
  FAKE_KIT="$TMP/kit-$1"
  rm -rf "$FAKE_KIT"
  mkdir -p "$FAKE_KIT"
  printf '%s\n' "$1" > "$FAKE_KIT/VERSION"
  cp "$ROOT/deploy/vps/edge-site.caddy" "$FAKE_KIT/"
  cp "$ROOT/deploy/compose.yml" "$FAKE_KIT/docker-compose.yml"
  export FAKE_KIT
}

write_env() { # <LLM_HUB_DOMAIN>
  mkdir -p "$LLM_HUB_HOME/shared/env/apps/hub"
  printf 'LLM_HUB_DOMAIN=%s\n' "$1" > "$LLM_HUB_HOME/shared/env/apps/hub/.env"
}

# Fake edge: reload.sh succeeds unless the site file holds "reject".
mkdir -p "$EDGE_HOME/sites"
cat > "$EDGE_HOME/reload.sh" <<'STUBEOF'
#!/usr/bin/env bash
! grep -qs reject "$(dirname "$0")/sites/llm-hub.caddy"
STUBEOF
chmod +x "$EDGE_HOME/reload.sh"

# shellcheck source=SCRIPTDIR/vps.sh
. "$ROOT/tools/deploy/vps.sh"

echo "paths"
assert_eq "env dir defaults under shared" "$LLM_HUB_HOME/shared/env" "$(deploy_env_dir)"
assert_eq "ENV_OUT_ROOT wins" "/x/env" "$(ENV_OUT_ROOT=/x/env deploy_env_dir)"

echo "deploy_fetch_kit"
make_kit v1.0.0
assert_eq "prints the kit's VERSION" "v1.0.0" "$(deploy_fetch_kit v1.0.0 2>/dev/null)"
assert_ok "extracted to releases/v1.0.0" test -f "$LLM_HUB_HOME/releases/v1.0.0/edge-site.caddy"
echo stale > "$LLM_HUB_HOME/releases/v1.0.0/marker"
deploy_fetch_kit v1.0.0 >/dev/null 2>&1
assert_ok "a version on disk is kept as is" test -f "$LLM_HUB_HOME/releases/v1.0.0/marker"
assert_fail "a failed pull fails" env FAKE_PULL_FAIL=1 bash -c ". '$ROOT/tools/deploy/vps.sh'; deploy_fetch_kit v9"
make_kit "../evil"
assert_fail "an invalid VERSION fails" deploy_fetch_kit evil
assert_eq "no temp dir is left behind" "" "$(find "$LLM_HUB_HOME/releases" -maxdepth 1 -name '.incoming.*')"

echo "deploy_switch / deploy_previous"
assert_fail "no previous before any switch" deploy_previous
deploy_switch v1.0.0
assert_eq "current → v1.0.0" "v1.0.0" "$(deploy_current_version)"
make_kit v1.1.0; deploy_fetch_kit v1.1.0 >/dev/null 2>&1
deploy_switch v1.1.0
assert_eq "current → v1.1.0" "v1.1.0" "$(deploy_current_version)"
assert_eq "previous is v1.0.0" "v1.0.0" "$(deploy_previous)"
deploy_switch v1.1.0
assert_eq "re-switching to current keeps previous" "v1.0.0" "$(deploy_previous)"
assert_fail "switching to a missing release fails" deploy_switch v0.0.1

echo "deploy_hosts"
assert_fail "no pulled env fails" deploy_hosts
write_env "'hub.example.com'"
deploy_hosts
assert_eq "the domain, quotes stripped" "hub.example.com" "$HUB_HOST"
write_env ""
assert_fail "an empty domain fails" deploy_hosts
write_env "a.com { respond x }"
assert_fail "a non-hostname fails" deploy_hosts

echo "deploy_compose"
write_env "hub.example.com"
ENVF="$LLM_HUB_HOME/shared/env/apps/hub/.env"
: > "$COMPOSE_LOG"
deploy_compose ps
assert_eq "compose runs the resolved current release with the shared env and dirs" \
  "LLM_HUB_VERSION=v1.1.0 LLM_HUB_BACKUP_DIR=$LLM_HUB_HOME/shared/backups/db LLM_HUB_CODEX_DIR=$LLM_HUB_HOME/shared/codex -p llm-hub --env-file $ENVF -f $LLM_HUB_HOME/releases/v1.1.0/docker-compose.yml ps" \
  "$(cat "$COMPOSE_LOG")"
assert_ok "the shared dirs exist before docker can create them" test -d "$LLM_HUB_HOME/shared/codex"
: > "$COMPOSE_LOG"
touch "$ENVF.override"
deploy_compose ps
assert_ok ".env.override is read after .env" grep -qF -- "--env-file $ENVF --env-file $ENVF.override" "$COMPOSE_LOG"
rm "$ENVF.override"

echo "deploy_backup"
: > "$COMPOSE_LOG"
assert_ok "no database yet: nothing to do" deploy_backup
assert_eq "... and compose is not called" "" "$(cat "$COMPOSE_LOG")"
export FAKE_VOLUME=1
deploy_backup
assert_eq "dumps with the running release's backup service" "LLM_HUB_VERSION=v1.1.0 run --rm -T backup --once" \
  "$(sed -E 's/ LLM_HUB_BACKUP_DIR=.* -f [^ ]+//' "$COMPOSE_LOG")"
export FAKE_COMPOSE_FAIL=1
assert_fail "a failed dump fails" deploy_backup
unset FAKE_VOLUME FAKE_COMPOSE_FAIL

echo "deploy_edge_install"
deploy_edge_install "$LLM_HUB_HOME/current" >/dev/null 2>&1
assert_eq "site file rendered with the domain" "hub.example.com {" \
  "$(grep -m1 '{$' "$EDGE_HOME/sites/llm-hub.caddy")"
assert_eq "no temp or backup files left" "" "$(find "$EDGE_HOME/sites" -name '.llm-hub.*')"
good="$(cat "$EDGE_HOME/sites/llm-hub.caddy")"
make_kit v1.2.0
echo "reject" >> "$FAKE_KIT/edge-site.caddy"
deploy_fetch_kit v1.2.0 >/dev/null 2>&1
assert_fail "a refused reload fails" deploy_edge_install "$LLM_HUB_HOME/releases/v1.2.0"
assert_eq "the old site file is restored" "$good" "$(cat "$EDGE_HOME/sites/llm-hub.caddy")"
rm "$EDGE_HOME/sites/llm-hub.caddy"
assert_fail "a refused first install fails" deploy_edge_install "$LLM_HUB_HOME/releases/v1.2.0"
assert_ok "and leaves no site file" test ! -e "$EDGE_HOME/sites/llm-hub.caddy"
assert_fail "no edge proxy fails" env EDGE_HOME="$TMP/none" bash -c ". '$ROOT/tools/deploy/vps.sh'; deploy_edge_install '$LLM_HUB_HOME/current'"

echo "deploy_prune"
for v in v0.1.0 v0.2.0 v0.3.0 v0.4.0; do mkdir -p "$LLM_HUB_HOME/releases/$v"; touch -d '2020-01-01' "$LLM_HUB_HOME/releases/$v"; done
touch -d '2019-01-01' "$LLM_HUB_HOME/releases/v1.0.0"
deploy_prune 2
assert_eq "keeps current, previous and the 2 newest others" "v0.4.0 v1.0.0 v1.1.0 v1.2.0" \
  "$(deploy_release_versions | paste -sd' ')"

echo "images_prune"
cat > "$TMP/images" <<'IMGEOF'
ghcr.io/sofinwave/llm-hub v1.1.0 a1
ghcr.io/sofinwave/llm-hub v1.0.0 a2
ghcr.io/sofinwave/llm-hub <none> a3
ghcr.io/sofinwave/llm-hub-web v1.1.0 w1
ghcr.io/sofinwave/llm-hub-web v0.9.0 w2
ghcr.io/sofinwave/llm-hub-deploy v0.9.0 d1
IMGEOF
: > "$IMAGE_RM_LOG"
FAKE_IMAGES="$TMP/images" FAKE_IN_USE="ghcr.io/sofinwave/llm-hub-web:v0.9.0" images_prune v1.1.0 v1.0.0 >/dev/null
assert_eq "removes every other tag and <none>" \
  "a3 ghcr.io/sofinwave/llm-hub-web:v0.9.0 ghcr.io/sofinwave/llm-hub-deploy:v0.9.0" \
  "$(paste -sd' ' "$IMAGE_RM_LOG")"
assert_fail "refuses an empty keep list" images_prune

echo "vps-values"
values() { # <KEY=value>... over a valid base (the last one wins)
  printf '%s\n' "LLM_HUB_DOMAIN=hub.example.com" "LLM_HUB_MASTER_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" \
    "POSTGRES_PASSWORD=abc123" "$@" > "$ENVF"
  "$ROOT/tools/env/vps-values" "$LLM_HUB_HOME/shared/env"
}
assert_ok "valid values pass" values
# shellcheck disable=SC2016 # a literal dollar
assert_ok "a single-quoted password with a dollar passes" values 'LLM_HUB_ADMIN_PASSWORD='"'"'pa$$word1'"'"
assert_fail "an empty master key fails" values "LLM_HUB_MASTER_KEY="
assert_fail "a master key of the wrong size fails" values "LLM_HUB_MASTER_KEY=c2hvcnQ="
assert_fail "a URL as the domain fails" values "LLM_HUB_DOMAIN=https://hub.example.com"
assert_fail "a database password that breaks the URL fails" values "POSTGRES_PASSWORD=a@b/c"
assert_fail "a short admin password fails" values "LLM_HUB_ADMIN_PASSWORD=short"
# shellcheck disable=SC2016 # a literal dollar
assert_fail "a value compose would expand fails" values 'LLM_HUB_ADMIN_PASSWORD="it'"'"'s$HOME1"'

echo
echo "$PASSED passed, $FAILED failed"
[ "$FAILED" = 0 ]
