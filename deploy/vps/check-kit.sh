#!/usr/bin/env bash
# Builds the deploy kit, extracts it the way the host does, and proves it is
# complete: every file the tasks and the compose file need is inside, the
# compose file resolves against a shared env dir laid out like the host's, and
# the kit's own env tooling runs from the extracted copy (no git, nothing from
# this checkout). Catches a task or compose file referencing something
# deploy/vps/Dockerfile forgot to copy. Ported from the improve-ielts repo.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TAG="llm-hub-kit:check"
WORK="$(mktemp -d)"
cid=""
cleanup() {
  [ -z "$cid" ] || docker rm "$cid" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

docker build -q -f "$ROOT/deploy/vps/Dockerfile" --build-arg KIT_VERSION=ci-check -t "$TAG" "$ROOT" >/dev/null
cid="$(docker create "$TAG")"
docker cp "$cid:/kit" "$WORK/kit"
KIT="$WORK/kit"

fail=0
while IFS= read -r f; do
  [ -f "$KIT/$f" ] || { echo "check-kit: $f is missing from the kit" >&2; fail=1; }
done < <(
  printf '%s\n' VERSION docker-compose.yml backup.sh edge-site.caddy mise.toml .infisical.json apps/hub/.env.example \
    tools/env/lib.sh tools/env/pull tools/env/check tools/env/vps-values tools/deploy/vps.sh
  cd "$ROOT" && find mise/tasks/vps -type f
)
[ "$(cat "$KIT/VERSION" 2>/dev/null)" = "ci-check" ] || { echo "check-kit: wrong VERSION" >&2; fail=1; }
[ "$fail" = 0 ] || exit 1

# A shared env dir laid out like the host's: the kit's example, secrets filled in.
ENV_DIR="$WORK/home/shared/env"
mkdir -p "$ENV_DIR/apps/hub"
sed -e 's/^LLM_HUB_MASTER_KEY=$/&AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=/' -e 's/^POSTGRES_PASSWORD=$/&abc123/' \
  "$KIT/apps/hub/.env.example" > "$ENV_DIR/apps/hub/.env"

# From the extracted kit, outside any git repo: the env tooling, then compose
# the way the tasks run it.
export MISE_PROJECT_ROOT="$KIT" ENV_OUT_ROOT="$ENV_DIR" LLM_HUB_HOME="$WORK/home"
cd "$WORK"
bash "$KIT/mise/tasks/vps/env/check" >/dev/null
"$KIT/tools/env/vps-values" "$ENV_DIR" >/dev/null
# shellcheck source=tools/deploy/vps.sh
config="$(. "$KIT/tools/deploy/vps.sh" && deploy_compose_at "$KIT" config)"
for want in "image: ghcr.io/sofinwave/llm-hub:ci-check" "shared/backups/db" "kit/backup.sh" "shared/codex"; do
  grep -qF -- "$want" <<<"$config" || { echo "check-kit: compose has no '$want'" >&2; exit 1; }
done

# The site file as vps:deploy renders it. On stdin, not bind-mounted.
sed 's/__HOST__/hub.example.com/g' "$KIT/edge-site.caddy" \
  | docker run --rm -i --entrypoint sh caddy:2-alpine -c \
    'cat > /tmp/Caddyfile && caddy validate --config /tmp/Caddyfile --adapter caddyfile' >/dev/null 2>&1 \
  || { echo "check-kit: Caddy rejects edge-site.caddy" >&2; exit 1; }

echo "check-kit: OK"
