#!/bin/sh
# Installs or upgrades llm-hub-collector:
#   curl -fsSL https://llm-hub.kingnnt.org/install.sh | sh
# LLM_HUB_VERSION=v0.1.0 picks a version; LLM_HUB_INSTALL_DIR another directory.

set -eu
umask 022

BASE="${LLM_HUB_DOWNLOAD_URL:-https://llm-hub.kingnnt.org/download}"
VERSION="${LLM_HUB_VERSION:-latest}"
DEST="${LLM_HUB_INSTALL_DIR:-$HOME/.local/bin}"

die() {
  echo "error: $*" >&2
  exit 1
}

platform() {
  arch="$(uname -m)"
  case "$(uname -s)" in
    Darwin)
      os=macos
      # A shell running under Rosetta reports x86_64 on Apple silicon.
      if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then arch=arm64; fi
      ;;
    Linux) os=linux ;;
    *) die "no build for $(uname -s); macOS and Linux are supported" ;;
  esac
  case "$arch" in
    arm64 | aarch64) echo "$os-arm64" ;;
    x86_64 | amd64) echo "$os-x64" ;;
    *) die "no build for $arch; x64 and arm64 are supported" ;;
  esac
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1
}

# In a function, so a download cut short runs nothing.
main() {
  name="llm-hub-collector-$(platform)"
  work="$(mktemp -d)"
  trap 'rm -rf -- "$work"' EXIT

  echo "Downloading $name ($VERSION)"
  curl -fsSL -o "$work/$name.tar.gz" "$BASE/$VERSION/$name.tar.gz" \
    || die "could not download $BASE/$VERSION/$name.tar.gz"
  curl -fsSL -o "$work/SHA256SUMS" "$BASE/$VERSION/SHA256SUMS" \
    || die "could not download the checksums"

  want="$(awk -v f="$name.tar.gz" '{ sub(/^\*/, "", $2); sub(/^\.\//, "", $2) } $2 == f { print $1 }' "$work/SHA256SUMS")"
  [ -n "$want" ] || die "SHA256SUMS does not list $name.tar.gz"
  [ "$(sha256 "$work/$name.tar.gz")" = "$want" ] \
    || die "checksum mismatch; nothing was installed. If a release was just published, try again in a few minutes"

  tar -xzf "$work/$name.tar.gz" -C "$work"
  mkdir -p "$DEST"
  for file in llm-hub-collector collector-schedule.sh; do
    # Copy, then rename: a scheduled run never sees a half-written file.
    cp "$work/$name/$file" "$DEST/.$file.new"
    chmod 755 "$DEST/.$file.new"
    mv -f "$DEST/.$file.new" "$DEST/$file"
  done
  echo "Installed llm-hub-collector in $DEST"

  if [ -f "${XDG_CONFIG_HOME:-$HOME/.config}/llm-hub/collector.toml" ]; then
    return
  fi
  cat <<EOF

Next:
  $DEST/llm-hub-collector              # asks for your server's URL and a key
  $DEST/collector-schedule.sh install  # then runs it every 15 minutes
EOF
}

main
