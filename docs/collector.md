# llm-hub-collector

`llm-hub-collector` reads the usage that OpenCode, Claude Code and Codex record on a
machine and sends it to the hub. The web UI shows it under **Local usage**, priced with the
hub's pricing table: the total, each machine's share, and filters by machine, tool, model and
project. One run sends what is new since the last run and exits; schedule it to
keep the view current.

## What it reads and sends

| source | read from | row id |
|---|---|---|
| OpenCode | `~/.local/share/opencode/opencode.db` (read-only) | the message id |
| Claude Code | `~/.claude/projects/**/*.jsonl`, sub-agent transcripts included | `message.id` |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl` | `<session>:<n>` |

Each assistant message becomes one row: the source, ids, session, project directory, model,
provider, time, token counts, and the cost the tool recorded (OpenCode only). **No prompt or
response text is sent.**

The hub stores rows by `(machine_name, source, id)`, so sending a row again replaces it.
Each source has a watermark (the newest time the hub acknowledged), kept in
`~/.local/state/llm-hub/collector-state.json`. A run sends rows from six hours before the
watermark on, so a message that finished after a newer one was sent (OpenCode fills a
message's tokens when the step ends) still reaches the hub with its final counts, and it
advances the watermark only after the hub accepts a batch, never past the current time. If the hub is down or refuses the key, the
next run picks up where the last good batch ended. Deleting the state file makes the next run
send all history again, which is safe but slower.

## Setup

1. In the web UI, **Settings → Keys → Create key**, with only the `usage.ingest` permission. Copy the key
   (shown once). Use a separate key per machine if you want to revoke one machine alone.
2. Install the binary (macOS or Linux, x64 or arm64; no Rust needed):

   ```bash
   curl -fsSL https://llm-hub.kingnnt.org/install.sh | sh
   ```

   This checks the download against the release's `SHA256SUMS` and puts `llm-hub-collector` and
   `collector-schedule.sh` in `~/.local/bin`; add that directory to your `PATH` if it is missing.
   Run it again to upgrade. `LLM_HUB_VERSION=v0.1.0` (set for `sh`, after the pipe) picks a
   version. From a checkout of this repo, use `mise run apps:install-collector` instead.
3. Run `llm-hub-collector ui`. It opens a page in the browser to enter the hub URL, the key and
   a machine name, sync, and turn the schedule on. The page is served on `127.0.0.1` only, until
   you press Ctrl+C; its link holds a token for that run.

   Or, without a browser, run `llm-hub-collector` once in a terminal. With no config it asks for the hub URL, the
   key and a machine name, writes `~/.config/llm-hub/collector.toml` (mode 0600), and syncs:

   ```text
   opencode     287 rows sent
   claude_code  7632 rows sent
   codex        27 rows sent
   ```

The config file, for reference:

```toml
server_url = "https://hub.example.com"
api_key = "sk-hub-..."            # a key with usage.ingest
machine_name = "laptop"
# Optional, when the tools keep their data elsewhere:
# opencode_db = "/path/to/opencode.db"
# claude_projects = "/path/to/.claude/projects"
# codex_sessions = "/path/to/.codex/sessions"
```

`XDG_CONFIG_HOME` and `XDG_STATE_HOME` move the config and state files. The run exits 1 when a
source failed, so a scheduler can report it.

Moving to another hub in the page also clears the watermarks, so the new hub gets all history. If
you edit `server_url` by hand, delete `~/.local/state/llm-hub/collector-state.json` yourself.

## Schedule it

Turn on **Automatic sync** in `llm-hub-collector ui`, or use the script.

After the first run in a terminal (the scheduler has none to ask for the config):

```bash
collector-schedule.sh install      # every 15 minutes, and once right away
collector-schedule.sh status       # last result and log lines
collector-schedule.sh uninstall    # keeps the binary, config and watermarks
```

From a checkout: `mise run collector:schedule`, `collector:status` and
`collector:unschedule`.

| | job | log |
|---|---|---|
| macOS | `~/Library/LaunchAgents/dev.llm-hub.collector.plist` (launchd) | `~/.local/state/llm-hub/collector.log` |
| Linux | `llm-hub-collector.timer` (systemd user timer) | `journalctl --user -u llm-hub-collector` |

Run `install` again after moving the binary. On Linux, `loginctl enable-linger` keeps the timer
running while you are logged out. Claude Code deletes old transcripts (after 30 days by
default), so usage that was never collected by then is lost.

## Troubleshooting

- **"the hub refused the key"**: the key is revoked or expired, lacks `usage.ingest`, or its
  owner lost that permission.
- **A model shows a cost of $0**: the hub has no price for it and the tool recorded none
  (Claude Code and Codex never do). Costs follow the hub's pricing table; rows are priced when
  they arrive.
