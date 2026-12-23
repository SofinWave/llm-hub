#!/usr/bin/env bash
# Packs a built collector and its scheduler script for a release:
#   pack-collector.sh <rust target> <platform name> <output dir>
# The archive name has no version, so releases/latest/download/ links stay valid.

set -euo pipefail

target="$1"
name="llm-hub-collector-$2"
out="$3"
root="$(cd "$(dirname "$0")/.." && pwd)"

mkdir -p "$out/$name"
cp "$root/target/$target/release/llm-hub-collector" "$root/scripts/collector-schedule.sh" "$out/$name/"
tar -C "$out" -czf "$out/$name.tar.gz" "$name"
rm "$out/$name/llm-hub-collector" "$out/$name/collector-schedule.sh"
rmdir "$out/$name"
