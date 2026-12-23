#!/usr/bin/env bash
# Deploy library for the VPS (vps:* tasks). Source, do not execute.
#
# Layout on the host:
#   $LLM_HUB_HOME/releases/<version>/   one extracted kit per release
#   $LLM_HUB_HOME/current -> releases/<version>
#   $LLM_HUB_HOME/shared/env/           apps/hub/.env pulled from Infisical prod
#   $LLM_HUB_HOME/shared/state/previous the release before current, for rollback
#   $LLM_HUB_HOME/shared/backups/db/    dumps: one a day, one before each deploy
#   $LLM_HUB_HOME/shared/codex/        auth.json of a `codex login` (optional)
#
# The VPS runs several projects (/app/<project>); ports 80/443 and TLS belong
# to the shared edge proxy ($EDGE_HOME, infrastructure repo → host/edge). This
# stack's Caddy joins the `edge` network as llm-hub-gateway, and
# deploy_edge_install installs its site file into the edge.
#
# The kit is the image ghcr.io/sofinwave/llm-hub-deploy:<tag>, FROM scratch,
# every file under /kit, /kit/VERSION the image tag of the release's images,
# which is the git tag (release.yml) and names the release's directory. Variables are read
# when a function runs, never when this file is sourced, so tests can set
# LLM_HUB_HOME, EDGE_HOME and DOCKER freely.
#
# Ported from the improve-ielts repo's tools/deploy/vps.sh.

DEPLOY_KIT_IMAGE="ghcr.io/sofinwave/llm-hub-deploy"
DEPLOY_PROJECT="llm-hub"
IMAGES_REPOS="ghcr.io/sofinwave/llm-hub
ghcr.io/sofinwave/llm-hub-web
ghcr.io/sofinwave/llm-hub-deploy"

deploy_home() {
  printf '%s' "${LLM_HUB_HOME:-/app/llm-hub}"
}

deploy_env_dir() {
  printf '%s' "${ENV_OUT_ROOT:-$(deploy_home)/shared/env}"
}

deploy_edge_home() {
  printf '%s' "${EDGE_HOME:-/app/edge}"
}

_deploy_docker() {
  "${DOCKER:-docker}" "$@"
}

deploy_current_version() {
  local f
  f="$(deploy_home)/current/VERSION"
  [ -f "$f" ] || { echo "deploy: no release yet ($f is missing)" >&2; return 1; }
  head -1 "$f"
}

# deploy_fetch_kit <tag> — prints the version of the extracted kit.
deploy_fetch_kit() {
  local tag="$1" home releases incoming cid version
  home="$(deploy_home)"
  releases="$home/releases"
  mkdir -p "$releases"
  incoming="$(mktemp -d "$releases/.incoming.XXXXXX")"

  # Every failure removes the temp dir: a half-extracted kit must never sit in
  # releases/ under a name that looks like a real release.
  if ! _deploy_docker pull "$DEPLOY_KIT_IMAGE:$tag" >&2; then
    echo "deploy: cannot pull $DEPLOY_KIT_IMAGE:$tag (logged in to ghcr.io?)" >&2
    rm -rf "$incoming"; return 1
  fi
  if ! cid="$(_deploy_docker create "$DEPLOY_KIT_IMAGE:$tag")"; then
    rm -rf "$incoming"; return 1
  fi
  if ! _deploy_docker cp "$cid:/kit" "$incoming/kit" >&2; then
    _deploy_docker rm "$cid" >/dev/null 2>&1 || true
    rm -rf "$incoming"; return 1
  fi
  _deploy_docker rm "$cid" >/dev/null 2>&1 || true

  version="$(head -1 "$incoming/kit/VERSION" 2>/dev/null || true)"
  case "$version" in
    '' | */* | .*)
      echo "deploy: kit $tag has an invalid VERSION: '$version'" >&2
      rm -rf "$incoming"; return 1 ;;
  esac

  # Redeploying a version already on disk keeps that copy: it may be current.
  if [ -d "$releases/$version" ]; then
    rm -rf "$incoming"
  else
    mv "$incoming/kit" "$releases/$version"
    rm -rf "$incoming"
  fi
  printf '%s\n' "$version"
}

# deploy_switch <version> — points current at it, records the old one as previous.
deploy_switch() {
  local version="$1" home old=""
  home="$(deploy_home)"
  [ -d "$home/releases/$version" ] || {
    echo "deploy: no release $version in $home/releases" >&2
    return 1
  }
  mkdir -p "$home/shared/state"
  if [ -L "$home/current" ]; then
    old="$(basename "$(readlink "$home/current")")"
  fi
  # ln -sfn then mv -T: rename(2) is atomic, current is never missing.
  ln -sfn "releases/$version" "$home/current.next"
  mv -T "$home/current.next" "$home/current"
  if [ -n "$old" ] && [ "$old" != "$version" ]; then
    printf '%s\n' "$old" > "$home/shared/state/previous"
  fi
}

deploy_previous() {
  local home f v
  home="$(deploy_home)"
  f="$home/shared/state/previous"
  [ -f "$f" ] || { echo "deploy: no previous release to roll back to" >&2; return 1; }
  v="$(head -1 "$f")"
  [ -d "$home/releases/$v" ] || { echo "deploy: the previous release ($v) is no longer on disk" >&2; return 1; }
  printf '%s\n' "$v"
}

# deploy_prune <keep> — keeps the <keep> newest releases, always current and previous.
deploy_prune() {
  local keep="$1" home current previous n=0 name
  home="$(deploy_home)"
  current="$(basename "$(readlink "$home/current" 2>/dev/null || echo none)")"
  previous="$(head -1 "$home/shared/state/previous" 2>/dev/null || echo none)"
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    if [ "$name" = "$current" ] || [ "$name" = "$previous" ]; then
      continue
    fi
    n=$((n + 1))
    [ "$n" -gt "$keep" ] || continue
    rm -rf "${home:?}/releases/$name"
  done < <(find "$home/releases" -mindepth 1 -maxdepth 1 -type d ! -name '.*' \
             -printf '%T@ %f\n' | sort -rn | cut -d' ' -f2-)
  # Temp dirs of a fetch killed halfway; leave a recent one alone.
  find "$home/releases" -mindepth 1 -maxdepth 1 -name '.incoming.*' -mmin +60 \
    -exec rm -rf {} + 2>/dev/null || true
}

# deploy_release_versions prints every release still on disk, one per line.
# A release's directory name is its version, which is also its image tag.
deploy_release_versions() {
  find "$(deploy_home)/releases" -mindepth 1 -maxdepth 1 -type d ! -name '.*' \
    -printf '%f\n' 2>/dev/null | sort
}

# _deploy_env_value <file> <key> — the value of KEY in a pulled .env, one pair
# of surrounding quotes stripped; empty when absent.
_deploy_env_value() {
  local v
  v="$(grep -m1 -E "^[[:space:]]*(export[[:space:]]+)?$2=" "$1" 2>/dev/null | cut -d= -f2-)" || true
  v="${v#\'}"; v="${v%\'}"; v="${v#\"}"; v="${v%\"}"
  printf '%s' "$v"
}

# deploy_hosts — sets HUB_HOST from LLM_HUB_DOMAIN in the pulled env. Fails when
# it is empty or not a plain hostname: it ends up in the edge's config, shared
# by every project.
deploy_hosts() {
  local env
  env="$(deploy_env_dir)/apps/hub/.env"
  HUB_HOST="$(_deploy_env_value "$env" LLM_HUB_DOMAIN)"
  if [ -z "$HUB_HOST" ]; then
    echo "deploy: LLM_HUB_DOMAIN is empty in $env (set it on Infisical prod, then vps:env:pull)" >&2
    return 1
  fi
  if ! [[ "$HUB_HOST" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]]; then
    echo "deploy: invalid hostname for the edge: '$HUB_HOST'" >&2
    return 1
  fi
}

# deploy_compose_at <release dir> <args…> — compose on one specific release.
# The compose file is the one every llm-hub server uses (deploy/compose.yml):
# it reads its settings from the pulled env, then from .env.override beside it,
# which is where you hand-edit while debugging; the pull never touches that.
deploy_compose_at() {
  local dir="$1" home version env
  local -a env_files
  shift
  home="$(deploy_home)"
  version="$(head -1 "$dir/VERSION")"
  env="$(deploy_env_dir)/apps/hub/.env"
  [ -f "$env" ] || { echo "deploy: no $env — run mise run vps:env:pull first" >&2; return 1; }
  env_files=(--env-file "$env")
  [ ! -f "$env.override" ] || env_files+=(--env-file "$env.override")
  # Created here: docker would create a missing bind source as root.
  mkdir -p "$home/shared/codex" "$home/shared/backups/db"
  LLM_HUB_VERSION="$version" \
    LLM_HUB_CODEX_DIR="$home/shared/codex" LLM_HUB_BACKUP_DIR="$home/shared/backups/db" \
    _deploy_docker compose -p "$DEPLOY_PROJECT" "${env_files[@]}" -f "$dir/docker-compose.yml" "$@"
}

deploy_compose() {
  local home
  home="$(deploy_home)"
  deploy_current_version >/dev/null || return 1
  # The resolved release directory, never the `current` symlink: compose
  # records bind sources (./backup.sh) relative to the compose file's
  # directory, and through `current` that string is identical for every
  # release — so a changed file never restarts its service.
  deploy_compose_at "$(readlink -f "$home/current")" "$@"
}

# deploy_backup — dumps the database with the current release's backup service.
# The hub migrates the database when it starts, and an older hub refuses a
# newer schema, so this dump is the only way back across a migration. Skipped
# while there is no database yet (first deploy).
deploy_backup() {
  if ! _deploy_docker volume inspect "${DEPLOY_PROJECT}_pg-data" >/dev/null 2>&1; then
    echo "backup: no database yet, nothing to dump"
    return 0
  fi
  deploy_compose run --rm -T backup --once
}

# deploy_edge_install <release dir> — renders that release's edge-site.caddy
# into $EDGE_HOME/sites/llm-hub.caddy and reloads the edge. The edge validates
# before switching: if the reload fails, the old file is put back (or the new
# one removed) so the disk matches the config the edge still runs, and the
# call fails.
deploy_edge_install() {
  local dir="$1" edge site tmp backup=""
  edge="$(deploy_edge_home)"
  site="$edge/sites/llm-hub.caddy"
  if [ ! -x "$edge/reload.sh" ] || [ ! -d "$edge/sites" ]; then
    echo "deploy: no edge proxy at $edge — run host/vps/x86_64/bootstrap.sh from the infrastructure repo first" >&2
    return 1
  fi
  if [ ! -f "$dir/edge-site.caddy" ]; then
    echo "deploy: $dir has no edge-site.caddy" >&2
    return 1
  fi
  deploy_hosts || return 1

  # A temp name without the .caddy suffix: the edge's `import sites/*.caddy`
  # never reads it.
  tmp="$edge/sites/.llm-hub.caddy.tmp"
  sed -e "s/__HOST__/$HUB_HOST/g" "$dir/edge-site.caddy" > "$tmp"
  if [ -f "$site" ]; then
    backup="$edge/sites/.llm-hub.caddy.prev"
    cp -p "$site" "$backup"
  fi
  mv -f "$tmp" "$site"
  if "$edge/reload.sh" >&2; then
    [ -z "$backup" ] || rm -f "$backup"
    echo "deploy: edge → $HUB_HOST"
    return 0
  fi
  echo "deploy: the edge refused the new site file — keeping the old one" >&2
  if [ -n "$backup" ]; then
    mv -f "$backup" "$site"
  else
    rm -f "$site"
  fi
  "$edge/reload.sh" >&2 || true
  return 1
}

# images_prune <tag>... — removes every other tag of llm-hub's images, and
# their <none> images (a tag that moved to a newer image, such as `latest`
# after a pull). Docker refuses to remove an image a container still uses,
# which is what we want, so that failure is ignored. Apart from refusing an
# empty keep list, it never fails the caller: a disk cleanup must not turn a
# deploy that succeeded into a failed one.
images_prune() {
  if [ "$#" -eq 0 ]; then
    echo "images: no tag to keep given, not pruning" >&2
    return 1
  fi
  local repo tag id ref k keep removed=0
  while IFS= read -r repo; do
    while read -r tag id; do
      [ -n "${tag:-}" ] || continue
      keep=0
      for k in "$@"; do
        [ "$tag" = "$k" ] && keep=1
      done
      [ "$keep" = 1 ] && continue
      if [ "$tag" = "<none>" ]; then ref="$id"; else ref="$repo:$tag"; fi
      if _deploy_docker image rm "$ref" >/dev/null 2>&1; then
        removed=$((removed + 1))
      fi
    done < <(_deploy_docker image ls "$repo" --format '{{.Tag}} {{.ID}}' 2>/dev/null || true)
  done <<< "$IMAGES_REPOS"
  echo "images: removed $removed old image(s) (kept: $*)"
}
