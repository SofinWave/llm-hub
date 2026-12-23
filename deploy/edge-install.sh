#!/usr/bin/env bash
# Publishes LLM_HUB_DOMAIN (from .env) on the server's shared edge proxy.
# Run once after the first start, and again when the domain changes.
# If the edge rejects the site, the previous file is put back.

set -euo pipefail

cd "$(dirname "$0")"
EDGE_HOME="${EDGE_HOME:-/app/edge}"
SITE="$EDGE_HOME/sites/llm-hub.caddy"

die() {
  echo "error: $*" >&2
  exit 1
}

[ -f .env ] || die "no .env here; copy .env.example first"
[ -x "$EDGE_HOME/reload.sh" ] || die "no edge proxy at $EDGE_HOME"

host="$(sed -n 's/^LLM_HUB_DOMAIN=//p' .env | tail -n 1 | tr -d "\"'\r ")"
# Only a hostname may reach the shared proxy's config.
[[ "$host" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] \
  || die "LLM_HUB_DOMAIN in .env must be a hostname (got '$host')"

new="$SITE.new"
old="$SITE.old"
trap 'rm -f "$new" "$old"' EXIT
sed "s/__HOST__/$host/" edge-site.caddy > "$new"
[ ! -f "$SITE" ] || cp -p "$SITE" "$old"
mv "$new" "$SITE"

if ! "$EDGE_HOME/reload.sh"; then
  if [ -f "$old" ]; then mv "$old" "$SITE"; else rm -f "$SITE"; fi
  die "the edge proxy rejected the site; the previous one is back in place"
fi
echo "Published https://$host"
