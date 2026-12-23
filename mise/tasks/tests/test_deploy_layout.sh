#!/usr/bin/env bash
# Tests for the VPS stack in deploy/: compose shape and the backup script.
# Run via `mise run test` (or `bash mise/tasks/tests/test_deploy_layout.sh`).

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
DEPLOY="$ROOT/deploy"
WORK="$(mktemp -d)"
cleanup() {
    case "$WORK" in
        */tmp.*) command rm -r -- "$WORK" ;;
    esac
}
trap cleanup EXIT

assert "deploy/compose.yml exists" "$([ -f "$DEPLOY/compose.yml" ] && echo yes || echo no)" "yes"
assert "deploy/.env.example exists" "$([ -f "$DEPLOY/.env.example" ] && echo yes || echo no)" "yes"
assert "no service builds an image" "$(grep -c '^\s*build:' "$DEPLOY/compose.yml" 2>/dev/null)" "0"

# --- compose shape (needs docker) -----------------------------------
full_env() {
    cat <<'ENV'
LLM_HUB_DOMAIN=hub.example.com
LLM_HUB_MASTER_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
POSTGRES_PASSWORD=pw
ENV
}

if command -v docker >/dev/null 2>&1 && [ -f "$DEPLOY/compose.yml" ]; then
    full_env > "$WORK/full.env"
    if docker compose -f "$DEPLOY/compose.yml" --env-file "$WORK/full.env" config --format json \
        > "$WORK/config.json" 2> "$WORK/config.err"; then
        assert "deploy compose config validates" "yes" "yes"
        shape="$(python3 - "$WORK/config.json" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))
s = c["services"]
nets = lambda name: sorted((s[name].get("networks") or {}).keys())
print("ports=" + ",".join(sorted(n for n, v in s.items() if v.get("ports"))))
print("proxy_read_only=" + str(s["proxy"].get("read_only", False)))
print("proxy_cap_drop=" + ",".join(s["proxy"].get("cap_drop", [])))
print("postgres_nets=" + ",".join(nets("postgres")))
print("backup_nets=" + ",".join(nets("backup")))
print("internal_is_internal=" + str(c["networks"]["internal"].get("internal", False)))
print("edge_external=" + str(c["networks"]["edge"].get("external", False)))
print("edge_alias=" + ",".join(s["caddy"]["networks"]["edge"].get("aliases", [])))
print("on_edge=" + ",".join(sorted(n for n in s if "edge" in nets(n))))
print("caddy_config=" + " ".join(s["caddy"].get("command") or []))
PY
)"
        line() { printf '%s\n' "$shape" | awk -F= -v k="$1" '$1==k{print substr($0, length(k)+2)}'; }
        assert "nothing publishes ports (the shared edge owns 80/443)" "$(line ports)" ""
        assert "the edge network is the server's shared one" "$(line edge_external)" "True"
        assert "only caddy joins the edge network" "$(line on_edge)" "caddy"
        assert "the edge site points at caddy's alias" \
            "$(grep -c "reverse_proxy $(line edge_alias):80" "$DEPLOY/edge-site.caddy")" "1"
        assert "hub root FS is read-only" "$(line proxy_read_only)" "True"
        assert "hub drops all capabilities" "$(line proxy_cap_drop)" "ALL"
        assert "postgres is only on the internal network" "$(line postgres_nets)" "internal"
        assert "backup is only on the internal network" "$(line backup_nets)" "internal"
        assert "internal network has no egress" "$(line internal_is_internal)" "True"
        assert "caddy runs the VPS site" "$(line caddy_config | grep -c 'Caddyfile.vps')" "1"
    else
        assert "deploy compose config validates" "$(cat "$WORK/config.err")" "yes"
    fi

    # The packed server: standalone, published on localhost, version pinned.
    bash "$ROOT/scripts/pack-server.sh" v9.9.9 "$WORK/dist"
    tar -xzf "$WORK/dist/llm-hub-server.tar.gz" -C "$WORK"
    PACKED="$WORK/llm-hub-server"
    { cat "$PACKED/.env.example"; full_env; } > "$PACKED/.env"
    (cd "$PACKED" && docker compose config --format json) > "$WORK/packed.json" 2> "$WORK/packed.err"
    assert "the packed server runs standalone on localhost" "$(python3 - "$WORK/packed.json" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))
s = c["services"]
ports = [(n, p["host_ip"], p["published"]) for n, v in s.items() for p in v.get("ports", [])]
print(ports, bool(c["networks"]["edge"].get("external")), s["proxy"]["image"].rsplit(":", 1)[1])
PY
)" "[('caddy', '127.0.0.1', '8787')] False v9.9.9"
else
    printf '  skip - docker not found\n'
fi

# --- edge-install.sh -------------------------------------------------
E="$WORK/edge"
SITE="$E/sites/llm-hub.caddy"
mkdir -p "$E/sites" "$WORK/stack"
cp "$DEPLOY/edge-install.sh" "$DEPLOY/edge-site.caddy" "$WORK/stack/"
cat > "$E/reload.sh" <<'SH'
#!/usr/bin/env bash
echo reload >> "$(dirname "$0")/reloads"
[ "${FAKE_RELOAD_FAIL:-}" != 1 ]
SH
chmod +x "$E/reload.sh"
publish() {
    printf 'LLM_HUB_DOMAIN=%s\n' "$1" > "$WORK/stack/.env"
    EDGE_HOME="$E" bash "$WORK/stack/edge-install.sh" >/dev/null 2>&1
    echo $?
}
FAKE_RELOAD_FAIL=1; export FAKE_RELOAD_FAIL
assert "a rejected first site fails" "$(publish hub.example.com)" "1"
assert "... and leaves no site behind" "$(ls "$E/sites")" ""
unset FAKE_RELOAD_FAIL
assert "the site is published" "$(publish hub.example.com)" "0"
assert "... for the domain in .env" "$(grep -c '^hub.example.com {' "$SITE")" "1"
FAKE_RELOAD_FAIL=1; export FAKE_RELOAD_FAIL
assert "a rejected change fails" "$(publish other.example.com)" "1"
assert "... and the previous site is restored" "$(grep -c '^hub.example.com {' "$SITE")" "1"
unset FAKE_RELOAD_FAIL
rm -f "$E/reloads"
assert "a domain that is not a hostname is refused" "$(publish 'a.com { respond x }')" "1"
assert "an empty domain is refused" "$(publish '')" "1"
assert "... before the edge is touched" "$([ -f "$E/reloads" ] && echo reloaded || echo untouched)" "untouched"
assert "only the site file is left in sites/" "$(ls "$E/sites")" "llm-hub.caddy"

# --- backup.sh ------------------------------------------------------
mkdir -p "$WORK/bin" "$WORK/backups"
cat > "$WORK/bin/pg_dump" <<'SH'
#!/usr/bin/env bash
[ "${FAKE_PG_DUMP_FAIL:-}" = 1 ] && { echo "boom" >&2; exit 1; }
echo "DUMP"
SH
chmod +x "$WORK/bin/pg_dump"
touch -t 202001010000 "$WORK/backups/llm-hub-old.dump"

run_backup() {
    PATH="$WORK/bin:$PATH" BACKUP_DIR="$WORK/backups" LLM_HUB_BACKUP_KEEP_DAYS=14 \
        bash "$DEPLOY/backup.sh" --once >/dev/null 2>&1
}

FAKE_PG_DUMP_FAIL=1 run_backup
assert "a failed dump exits non-zero" "$?" "1"
assert "a failed dump leaves no partial file" "$(find "$WORK/backups" -name '*.partial' | wc -l | tr -d ' ')" "0"
assert "a failed dump prunes nothing" "$([ -f "$WORK/backups/llm-hub-old.dump" ] && echo kept || echo pruned)" "kept"

touch -t 202001010000 "$WORK/backups/llm-hub-20200101T000000Z.dump.partial"
run_backup
assert "a good dump exits zero" "$?" "0"
assert "a good dump prunes a stale .partial from a killed dump" "$(find "$WORK/backups" -name '*.partial' | wc -l | tr -d ' ')" "0"
assert "a good dump writes one new .dump" "$(find "$WORK/backups" -name 'llm-hub-2*.dump' | wc -l | tr -d ' ')" "1"
assert "a good dump prunes dumps older than the window" "$([ -f "$WORK/backups/llm-hub-old.dump" ] && echo kept || echo pruned)" "pruned"

# --- backup.sh --check (the backup service's healthcheck) -----------
mkdir -p "$WORK/health"
check_backup() {
    BACKUP_DIR="$WORK/health" LLM_HUB_BACKUP_EVERY_SECONDS=86400 \
        bash "$DEPLOY/backup.sh" --check >/dev/null 2>&1
    echo $?
}
assert "no dump yet is unhealthy" "$(check_backup)" "1"
touch -t 202001010000 "$WORK/health/llm-hub-20200101T000000Z.dump"
assert "a dump older than two intervals is unhealthy" "$(check_backup)" "1"
touch "$WORK/health/llm-hub-20991231T000000Z.dump"
assert "a recent dump is healthy" "$(check_backup)" "0"
if command -v docker >/dev/null 2>&1 && [ -f "$WORK/config.json" ]; then
    assert "backup service has a healthcheck" \
        "$(python3 -c 'import json,sys; print(" ".join(json.load(open(sys.argv[1]))["services"]["backup"].get("healthcheck",{}).get("test",[])))' "$WORK/config.json" | grep -c -- '--check')" "1"
fi

# --- release workflow ------------------------------------------------
# A digest artifact pattern for llm-hub must not also match llm-hub-web.
REL="$ROOT/.github/workflows/release.yml"
assert "release digest artifacts separate image and arch with _" \
    "$(grep -c 'digests_\${{ matrix.image.name }}_\${{ matrix.platform.arch }}' "$REL")" "1"
assert "release merge downloads only its own image's digests" \
    "$(grep -c 'pattern: digests_\${{ matrix.name }}_\*' "$REL")" "1"

assert "R2 latest/ is not moved by pre-release tags" \
    "$(grep -B1 'BUCKET/latest/' "$REL" | grep -c "!contains(github.ref_name, '-')")" "1"

# --- homepage (apps/site) --------------------------------------------
released="$(sed -nE 's/^ *- name: ((macos|linux)-[a-z0-9]+)$/llm-hub-collector-\1.tar.gz/p' "$REL"; echo llm-hub-server.tar.gz; echo SHA256SUMS)"
for page in index.html vi/index.html; do
    linked="$(grep -oE 'href="https://llm-hub.kingnnt.org/download/[^"]*' "$ROOT/apps/site/$page" | sed 's|.*/latest/||')"
    assert "$page links exactly the released files" "$(sort <<<"$linked")" "$(sort <<<"$released")"
done
commands() { awk '/<pre>/{p=1} p; /<\/pre>/{p=0}' "$ROOT/apps/site/$1"; }
assert "both languages give the same commands" "$(commands vi/index.html)" "$(commands index.html)"

assert "images are tagged with the git tag itself (LLM_HUB_VERSION uses it)" \
    "$(grep -c '^ *type=ref,event=tag$' "$REL")" "1"
assert "latest is not moved by pre-release tags (v1.2.0-rc.1)" \
    "$(grep -c "value=latest,enable=\${{ startsWith(github.ref, 'refs/tags/v') && !contains(github.ref, '-') }}" "$REL")" "1"

printf '\n%s assertions, %s failed\n' "$TESTS" "$FAILS"
[ "$FAILS" -eq 0 ]
