# Deploying llm-hub to a VPS

The VPS runs four containers from `deploy/compose.yml`:

| service    | what it does                                                        | reachable from |
|------------|---------------------------------------------------------------------|----------------|
| `caddy`    | web UI at `/app`, proxies the rest to the hub (plain HTTP)            | the shared edge proxy |
| `proxy`    | the hub (`llm-hub`), non-root, read-only root FS                    | Caddy only     |
| `postgres` | config, users, keys, request log, pricing                           | hub and backup |
| `backup`   | a `pg_dump` per day into `shared/backups/db`, kept 14 days          | —              |

Images come prebuilt from GHCR (`ghcr.io/sofinwave/llm-hub`, `llm-hub-web`), built by
`.github/workflows/release.yml` on a `v*` tag. The VPS never compiles anything and holds no source.

It uses the same **deploy kit** as the other projects on the server. Each release also publishes
`ghcr.io/sofinwave/llm-hub-deploy:<tag>` (`deploy/vps/Dockerfile`): the compose file, the edge site
and the `vps:*` tasks of that release. `vps:deploy` extracts it and runs the stack from there:

```
/app/llm-hub/
  releases/<tag>/           one extracted kit per release (the 5 newest kept)
  current → releases/<tag>
  shared/env/apps/hub/.env  pulled from Infisical prod on every deploy
  shared/state/previous     the release vps:rollback returns to
  shared/backups/db/        database dumps
  shared/codex/             optional auth.json for OpenAI OAuth
```

To run llm-hub on another server, without the kit, the edge proxy or Infisical, pack
the compose files with `scripts/pack-server.sh <tag> <dir>`. Releases do not offer them, and the
images need a GitHub login that can read them.

No service publishes a port. The server's **shared edge proxy** (`host/edge` in the
infrastructure repo, installed at `/app/edge`) owns 80/443, gets the certificates and forwards
each hostname to its project over the Docker network `edge`. llm-hub joins that network as
`llm-hub-gateway`.

## 1. Before you start

- A server set up with the infrastructure repo's `host/vps/x86_64/bootstrap.sh`: Docker, mise,
  `/app` owned by the deploy user, the `edge` network and `/app/edge` running.
- DNS: an `A` record for your hostname pointing **straight at the server** (ours is in
  `infra/live/prod/dns`, see "Infrastructure" below). Do not put a CDN
  proxy in front (for Cloudflare: "DNS only", grey cloud). A proxy's origin timeout (~100 s on
  Cloudflare) cuts long streamed generations, and it hides the client address the login rate
  limit relies on.
- On Infisical (`infisical.kingnnt.org`): a project for llm-hub with an environment `prod`, and a
  machine identity (universal auth) that can only read `prod`. Put the project's ID in
  `deploy/vps/.infisical.json` (`workspaceId`) before tagging the release: the kit carries it.
- A GHCR token with `read:packages`, unless the deploy user is already logged in to ghcr.io.

### Fill in the secrets

On your machine, from the repository root (`deploy/vps` has its own `mise.toml`, for the server),
logged in with `infisical login`:

```bash
cp deploy/vps/apps/hub/.env.example deploy/vps/apps/hub/.env.prod   # gitignored
openssl rand -base64 32       # → LLM_HUB_MASTER_KEY
openssl rand -hex 24          # → POSTGRES_PASSWORD
$EDITOR deploy/vps/apps/hub/.env.prod   # the two secrets, the first admin's password
mise run prod:env:push -- --dry-run
mise run prod:env:push
rm deploy/vps/apps/hub/.env.prod
```

`LLM_HUB_MASTER_KEY` encrypts the stored credentials: never change it, and keep it as long as you
keep any backup.

## 2. Install

```bash
# On your machine
scp deploy/vps/bootstrap.sh deploy@vps:llm-hub-bootstrap.sh
ssh -t deploy@vps 'bash llm-hub-bootstrap.sh v0.1.0'
```

The script checks the server, creates `/app/llm-hub`, asks for the Infisical identity (kept in
`~/.config/llm-hub/infisical.env`) and, if needed, the GHCR token, and extracts the first kit. It
starts nothing. Then, on the server:

```bash
cd /app/llm-hub/current
mise run vps:env:pull         # proves the Infisical identity
mise run vps:deploy -- v0.1.0
mise run vps:status
```

If you are moving from the local cli-router stack, do **step 4** before `vps:deploy`: the importer
only writes into an empty database.

`vps:deploy` installs `/app/edge/sites/llm-hub.caddy` and reloads the edge. If the edge rejects it,
the previous file is put back and the other projects keep running. The edge gets the certificate
right after; the first request can take a few seconds.

| Task (from `/app/llm-hub/current`) | What it does |
|---|---|
| `vps:deploy -- <tag>` | deploy a release |
| `vps:rollback` | back to the previous release |
| `vps:status`, `vps:logs -- proxy` | health and logs |
| `vps:up`, `vps:down` | start (pulls the env first) and stop |
| `vps:env:pull`, `vps:env:check` | the env from Infisical |
| `vps:db:backup`, `vps:db:backup:status`, `vps:db:restore -- <dump>` | database dumps |
| `vps:compose -- <args>` | any `docker compose` command on the current release |

After changing a value on Infisical, run `mise run vps:up`.

## 3. First sign-in and a virtual key

1. Open `https://<your domain>/app/` and sign in with `LLM_HUB_ADMIN_USERNAME` /
   `LLM_HUB_ADMIN_PASSWORD`. The admin is created only while the database has no users; change the
   password in the web UI afterwards.
2. Add credentials and models (or import them, step 4).
3. **Settings → Keys** → create a key with the models it may call (`llm.invoke:*` for all, or globs such
   as `llm.invoke:glm-*`). The secret is shown once.
4. Point clients at the hub:

   ```bash
   ANTHROPIC_BASE_URL=https://<your domain> ANTHROPIC_API_KEY=sk-hub-... claude
   OPENAI_BASE_URL=https://<your domain>/v1 OPENAI_API_KEY=sk-hub-... <tool>
   ```

The TUI (`llm-hub-tui`) asks for the server URL and your username/password on first start.

### OpenAI (Codex) OAuth

The hub imports the initial OpenAI tokens from a `codex login` token file (`auth.json`)
once, then refreshes them itself against `https://auth.openai.com/oauth/token` and keeps
the rotated tokens in Postgres. Run `codex login` on your own machine, copy the file,
and make it readable by the hub's user (uid 10001):

```bash
scp ~/.codex/auth.json deploy@vps:/app/llm-hub/shared/codex/auth.json
ssh deploy@vps 'chmod 644 /app/llm-hub/shared/codex/auth.json'
```

Then complete the OpenAI login for the credential in the web UI.

Keep a separate login for the hub:

- Codex rotates the refresh token on use, so a copy shared with your laptop goes stale
  whenever either side refreshes (OpenAI then rejects the reused token). Prefer a
  separate `codex login` (e.g. `CODEX_HOME=/tmp/hub-codex codex login`) for the hub's
  file.
- If OpenAI revokes or invalidates the refresh token (the hub logs a terminal refresh
  failure and pauses refresh for that credential), copy a fresh `auth.json` and complete
  the OpenAI login again in the web UI.

## 4. Cutover from the local cli-router stack (once)

The old stack keeps running until the VPS works. Its `proxy.db` is live (WAL mode), so take a
consistent copy inside its container, never by copying the file on the host:

```bash
# On your machine
docker compose -p cli-router exec -T proxy \
  sqlite3 ~/.local/share/cli-router/proxy.db ".backup /tmp/proxy-backup.db"
docker compose -p cli-router cp proxy:/tmp/proxy-backup.db ./proxy.db
cp ~/.local/share/cli-router/pricing.db ./pricing.db
ssh deploy@vps mkdir -p /app/llm-hub/shared/import
scp proxy.db pricing.db deploy@vps:/app/llm-hub/shared/import/
```

On the VPS, after `vps:env:pull` and **before the first `vps:deploy`**:

```bash
cd /app/llm-hub/current
mise run vps:compose -- up -d --wait postgres
mise run vps:compose -- run --rm --no-deps -v /app/llm-hub/shared/import:/import proxy \
  llm-hub import-sqlite --proxy-db /import/proxy.db --pricing-db /import/pricing.db
mise run vps:deploy -- v0.1.0
```

The importer encrypts the credential secrets under `LLM_HUB_MASTER_KEY` and refuses to run
against a database that already has config, requests or pricing. `passthrough` and
`codex_auto` credentials become empty OpenAI OAuth logins; sign in again for them. Imported
requests have no owner, so they show for users with `usage.read_all` (the admin).

Then sign in (step 3), create virtual keys, switch every client to the new URL and key, and
stop the old local stack (`docker compose -p cli-router down`). The SQLite copies hold your credential
secrets **unencrypted**, so delete them once you are happy: `/app/llm-hub/shared/import/` on the VPS, and
on your machine `./proxy.db`, `./pricing.db` and the copy inside the old container:

```bash
docker compose -p cli-router exec -T proxy rm -f /tmp/proxy-backup.db
rm -f ./proxy.db ./pricing.db
```

## 5. Upgrades and rollback

```bash
cd /app/llm-hub/current
mise run vps:deploy -- v0.2.0
```

It pulls the new kit, the env and the images, dumps the database, and only then switches and
restarts. Until the switch, a failure leaves the running release untouched. `SKIP_BACKUP=1` skips
the dump, `SKIP_ENV_PULL=1` uses the env already on the server.

`mise run vps:rollback` returns to the previous release. The database is not rolled back: the hub
applies migrations when it starts, and an older hub refuses a database that a newer one migrated
(`was previously applied but is missing` in its log). In that case also restore the dump taken just
before the upgrade; requests logged since then are lost.

## 6. Backups and restore

Dumps are `llm-hub-<UTC time>.dump` (custom format) in `/app/llm-hub/shared/backups/db`: one a day,
and one before each deploy and each restore. After a good dump, those older than
`LLM_HUB_BACKUP_KEEP_DAYS` (default 14) are removed.

```bash
cd /app/llm-hub/current
mise run vps:db:backup             # one now
mise run vps:db:backup:status      # list them
mise run vps:db:restore -- llm-hub-20270101T000000Z.dump
```

`vps:db:restore` asks first, stops the hub, dumps the current data, replaces the database in one
transaction (a failure leaves it as it was) and starts the stack again.

**Off-site copies are on you for now**: a dead disk takes the database and its dumps together.
Copy them to another machine on a schedule, e.g. `scp -r deploy@vps:/app/llm-hub/shared/backups/db .`
A dump holds credential secrets encrypted under `LLM_HUB_MASTER_KEY`; restoring needs that same key.

The database itself is in the Docker volume `llm-hub_pg-data`; `vps:down` keeps it.

## 7. Troubleshooting

- **No certificate / browser warning**: `docker compose -p edge logs caddy`. Usual causes: DNS
  not pointing at the server yet, or a CDN proxy in front.
- **502 from the domain**: the edge cannot reach this stack. Check that `vps:status` shows
  `caddy` running and that `docker network inspect edge` lists it.
- **Hub not healthy**: `mise run vps:logs -- proxy`. It exits at start with a clear message when
  the master key is wrong, the database is unreachable, or there are no users and no admin
  variables.
- **Streams stop after a while**: check for a CDN proxy in front of the server (see step 1).
- **Locked out of the web UI after failed logins**: wait 15 minutes (5 failures per username or
  address in 15 minutes).

## Infrastructure (`infra/`)

DNS and the download bucket are managed with Terragrunt and OpenTofu, one state file per stack
in the organisation's private R2 bucket `tf-state` under `llm-hub/`:

| Stack | Manages |
|---|---|
| `infra/live/prod/dns` | the `A` record of `llm-hub.kingnnt.org` (never proxied) |
| `infra/live/prod/downloads` | the R2 bucket `llm-hub-downloads`, public at `download.kingnnt.org` |

It needs one Cloudflare API token that can read the zone, edit its DNS and edit R2 storage; the
state is read and written with it too. Put the token in the gitignored
`mise.local.toml` at the root of the repository, which mise also reads inside `infra/`:

```toml
[env]
CLOUDFLARE_API_TOKEN = "..."
```

```bash
cd infra && mise trust && mise install
cd live/prod/dns && terragrunt plan      # then: terragrunt apply
cd ../downloads && terragrunt plan       # then: terragrunt apply
```

The release workflow uploads every `v*` release to `<tag>/` in the bucket, and stable releases
to `latest/` too. Users only see `llm-hub.kingnnt.org`: the homepage and `install.sh` link to
`/download/...` there, which Caddy redirects to the bucket. It needs, once:

1. An R2 API token with **Object Read & Write** on this bucket only (Cloudflare → R2 → Manage API
   tokens).
2. In the GitHub repository, the secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`, and the
   variables `R2_BUCKET` and `R2_ENDPOINT` (the outputs of the `downloads` stack).

Until `R2_ENDPOINT` is set, the upload job is skipped.
