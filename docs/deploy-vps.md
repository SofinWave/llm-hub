# Deploying llm-hub to a VPS

The VPS runs four containers from `deploy/compose.yml`:

| service    | what it does                                                        | reachable from |
|------------|---------------------------------------------------------------------|----------------|
| `caddy`    | web UI at `/admin`, proxies the rest to the hub (plain HTTP)            | the shared edge proxy |
| `proxy`    | the hub (`llm-hub`), non-root, read-only root FS                    | Caddy only     |
| `postgres` | config, users, keys, request log, pricing                           | hub and backup |
| `backup`   | a `pg_dump` per day into the `backups` volume, kept 14 days         | —              |

Images come prebuilt from GHCR (`ghcr.io/sofinwave/llm-hub`, `ghcr.io/sofinwave/llm-hub-web`,
amd64 and arm64), built by `.github/workflows/release.yml` on a `v*` tag, which also publishes
the collector binaries as a GitHub release. The VPS never compiles anything.

No service publishes a port. The server's **shared edge proxy** (`host/edge` in the
infrastructure repo, installed at `/app/edge`) owns 80/443, gets the certificates and forwards
each hostname to its project over the Docker network `edge`. llm-hub joins that network as
`llm-hub-gateway`.

## 1. Before you start

- A server set up with the infrastructure repo's `host/bootstrap.sh`: Docker with the Compose
  plugin, `/app` owned by the deploy user, the `edge` network and `/app/edge` running.
- DNS: an `A` record for your hostname pointing **straight at the server** (ours is in
  `infra/live/prod/dns`, see "Infrastructure" below). Do not put a CDN
  proxy in front (for Cloudflare: "DNS only", grey cloud). A proxy's origin timeout (~100 s on
  Cloudflare) cuts long streamed generations, and it hides the client address the login rate
  limit relies on.
- If the GHCR packages are private, log in once as the deploy user:
  `echo <token with read:packages> | docker login ghcr.io -u <github user> --password-stdin`.

## 2. Install

Work as the server's deploy user, not root.

```bash
# On your machine: copy the deploy directory to the server.
scp -r deploy/ deploy@vps:/app/llm-hub

# On the server:
cd /app/llm-hub
cp .env.example .env
chmod 600 .env
openssl rand -base64 32   # → LLM_HUB_MASTER_KEY (keep a copy outside the server)
openssl rand -hex 24      # → POSTGRES_PASSWORD
$EDITOR .env              # domain, the two secrets, first admin password
mkdir -p codex import
```

Compose refuses to start while a required value (`LLM_HUB_MASTER_KEY`, `POSTGRES_PASSWORD`) is
unset, and names the missing one.

If you are moving from the local cli-router stack, do **step 4 now**, before the first start:
the importer only writes into an empty database.

```bash
docker compose pull
docker compose up -d
docker compose ps          # all services running; proxy "healthy"
./edge-install.sh          # publishes LLM_HUB_DOMAIN on the edge proxy
curl -fsS https://<your domain>/healthz   # → ok
```

`edge-install.sh` writes `/app/edge/sites/llm-hub.caddy` and reloads the edge. If the edge
rejects it, the previous file is put back and the other projects keep running. The edge gets the
certificate right after; the first request can take a few seconds. Run the script again when the
domain changes. To take the hub offline, delete that file and run `/app/edge/reload.sh`.

## 3. First sign-in and a virtual key

1. Open `https://<your domain>/admin/` and sign in with `LLM_HUB_ADMIN_USERNAME` /
   `LLM_HUB_ADMIN_PASSWORD`. The admin is created only while the database has no users; you
   can delete both lines from `.env` afterwards.
2. Add credentials and models (or import them, step 4).
3. **Keys** → create a key with the models it may call (`llm.invoke:*` for all, or globs such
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
scp ~/.codex/auth.json deploy@vps:/app/llm-hub/codex/auth.json
ssh deploy@vps 'chmod 644 /app/llm-hub/codex/auth.json'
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
scp proxy.db pricing.db deploy@vps:/app/llm-hub/import/
```

On the VPS, with `.env` filled in and **before the first `up`**:

```bash
cd /app/llm-hub
docker compose up -d postgres
docker compose run --rm --no-deps -v ./import:/import proxy \
  llm-hub import-sqlite --proxy-db /import/proxy.db --pricing-db /import/pricing.db
docker compose up -d
```

The importer encrypts the credential secrets under `LLM_HUB_MASTER_KEY` and refuses to run
against a database that already has config, requests or pricing. `passthrough` and
`codex_auto` credentials become empty OpenAI OAuth logins; sign in again for them. Imported
requests have no owner, so they show for users with `usage.read_all` (the admin).

Then sign in (step 3), create virtual keys, switch every client to the new URL and key, and
stop the old local stack (`mise run prod:docker:down`). The SQLite copies hold your credential
secrets **unencrypted**, so delete them once you are happy: `/app/llm-hub/import/` on the VPS, and
on your machine `./proxy.db`, `./pricing.db` and the copy inside the old container:

```bash
docker compose -p cli-router exec -T proxy rm -f /tmp/proxy-backup.db
rm -f ./proxy.db ./pricing.db
```

## 5. Upgrades

```bash
cd /app/llm-hub
$EDITOR .env                  # LLM_HUB_VERSION=v0.5.0 (or keep latest)
docker compose pull
docker compose up -d          # migrations run at hub start
```

Take a manual backup first (next section) when a release notes a migration.

## 6. Backups and restore

`backup` writes `llm-hub-<UTC time>.dump` (custom format) into the `backups` volume every
`LLM_HUB_BACKUP_EVERY_SECONDS` (default a day) and removes dumps older than
`LLM_HUB_BACKUP_KEEP_DAYS` (default 14), only after a successful dump.

```bash
# A backup now
docker compose exec backup bash /usr/local/bin/backup.sh --once
# List them
docker compose exec backup ls -l /backups
# Copy one off the server (do this regularly: the volume lives on the same disk)
docker compose cp backup:/backups/llm-hub-20270101T000000Z.dump ./
```

The dumps live in the `backups` volume: `docker compose down -v` deletes them along with the
database. Use plain `docker compose down` unless you mean to wipe everything.

**Off-site copies are on you for now**: a dead disk takes the database and its backups
together. Copy dumps elsewhere (another machine, object storage) on a schedule. The dump holds
credential secrets encrypted under `LLM_HUB_MASTER_KEY`; restoring needs that same key.

Restore into the running stack (replaces the data):

```bash
docker compose stop proxy caddy
docker compose cp ./llm-hub-20270101T000000Z.dump backup:/tmp/restore.dump
docker compose exec backup sh -c 'pg_restore --clean --if-exists --no-owner -d "$PGDATABASE" /tmp/restore.dump'
docker compose start proxy caddy
```

## 7. Troubleshooting

- **No certificate / browser warning**: `docker compose -p edge logs caddy`. Usual causes: DNS
  not pointing at the server yet, or a CDN proxy in front.
- **502 from the domain**: the edge cannot reach this stack. Check that `docker compose ps` shows
  `caddy` running and that `docker network inspect edge` lists it.
- **Hub not healthy**: `docker compose logs proxy`. It exits at start with a clear message when
  the master key is wrong, the database is unreachable, or there are no users and no admin
  variables.
- **Streams stop after a while**: check for a CDN proxy in front of the server (see step 1).
- **Locked out of the web UI after failed logins**: wait 15 minutes (5 failures per username or
  address in 15 minutes).

## Infrastructure (`infra/`)

DNS and the download bucket are managed with Terragrunt and OpenTofu, one state file per stack
in the organisation's S3 state bucket under `llm-hub/`:

| Stack | Manages |
|---|---|
| `infra/live/prod/dns` | the `A` record of `llm-hub.kingnnt.org` (never proxied) |
| `infra/live/prod/downloads` | the R2 bucket `llm-hub-downloads`, public at `dl.kingnnt.org` |

It needs the AWS profile named in `infra/mise.toml` (for the state) and a Cloudflare API token
that can read the zone, edit its DNS and edit R2 storage. Put the token in the gitignored
`infra/mise.local.toml`:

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
