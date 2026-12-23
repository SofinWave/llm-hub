#!/usr/bin/env bash
# Runs llm-hub-collector every 15 minutes: launchd on macOS, a systemd user
# timer on Linux. Ships next to the binary in the release archives, so it must
# not depend on the rest of the repo.
#
#   collector-schedule.sh install     (again to update)
#   collector-schedule.sh uninstall
#   collector-schedule.sh status
#
# LLM_HUB_COLLECTOR_BIN overrides which binary is scheduled.

set -euo pipefail
# launchd refuses a job file that others can write to.
umask 022

MINUTES=15
OS="${UNAME_S:-$(uname -s)}"
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/llm-hub/collector.toml"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/llm-hub"

LABEL="dev.llm-hub.collector"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$STATE_DIR/collector.log"

UNIT="llm-hub-collector"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

die() {
  echo "error: $*" >&2
  exit 1
}

find_binary() {
  local candidate
  for candidate in "${LLM_HUB_COLLECTOR_BIN:-}" \
    "$(command -v llm-hub-collector || true)" \
    "$HOME/.local/bin/llm-hub-collector" \
    "$HOME/.cargo/bin/llm-hub-collector"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      # The scheduler has no working directory of ours: make it absolute.
      echo "$(cd "$(dirname "$candidate")" && pwd)/$(basename "$candidate")"
      return
    fi
  done
  die "llm-hub-collector is not installed; put it in ~/.local/bin first"
}

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

# Custom XDG directories hold the config and watermarks; the scheduler does not
# read the shell profile that sets them.
plist_environment() {
  local name
  [ -n "${XDG_CONFIG_HOME:-}${XDG_STATE_HOME:-}" ] || return 0
  echo "  <key>EnvironmentVariables</key>"
  echo "  <dict>"
  for name in XDG_CONFIG_HOME XDG_STATE_HOME; do
    [ -n "${!name:-}" ] || continue
    echo "    <key>$name</key><string>$(xml_escape "${!name}")</string>"
  done
  echo "  </dict>"
}

unload_macos() {
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  # bootout can return before the job is gone, and bootstrap then fails.
  for _ in $(seq 1 50); do
    launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || return 0
    sleep 0.1
  done
}

install_macos() {
  local bin="$1"
  mkdir -p "$(dirname "$PLIST")" "$STATE_DIR"
  rm -f "$PLIST"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$(xml_escape "$bin")</string></array>
$(plist_environment)
  <key>StartInterval</key><integer>$((MINUTES * 60))</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$(xml_escape "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$LOG")</string>
</dict>
</plist>
PLIST
  unload_macos
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "Scheduled $bin every $MINUTES minutes. Log: $LOG"
}

unit_environment() {
  local name
  for name in XDG_CONFIG_HOME XDG_STATE_HOME; do
    [ -n "${!name:-}" ] || continue
    printf 'Environment="%s=%s"\n' "$name" "${!name//%/%%}"
  done
}

install_linux() {
  local bin="$1"
  mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/$UNIT.service" <<UNIT
[Unit]
Description=Send local LLM usage to llm-hub

[Service]
Type=oneshot
ExecStart="${bin//%/%%}"
$(unit_environment)
UNIT
  cat > "$UNIT_DIR/$UNIT.timer" <<UNIT
[Unit]
Description=Run llm-hub-collector every $MINUTES minutes

[Timer]
OnActiveSec=0
OnUnitActiveSec=${MINUTES}min

[Install]
WantedBy=timers.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable "$UNIT.timer"
  systemctl --user restart "$UNIT.timer"
  echo "Scheduled $bin every $MINUTES minutes. Log: journalctl --user -u $UNIT"
  echo "To keep it running while you are logged out: loginctl enable-linger"
}

cmd_install() {
  local bin
  bin="$(find_binary)"
  # The first run asks for the hub URL and key, which a scheduler cannot answer.
  [ -f "$CONFIG" ] || die "no $CONFIG yet; run '$bin' once in a terminal first"
  case "$OS" in
    Darwin) install_macos "$bin" ;;
    Linux) install_linux "$bin" ;;
  esac
}

cmd_uninstall() {
  case "$OS" in
    Darwin)
      [ -f "$PLIST" ] || { echo "Not scheduled."; return; }
      unload_macos
      rm -f "$PLIST"
      ;;
    Linux)
      [ -f "$UNIT_DIR/$UNIT.timer" ] || { echo "Not scheduled."; return; }
      systemctl --user disable --now "$UNIT.timer" || true
      rm -f "$UNIT_DIR/$UNIT.timer" "$UNIT_DIR/$UNIT.service"
      systemctl --user daemon-reload || true
      ;;
  esac
  echo "Schedule removed. The binary, config and watermarks are kept."
}

cmd_status() {
  case "$OS" in
    Darwin)
      launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null \
        | grep -E '^[[:space:]](state|runs|last exit code) =' \
        || { echo "Not scheduled."; return; }
      [ ! -f "$LOG" ] || tail -n 6 "$LOG"
      ;;
    Linux)
      [ -f "$UNIT_DIR/$UNIT.timer" ] || { echo "Not scheduled."; return; }
      systemctl --user list-timers "$UNIT.timer" --no-pager
      journalctl --user -u "$UNIT" -n 6 --no-pager
      ;;
  esac
}

case "$OS" in
  Darwin | Linux) ;;
  *) die "unsupported OS '$OS' (macOS and Linux only)" ;;
esac

case "${1:-}" in
  install) cmd_install ;;
  uninstall) cmd_uninstall ;;
  status) cmd_status ;;
  *) die "usage: $(basename "$0") install|uninstall|status" ;;
esac
