#!/usr/bin/env bash
# One-time setup of llm-hub on the shared VPS, after the host itself is
# ready. The host baseline (Docker, mise, firewall, /app, the `edge` network
# and the edge proxy in /app/edge) belongs to every project and comes from the
# infrastructure repo (host/vps/x86_64/bootstrap.sh). Then, from this repo:
#
#   scp deploy/vps/bootstrap.sh <user>@<vps>:llm-hub-bootstrap.sh
#   ssh -t <user>@<vps> 'bash llm-hub-bootstrap.sh vX.Y.Z'
#
# `-t` is required: the script asks for the Infisical identity and the GHCR
# token, and without a terminal `read` shows no prompt and cannot hide what is
# typed — the secrets would be echoed into the scrollback.
#
# Idempotent: re-running it after a failure is safe. It starts nothing and
# touches neither DNS nor the edge; vps:deploy does that.
# Ported from the improve-ielts repo's deploy/vps/bootstrap.sh.
set -euo pipefail

if [ $# -ne 1 ]; then
  echo "usage: bootstrap.sh <tag>   (e.g. v0.1.0 — the release whose deploy kit to install first)" >&2
  exit 2
fi
TAG="$1"

if [ ! -t 0 ]; then
  echo "bootstrap: needs a terminal to read secrets without echoing them." >&2
  echo "  Run it again with: ssh -t <user>@<vps> 'bash llm-hub-bootstrap.sh $TAG'" >&2
  exit 2
fi
APP_ROOT="/app"
LLM_HUB_HOME="$APP_ROOT/llm-hub"
EDGE_HOME="$APP_ROOT/edge"
KIT_IMAGE="ghcr.io/sofinwave/llm-hub-deploy"

[ "$(id -u)" -ne 0 ] || { echo "bootstrap: run it as the deploy user, not root" >&2; exit 2; }

step() { printf '\n==> %s\n' "$*"; }
need_host() {
  echo "bootstrap: $1" >&2
  echo "  The host is not ready — run host/vps/x86_64/bootstrap.sh from the infrastructure repo first, then log in again." >&2
  exit 1
}

step "Host baseline"
command -v docker >/dev/null 2>&1 || need_host "docker is missing"
docker info >/dev/null 2>&1 || need_host "user $(id -un) cannot use docker (docker group not applied yet?)"
MISE="$(command -v mise 2>/dev/null || echo "$HOME/.local/bin/mise")"
[ -x "$MISE" ] || need_host "mise is missing"
command -v python3 >/dev/null 2>&1 || need_host "python3 is missing (the deploy's values check runs it)"
if [ ! -d "$APP_ROOT" ] || [ ! -w "$APP_ROOT" ]; then need_host "$APP_ROOT is missing or not writable"; fi
docker network inspect edge >/dev/null 2>&1 || need_host "the docker network edge is missing"
[ -x "$EDGE_HOME/reload.sh" ] || need_host "no edge proxy at $EDGE_HOME"
grep -qx "MISE_TRUSTED_CONFIG_PATHS=$APP_ROOT" /etc/environment 2>/dev/null \
  || need_host "/etc/environment has no MISE_TRUSTED_CONFIG_PATHS=$APP_ROOT"
export MISE_TRUSTED_CONFIG_PATHS="$APP_ROOT"
echo "ok: docker, mise, python3, $APP_ROOT, network edge, $EDGE_HOME"

step "Directories under $LLM_HUB_HOME"
mkdir -p "$LLM_HUB_HOME/releases" "$LLM_HUB_HOME/shared/state" "$LLM_HUB_HOME/shared/backups/db" \
  "$LLM_HUB_HOME/shared/codex" "$LLM_HUB_HOME/shared/env/apps/hub"
chmod 700 "$LLM_HUB_HOME/shared/env" "$LLM_HUB_HOME/shared/backups"

step "Infisical machine identity"
# Read by the kit's mise.toml ([env] _.file); tools/env logs in with it.
CREDS="$HOME/.config/llm-hub/infisical.env"
if [ -f "$CREDS" ]; then
  echo "already there: $CREDS"
else
  mkdir -p "$(dirname "$CREDS")"
  chmod 700 "$(dirname "$CREDS")"
  read -r -p "Client ID (identity with read access to prod only): " cid
  read -r -s -p "Client Secret: " csecret; echo
  ( umask 077
    printf 'INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=%s\nINFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET=%s\n' "$cid" "$csecret" > "$CREDS" )
  echo "wrote $CREDS (0600)"
fi

step "GHCR login"
# A read:packages PAT. docker keeps it in ~/.docker/config.json, and every
# vps:deploy pulls with it.
if ! docker pull -q "$KIT_IMAGE:$TAG" >/dev/null 2>&1; then
  read -r -p "GHCR user: " ghcr_user
  read -r -s -p "GHCR token (read:packages): " ghcr_token; echo
  printf '%s' "$ghcr_token" | docker login ghcr.io -u "$ghcr_user" --password-stdin
  docker pull -q "$KIT_IMAGE:$TAG" >/dev/null
fi

step "Kit $TAG"
# Inline rather than through tools/deploy/vps.sh: that library ships inside
# the kit, and this is the step that brings the first kit onto the host.
tmp="$(mktemp -d "$LLM_HUB_HOME/releases/.incoming.XXXXXX")"
cid="$(docker create "$KIT_IMAGE:$TAG")"
docker cp "$cid:/kit" "$tmp/kit"
docker rm "$cid" >/dev/null
version="$(head -1 "$tmp/kit/VERSION")"
if [ -d "$LLM_HUB_HOME/releases/$version" ]; then
  rm -rf "$tmp"
else
  mv "$tmp/kit" "$LLM_HUB_HOME/releases/$version"
  rm -rf "$tmp"
fi
if [ ! -e "$LLM_HUB_HOME/current" ]; then
  ln -sfn "releases/$version" "$LLM_HUB_HOME/current"
fi
echo "kit: releases/$version (current → $(readlink "$LLM_HUB_HOME/current"))"

( cd "$LLM_HUB_HOME/current" && "$MISE" install )

cat <<EOT

Done. Next:
  1. cd $LLM_HUB_HOME/current
  2. mise run vps:env:pull                  # proves the Infisical identity
  3. With the DNS record in place (docs/deploy-vps.md):
     mise run vps:deploy -- $TAG
EOT
