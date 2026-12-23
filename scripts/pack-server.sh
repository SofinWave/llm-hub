#!/usr/bin/env bash
# Packs the server's compose files for a release:
#   pack-server.sh <version tag> <output dir>
# Unlike deploy/, the packed .env.example runs standalone and pins the version.

set -euo pipefail

version="$1"
out="$2"
name=llm-hub-server
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -r -- "$work"' EXIT

mkdir -p "$out" "$work/$name"
cp "$root/deploy/compose.yml" "$root/deploy/compose.standalone.yml" "$root/deploy/backup.sh" "$work/$name/"
sed -e "s/^LLM_HUB_VERSION=.*/LLM_HUB_VERSION=$version/" \
  -e 's/^# COMPOSE_FILE=/COMPOSE_FILE=/' \
  "$root/deploy/.env.example" > "$work/$name/.env.example"
tar -C "$work" -czf "$out/$name.tar.gz" "$name"
