# Deploy and ops (compose files + `scripts/`)

How the stack is assembled from layered compose files and env files, and how
the bash/PowerShell scripts build, start, release, back up and check it.

**Reading guide.** Every section has a **Run (dev)** part and a **Release &
operate (prod)** part. Learning path step 1 ([README](README.md#recommended-learning-path))
needs only the dev parts: 1, 2.1, 3.1–3.4, 4.1, recipes 5.1–5.4 and the dev
rows of section 7. Come back for the rest at step 10.

The step-by-step manuals stay where they are: [Local setup](../dev/local-setup.md),
[First deploy](../prod/first-deploy.md), [Update and rollback](../prod/update-and-rollback.md),
[Backup and restore](../prod/backup-restore.md), [Logs and monitoring](../prod/logging-monitoring.md).
This guide explains how the pieces work inside and how to change them safely.

## 1. What it does and where it sits

- **Run (dev):** one command (`scripts/dev-up.sh` / `dev-up.ps1`) builds the
  five own images locally as `fbi/<svc>:dev`, starts all ten services, waits
  for every healthcheck and prints the URLs.
- **Release (PC):** `release-build.sh` builds `fbi/<svc>:<short-sha>` from a
  clean git tree for the VPS platform; `release-push.sh` sends only the images
  the VPS lacks over SSH and runs `prod-deploy.sh` there.
- **Operate (VPS):** `prod-deploy.sh` starts the stack from images only (no
  build tools on the server), `rollback.sh` switches the image tag back,
  `backup.sh`/`restore.sh` save and restore all state, `install-cron.sh`
  schedules backups, health checks and log rotation, `healthcheck.sh` reports
  what is broken.

| Talks to | Direction | How |
|---|---|---|
| Docker Engine (PC / VPS) | out | `docker compose` through the `compose()` wrapper, `docker build`, `docker save/load` |
| VPS | out (PC) | `ssh` in `BatchMode` (key only): `ssh_run`, `ssh_script`, `ssh_in_dir` |
| git remote | out | the VPS `git fetch && git checkout <sha>` (compose files, templates, scripts come from there) |
| Docker Hub / quay.io | out (VPS) | third-party images only (`compose pull` of `THIRD_PARTY_SERVICES`) |
| Let's Encrypt | out (VPS) | `init-ssl.sh`, `certbot` service ([nginx-and-tls.md](nginx-and-tls.md)) |
| rclone remote | out (VPS) | optional off-site backups (`BACKUP_REMOTE`) |
| cron | in (VPS) | daily `backup.sh`, hourly `healthcheck.sh`, logrotate |

```mermaid
flowchart LR
    subgraph pc["PC (Git Bash / PowerShell)"]
        dev["dev stack<br/>base + build + dev, .env"]
        rb["release-build.sh<br/>base + build + prod, .env.prod"]
        rp["release-push.sh"]
    end
    subgraph vps["VPS (~/fbi checkout)"]
        pd["prod-deploy.sh<br/>base + prod, .env.prod + .env.release"]
        ops["backup / restore / rollback<br/>healthcheck / cron"]
    end
    git[(git remote)]
    rb -- "fbi/*:sha" --> rp
    rp -- "docker save | ssh | docker load" --> pd
    rp -- "ssh: git checkout sha" --> vps
    git --> vps
    dev -. "face index volume<br/>push-face-index.sh" .-> pd
```

## 2. File map

### 2.1 Run (dev)

| Path | What it is |
|---|---|
| `docker-compose.yaml` | Shared base: all ten services, image names `${IMAGE_PREFIX:-fbi}/<svc>:${IMAGE_TAG:-dev}`, explicit `environment:` per container, healthchecks, `depends_on: condition: service_healthy`, network `app_network`, volumes. No `build:`, no ports. |
| `docker-compose.build.yml` | Only the `build:` sections of the five own services, OCI labels (`revision: ${GIT_SHA:-dev}`), frontend `NEXT_PUBLIC_*` build args from `PUBLIC_URL` / `API_KEY_SHARED`. |
| `docker-compose.dev.yml` | Debug ports on `127.0.0.1:${DEV_*_PORT}`, Keycloak `start-dev`, Swagger (`ASPNETCORE_ENVIRONMENT=Development`), `IMAGE_URL_REWRITE`, `Minio__PublicUrl`, dev nginx template. |
| `.env.example` → `.env` | Dev values (gitignored). `COMPOSE_PROJECT_NAME=fbi-dev`. |
| `scripts/dev-up.sh` / `.ps1` | `up -d --remove-orphans [--build]`, `wait_healthy` (900 s), `reload_nginx` after a partial start, `check_face_index`, URL summary. Options `--no-build`, `--no-wait`, `--timeout`. |
| `scripts/dev-logs.sh` / `.ps1` | `logs --tail=200 -f` (`--tail N`, `--no-follow`). |
| `scripts/dev-down.sh` / `.ps1` | `down --remove-orphans`, volumes kept. |
| `scripts/dev-reset.sh` / `.ps1` | `down -v` for this compose project only, after typing `reset`; `--images` also removes `fbi/*:dev`. |
| `scripts/healthcheck.sh --dev` | Containers, RabbitMQ consumers, face index, HTTP, python-ai → `/files/` reachability, disk. Exit 1 on failure. |
| `scripts/sync-faces.sh --dev` | Rebuild the face index ([face-recognition.md](face-recognition.md)). |
| `scripts/build-docs.sh` / `.ps1` | `docs/**/*.md` → `docs/html/` (gitignored) via `docs/tools/build-docs.mjs`, local Node or `node:20-alpine`. |
| `scripts/lib/common.sh` | Shared bash helpers (table below). |
| `scripts/lib/common.ps1` | PowerShell twin for dev only: `Invoke-Compose`, `Get-EnvValue`, `Get-ServiceState`, `Wait-Healthy`, `Show-ServiceLogs`, `Test-FaceIndex`. |
| `.gitattributes` | LF for `*.sh`, `*.template`, `nginx/**/*.conf`, `postgres-init/*`, env examples; CRLF for `*.ps1`. |

### 2.2 Release & operate (prod)

| Path | Runs on | What it is |
|---|---|---|
| `docker-compose.prod.yml` | VPS (+ PC for builds) | Own images with `${IMAGE_TAG:-no-release}` + `pull_policy: never`, `restart: unless-stopped`, `json-file` logs 10m × 5, `mem_limit` for Keycloak/python-ai, loopback console ports, nginx 80/443 + alias `${DOMAIN}`, `certbot` service. |
| `.env.prod.example` → `.env.prod` | PC **and** VPS, same values | Prod values (gitignored, `chmod 600`). `COMPOSE_PROJECT_NAME=fbi`, `IMAGE_PREFIX`, `TARGET_PLATFORM`, `DOMAIN`, backup settings. |
| `.env.release` | VPS | Generated by `write_release`: `IMAGE_TAG`, `IMAGE_TAG_PREVIOUS`. Second `--env-file`. Gitignored. |
| `scripts/setup-vps.sh` | VPS, root, once | Docker + compose plugin, git/ufw/openssl, `deploy` user in group `docker`, ufw 22/80/443, swap if RAM < 8 GB. Standalone (doesn't source `common.sh`). |
| `scripts/init-ssl.sh` | VPS | First certificate, `--status`, `--renew` ([nginx-and-tls.md](nginx-and-tls.md)). |
| `scripts/release-build.sh` | PC | Clean tree → `fbi/<svc>:<sha>` for `TARGET_PLATFORM`, one `docker build` per service (`--allow-dirty`, `--measure`, `--no-cache`, `--env-file`). |
| `scripts/release-push.sh` | PC | Arch + commit check, fingerprint comparison, `docker save | gzip | ssh docker load`, optional `--backup`, `prod-deploy --tag --prune`, optional `--with-index`. |
| `scripts/push-face-index.sh` | PC | Dev `face_index` volume → prod volume, restarts python-ai, `check_face_index`. |
| `scripts/prod-deploy.sh` | VPS | Validate env, check images, write `.env.release`, check cert, pull third-party, `up -d --pull never`, `wait_healthy`, `--prune`. |
| `scripts/rollback.sh` | VPS | `prod-deploy.sh --tag <IMAGE_TAG_PREVIOUS or arg>` after confirmation. Images only. |
| `scripts/backup.sh` / `restore.sh` | VPS (or `--dev`) | Both DBs, bucket (`mcli`), realm export, face index, manifest; rotation; rclone off-site. |
| `scripts/install-cron.sh` | VPS, as `deploy` | Managed crontab block + `logs/logrotate.conf`. |
| `scripts/healthcheck.sh` | VPS | As in dev, plus HTTPS and certificate expiry. |

Where each concept lives:

| Concept | File | Symbol |
|---|---|---|
| Which compose files per environment | `scripts/lib/common.sh` | `use_env` (`OVERLAY_FILES`, `ENV_FILE`, `RELEASE_FILE`) |
| The compose command | `scripts/lib/common.sh` | `compose()` |
| Read `.env` without executing it | `scripts/lib/common.sh` | `env_get` |
| Prod env validation | `scripts/lib/common.sh` | `validate_prod_env` |
| Own vs third-party services | `scripts/lib/common.sh` | `OWN_SERVICES`, `THIRD_PARTY_SERVICES` |
| Image name / tag | `scripts/lib/common.sh` | `own_image`, `image_prefix`, `release_tag_from_git` |
| `.env.release` read/write | `scripts/lib/common.sh` | `release_tag`, `release_previous_tag`, `write_release` |
| Image comparison | `scripts/lib/common.sh` | `FINGERPRINT_FORMAT`, `FINGERPRINT_SCRIPT`, `image_fingerprints` |
| VPS arch check | `scripts/lib/common.sh` | `platform_for_arch` |
| SSH helpers | `scripts/lib/common.sh` | `SSH_OPTS`, `ssh_run`, `ssh_script`, `ssh_in_dir` |
| Wait for health | `scripts/lib/common.sh` | `service_state`, `wait_healthy`, `WAIT_FAILED`, `show_logs` |
| Face index warning | `scripts/lib/common.sh` / `common.ps1` | `check_face_index` / `Test-FaceIndex` (both call python-ai `/index-status`) |
| Typed confirmation | `scripts/lib/common.sh` | `confirm` (`ASSUME_YES`) |
| Windows paths for Docker | `scripts/lib/common.sh` | `MSYS_NO_PATHCONV=1`, `host_path` |
| Build specs from compose | `scripts/release-build.sh` | `compose config --format json` piped to Python |
| Container log rotation | `docker-compose.prod.yml` | `x-logging: &default-logging` |
| Memory limits | `docker-compose.prod.yml` | `mem_limit: ${KEYCLOAK_MEMORY_LIMIT:-1g}`, `${AI_MEMORY_LIMIT:-2g}` |
| Cron block | `scripts/install-cron.sh` | `BEGIN_MARK` / `END_MARK`, `block` |

## 3. Concepts to know

### 3.1 Run (dev): compose overlays are a deep merge

`docker compose -f a.yml -f b.yml` merges the files left to right, like
`tsconfig.json` `extends` or a `deepMerge(base, overlay)`:

| Key | Merge behaviour |
|---|---|
| Mappings (`services.x`, `environment` as a map, `labels`) | merged key by key; later file wins per key |
| `image`, `command`, `entrypoint`, `mem_limit`, `restart` | replaced |
| `ports` | concatenated (the base has none, so overlays define them all) |
| `volumes` | merged by container path |

Which files each context uses (set in `use_env`, or overridden by the script):

| Context | Files | Env files |
|---|---|---|
| Dev (`dev-*`, `--dev` scripts, `.ps1`) | base + `build` + `dev` | `.env` |
| Release build (PC) | base + `build` + `prod` | `.env.prod` + shell exports (`IMAGE_TAG`, `GIT_SHA`, `PUBLIC_URL`) |
| VPS | base + `prod` (no `build:` anywhere) | `.env.prod` + `.env.release` |

`docker compose ... config` prints the merged result. It is your
"`tsc --showConfig`": use it whenever an overlay doesn't do what you expect.
Reference: Docker docs, "Merge Compose files" and "Interpolation".

### 3.2 Run (dev): env files and interpolation

- The env files feed **compose interpolation only**. Containers get exactly
  the keys listed in their `environment:` block (no shared `env_file`, removed
  in `e244451`), so adding a line to `.env` does nothing until a service maps it.
- `${VAR:?}` = required (compose refuses to start), `${VAR:-x}` = default when
  unset **or empty**, `${VAR-x}` = default only when unset. `SYNC_MAX_PERSONS`
  and `SYNC_RETRY_DELAYS` use the last form on purpose: empty means "no limit"
  / "no retries".
- Precedence: shell environment > later `--env-file` > earlier `--env-file`.
  `release-build.sh` exports `PUBLIC_URL=https://$DOMAIN`, and `sync-faces.sh`
  runs `RUN_SYNC_AT_STARTUP=true compose up ...` to override one value for one
  call.
- `COMPOSE_PROJECT_NAME` (`fbi-dev` vs `fbi`) prefixes containers and volumes
  (`fbi-dev_face_index`), so dev and a local prod test can live side by side.
- Scripts read values with `env_get`, which greps the file instead of
  `source`-ing it (values may contain shell-special characters). Avoid `$` and
  `"` in values anyway: compose interpolates them.

### 3.3 Run (dev): anatomy of a script

Every bash script follows the same shape (compare `dev-down.sh`, the
shortest):

```bash
#!/usr/bin/env bash
set -euo pipefail                         # like a strict TS config: fail fast
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
usage() { cat <<'USAGE' ... USAGE; }      # --help text (Romanian)
while [[ $# -gt 0 ]]; do case "$1" in ... esac; shift; done   # argv parsing
require_docker
use_env dev                               # or prod; dies if the env file is missing
compose up -d ...                         # the wrapper adds -f/--env-file
```

| Bash | TypeScript analogy |
|---|---|
| `set -e` | Unhandled rejection kills the process. **Not** applied inside `$(...)`, hence the explicit checks in `release_tag_from_git`. |
| `set -u` | `noImplicitAny` for variables: an unset variable is an error. |
| `set -o pipefail` | A failing stage fails the whole pipe (`a \| b`). |
| `source lib/common.sh` | `import * from './lib/common'` (shares globals). |
| arrays `args=(up -d)`, `"${args[@]}"` | `const args = ['up','-d']; spawn('docker', args)`: safe quoting. |
| `die "msg"` | `throw new Error(msg)` + `process.exit(1)` |

Windows specifics in `common.sh`: `MSYS_NO_PATHCONV=1` stops Git Bash from
rewriting `/backup`-style container paths, and `host_path` converts host paths
with `cygpath -m` for `-v` mounts. The PowerShell scripts cover only the four
dev commands and `build-docs`; everything else runs from Git Bash.

### 3.4 Run (dev): healthchecks and `wait_healthy`

Each service has a Docker healthcheck (`/health` endpoints, `pg_isready`,
`rabbitmq-diagnostics ping`, `silo healthcheck ready`, Keycloak
`/health/ready` on port 9000 via bash `/dev/tcp` because the image has no
curl). `depends_on: condition: service_healthy` orders startup.
`wait_healthy TIMEOUT [services]` polls `service_state` every 3 s and fails on
timeout, on `exited`/`dead`, or after 3 restarts (crash loop); `WAIT_FAILED`
then feeds `show_logs`. `healthcheck.sh` reuses the same state function.

### 3.5 Release & operate (prod): the image-only release model

| Piece | Detail |
|---|---|
| Tag | `release_tag_from_git`: `git rev-parse --short=7 HEAD`; refuses a dirty tree (including untracked files); `--allow-dirty` → `<sha>-dirty` |
| Label | `org.opencontainers.image.revision=<full sha>` (`GIT_SHA`), part of the fingerprint |
| Build | `release-build.sh` reads context/Dockerfile/args/labels from `compose config --format json` (Python 3 parses it), then runs plain `docker build --progress=plain ... </dev/null` per service, or `docker buildx build --load` for another platform |
| Name safety | prod overlay: `pull_policy: never` (never pull `fbi/backend` from Docker Hub, where it could be someone else's) and default tag `no-release` (a missing `.env.release` fails loudly instead of using `:dev`) |
| Current/previous | `.env.release`; `prod-deploy --tag` writes it before starting; `--prune` keeps only those two tags |
| Comparison | `image_fingerprints`: sha256 of `.RootFS.Layers` (uncompressed diffIDs) + `Env`, `Cmd`, `Entrypoint`, `Labels`. `.Id` can't be compared: Docker Desktop's containerd store and the VPS's classic store give the same image different IDs |
| Transfer | `docker save --platform | gzip | ssh 'gunzip | docker load -q'`, then fingerprints re-checked on the VPS |
| Checkout | the VPS checkout is moved to the image commit (detached HEAD), because compose files, nginx templates and scripts must match the images |

Because a new commit means a new tag for **all** five images, every release
recreates every own container (and re-renders nginx templates).

### 3.6 Release & operate (prod): runtime settings

| Setting | Where | Notes |
|---|---|---|
| Restart policy | prod overlay, every service | `unless-stopped` |
| Container logs | `x-logging` anchor | `json-file`, `max-size: 10m`, `max-file: 5` (≈ 50 MB per container). Dev has no rotation configured. |
| Memory limits | prod overlay | Only Keycloak (`KEYCLOAK_MEMORY_LIMIT`, 1g) and python-ai (`AI_MEMORY_LIMIT`, 2g). Others are unlimited. |
| Public ports | prod overlay | nginx `${HTTP_PORT:-80}`, `${HTTPS_PORT:-443}` only |
| Tunnel ports | prod overlay | `127.0.0.1:` Keycloak 18080, MinIO console 19001, RabbitMQ UI 15673 ([Admin consoles](../prod/admin-consoles.md)) |
| Firewall | `setup-vps.sh` | ufw 22/80/443. **Docker-published ports bypass ufw**, so loopback binding is the real protection. |

### 3.7 Release & operate (prod): backups, cron, monitoring

- `backup.sh` writes `backups/<YYYY-MM-DD_HHMMSS>/` (mode 700): `pg_dump -Fc`
  of both DBs via `compose exec db`, `mcli mirror` of the bucket from a
  temporary `minio` container, a Keycloak realm export from a temporary
  `keycloak` container (`--cache=local`), the face index via `compose cp`, and
  `manifest.txt`. Rotation keeps `BACKUP_KEEP`; rclone runs from the
  `rclone/rclone:1.75.2` image.
- `restore.sh` stops writers, `dropdb --force` + `createdb` + `pg_restore`,
  re-mirrors the bucket and re-applies a read-only anonymous policy, copies the
  face index, starts everything and waits.
- `install-cron.sh` rewrites a block between `# BEGIN fbi-cron (...)` and
  `# END fbi-cron (...)`: backup daily (default 03:30), optional healthcheck at
  minute 5 of every hour, and logrotate daily at 04:45 with its own state file
  (`logs/.logrotate.state`; config: weekly, 8 rotations, compressed,
  `copytruncate`). Re-running replaces the block.
- Monitoring = `healthcheck.sh` (exit code 0/1) + its hourly log + an external
  uptime monitor you set up yourself. There is no alerting and no metrics stack.

## 4. Run and debug it yourself

### 4.1 Run (dev)

```bash
cp .env.example .env
scripts/dev-up.sh                 # all; scripts/dev-up.sh backend = rebuild one
scripts/dev-logs.sh backend python-ai
scripts/healthcheck.sh --dev; echo "exit=$?"
scripts/dev-down.sh               # keep data   |  scripts/dev-reset.sh = wipe
```

The raw compose command (same as the `compose()` wrapper):

```bash
alias dcd='docker compose -f docker-compose.yaml -f docker-compose.build.yml -f docker-compose.dev.yml --env-file .env'
dcd config | less                  # merged config: check an overlay or a variable
dcd config --services
dcd ps                             # (healthy) / (unhealthy) / restarting
dcd logs --since 10m backend
dcd exec db psql -U fbi -d fbi
dcd exec backend sh                # look around inside a container
docker inspect --format '{{json .State.Health}}' $(dcd ps -q backend)
```

Debugging a script: every script has `--help`; run it with `bash -x
scripts/<name>.sh ...` to trace each command; add `shellcheck` to your editor
(the scripts already carry `# shellcheck disable=...` annotations). Windows:
run bash scripts from Git Bash, not WSL against the Windows checkout
(unverified whether WSL works with the `host_path` logic).

### 4.2 Release & operate (prod)

On the VPS, with the `dc` alias from [Production guide](../prod/README.md#the-compose-command):

```bash
scripts/healthcheck.sh                   # full report; exit 1 on failure
dc ps; docker stats --no-stream          # health, memory vs limits
dc logs -f --tail=100 backend
cat .env.release                         # current and previous tag
docker image ls 'fbi/*'                  # what can be rolled back to
tail -n 50 logs/backup.log logs/healthcheck.log
crontab -l
```

**Test the prod flow on the PC** (TODO.md step 1): a separate `.env.prod`
copy with `COMPOSE_PROJECT_NAME=fbi-prodtest`, a fake `DOMAIN`, free
`HTTP_PORT`/`HTTPS_PORT`, a self-signed cert in the `letsencrypt` volume, then
`PROD_ENV_FILE=<file> RELEASE_FILE=<tmp> scripts/prod-deploy.sh --tag <sha>`.
`use_env` honours both overrides. Run builds from an interactive Git Bash
window, not from a background/agent shell (see section 6).

## 5. Recipes

### Run (dev)

#### 5.1 Change a dev port

1. `.env`: change the `DEV_*_PORT` (all are listed in
   [Environment variables → Dev-only ports](../dev/environment.md#dev-only-ports)).
2. `scripts/dev-up.sh <service>`: the port binding changed, so compose
   recreates that container.
3. If it's `DEV_HTTP_PORT`: also change the port in `PUBLIC_URL` and
   `FILES_PUBLIC_URL`, then `scripts/dev-up.sh frontend nginx python-ai file-api`
   (frontend rebuild for `NEXT_PUBLIC_*`; `IMAGE_URL_REWRITE` and
   `Minio__PublicUrl` are derived from those values). Photos uploaded before
   keep the old port in their stored URL.
4. `scripts/healthcheck.sh --dev` → `python-ai -> fisiere` must be OK.

#### 5.2 Add a new environment variable end to end

Example: `SCRAPER_PAGE_DELAY_MS` for the backend (the C# side is in
[backend.md](backend.md)).

1. `.env.example` and `.env.prod.example`: the variable with a comment (both
   must stay LF, `.gitattributes`).
2. `docker-compose.yaml`, backend `environment:`:
   `Scraper__PageDelayMs: ${SCRAPER_PAGE_DELAY_MS:-500}` (use `:?` if it is
   required, and decide `:-` vs `-` for empty values).
3. Only if dev and prod need different values: put it in the overlay instead.
4. Browser-visible value? Then it is a **build arg**: add it to
   `docker-compose.build.yml` (`frontend.build.args`), `ARG` + `ENV` in
   `fbi-frontend/Dockerfile`, and remember it needs a rebuild (dev:
   `dev-up.sh frontend`; prod: both `.env.prod` files + `release-build`).
   `release-build.sh` picks up new args automatically from `compose config`.
5. Must be validated in prod? Extend `validate_prod_env` in `common.sh`
   (placeholders `CHANGE_ME` are already rejected).
6. Document it in [Environment variables](../dev/environment.md).
7. Dev: copy it into your `.env`, `scripts/dev-up.sh backend`. Prod: add it to
   the VPS `.env.prod`, then commit + release (or `prod-deploy.sh` if the code
   is already deployed). Check: `dcd exec backend printenv | grep Scraper`.

#### 5.3 Add a new service to compose

1. **Base** (`docker-compose.yaml`): `image:` (own:
   `${IMAGE_PREFIX:-fbi}/<svc>:${IMAGE_TAG:-dev}`; third-party: an exact
   version, never `latest`), an explicit `environment:` list, `networks:
   [app_network]`, a `healthcheck`, `depends_on` with `service_healthy`, a
   named volume if it keeps data. No ports.
2. **Own image only:** `build:` + `labels: *labels` in
   `docker-compose.build.yml`; add the name to `OWN_SERVICES` in
   `scripts/lib/common.sh` (this is what `release-build`, `release-push`,
   `prod-deploy`, `rollback` and `--prune` iterate over); in
   `docker-compose.prod.yml` add `image: ${IMAGE_PREFIX:-fbi}/<svc>:${IMAGE_TAG:-no-release}`
   and `pull_policy: never`.
3. **Third-party only:** add it to `THIRD_PARTY_SERVICES` so `prod-deploy`
   pulls it.
4. **Dev overlay:** a debug port `127.0.0.1:${DEV_<SVC>_PORT:-<free>}:<port>`
   and the variable in `.env.example`.
5. **Prod overlay:** `restart: unless-stopped`, `logging: *default-logging`,
   a `mem_limit` if it can grow. No public ports (Docker bypasses ufw).
6. **Public route?** [nginx-and-tls.md → 5.1](nginx-and-tls.md#51-route-a-new-path-to-a-new-service).
7. **State?** Extend `backup.sh` and `restore.sh`, and the "What a backup
   contains" list in [Backup and restore](../prod/backup-restore.md).
8. Update the service list in `dev-logs.sh` usage, the `Get-Help` text of the
   `.ps1` twins if relevant, and [Architecture](../architecture.md).
   `healthcheck.sh` and `wait_healthy` pick the service up automatically
   (`compose config --services`).
9. Check: `dcd config -q`, then for prod
   `docker compose -f docker-compose.yaml -f docker-compose.prod.yml --env-file .env.prod config | grep -c 'build:'`
   must print `0`.

#### 5.4 Add an option to a script

Example: `--since 10m` for `dev-logs.sh`.

1. Default near the other ones: `SINCE=""`.
2. A `case` branch: `--since) SINCE="${2:?--since cere o valoare}"; shift ;;`
   (the `${2:?}` guard is the house style).
3. Use it: `[[ -n "$SINCE" ]] && args+=(--since "$SINCE")`.
4. Document it in `usage()`.
5. PowerShell twin (`dev-logs.ps1`): a `param()` entry and a `.PARAMETER`
   help block; build the argument array the same way and pass it to
   `Invoke-Compose`.
6. Shared logic used by two scripts goes into `common.sh` (and `common.ps1`
   if a dev script needs it).
7. Keep LF endings (Git Bash: `file scripts/dev-logs.sh` should not say CRLF).

### Release & operate (prod)

#### 5.5 Deploy a new version

The manual is [Update and rollback → Deploying a new version](../prod/update-and-rollback.md#deploying-a-new-version).
What happens inside:

1. Commit, `git push` (the VPS must be able to fetch the commit).
2. `scripts/release-build.sh`: `validate_prod_env` on the **PC's**
   `.env.prod`, `release_tag_from_git`, build specs from `compose config`,
   one `docker build` per service, platform check of each result.
3. `scripts/release-push.sh deploy@<ip> --backup`: local images exist →
   `uname -m` matches `TARGET_PLATFORM` → VPS checkout clean and moved to the
   commit → fingerprints compared, missing/different images streamed →
   `backup.sh` on the VPS → `prod-deploy.sh --tag <sha> --prune`.
4. On failure the message tells you the rollback command; the backend log is
   scanned for `eroare la migrare`.
5. Afterwards: `scripts/healthcheck.sh` on the VPS.

#### 5.6 Roll back

1. On the VPS: `scripts/rollback.sh` (to `IMAGE_TAG_PREVIOUS`) or
   `scripts/rollback.sh <tag>`. It checks all five images exist, asks you to
   type `rollback`, then `exec`s `prod-deploy.sh --tag <tag>`.
2. If the bad release changed compose files or templates:
   `git checkout <good-tag>` and `scripts/prod-deploy.sh` (rollback doesn't
   touch the checkout).
3. If it applied a destructive migration: `scripts/restore.sh backups/<pre-release>`
   (the `--backup` you took in 5.5). Details:
   [Update and rollback → Rollback](../prod/update-and-rollback.md#rollback).
4. A tag older than "previous" was pruned: rebuild it on the PC
   (`git checkout <tag>`, `release-build`, `release-push`).

#### 5.7 Restore after a disaster (new VPS)

1. New server, DNS A record to its IP, `sudo scripts/setup-vps.sh` (after a
   first manual clone, or copy the script), then as `deploy`: clone into
   `~/fbi` ([DNS and VPS setup](../prod/dns-and-vps.md)).
2. Put the **same** `.env.prod` there (your PC has a copy: it is required for
   `release-build`). `chmod 600 .env.prod`.
3. `scripts/init-ssl.sh` (needs DNS + port 80).
4. From the PC: `scripts/release-build.sh` (if the images aren't local any
   more) and `scripts/release-push.sh deploy@<new-ip>`. This creates empty
   volumes, imports the realm, runs migrations and starts the FBI import.
   (Running `prod-deploy.sh` directly on the fresh VPS fails: there are no
   images and no `.env.release` yet.)
5. Get the backup onto the VPS: `rsync`/`scp` from your PC, or from the rclone
   remote:
   `docker run --rm -v ~/.config/rclone:/config/rclone -v ~/fbi/backups:/data rclone/rclone:1.75.2 copy <remote>/<ts> /data/<ts>`
   (needs the rclone config copied over too).
6. `scripts/restore.sh backups/<ts>` (type the domain to confirm). It replaces
   both DBs, the bucket and the face index, then waits for health.
7. `scripts/install-cron.sh --with-healthcheck`, then `scripts/healthcheck.sh`.
8. New domain too? Rewrite stored photo URLs:
   [Backup and restore → Restoring onto a different domain](../prod/backup-restore.md#restoring-onto-a-different-domain).

#### 5.8 Rotate a secret in `.env.prod`

Several services read their secret **only when their volume is empty**, so
editing `.env.prod` alone breaks them:

| Variable | Steps |
|---|---|
| `DB_PASSWORD` | `dc exec db psql -U "<DB_USER>" -d "<DB_NAME>" -c "ALTER USER <DB_USER> WITH PASSWORD '<new>';"` → edit `.env.prod` → `scripts/prod-deploy.sh` (recreates db, keycloak, backend, python-ai with the new value). `POSTGRES_PASSWORD` is only used by `initdb`. |
| `RABBITMQ_PASSWORD` | `dc exec rabbitmq rabbitmqctl change_password <RABBITMQ_USER> '<new>'` → edit → `prod-deploy.sh`. `RABBITMQ_DEFAULT_PASS` applies only to a fresh data volume. |
| `MINIO_ROOT_PASSWORD` | Edit → `prod-deploy.sh` (MinIO-style root credentials come from the environment at each start; unverified for Silo, test on dev first). Keep ≥ 8 chars (`validate_prod_env`). |
| `KEYCLOAK_CLIENT_SECRET` | Regenerate in the Keycloak console and copy it to `.env.prod`, then `prod-deploy.sh` ([Keycloak → Rotating the client secret](../prod/keycloak.md#rotating-the-client-secret)). The realm import never runs again. |
| `KEYCLOAK_ADMIN_PASSWORD` | Bootstrap only (first start). Change the admin in the Keycloak console instead. |
| `FACE_RECOG_API_KEY` | Edit → `prod-deploy.sh` (backend + python-ai). |
| `API_KEY_SHARED` | Baked into the frontend: change it in **both** `.env.prod` files → `release-build` → `release-push`. Same commit = same tag, but the frontend fingerprint differs (its `Env`), so it is resent and recreated; the old frontend image with that tag is lost for rollback. |

Then `scripts/healthcheck.sh`, and take a fresh `backup.sh` (old backups
contain the old secrets).

#### 5.9 Add a cron job

Example: weekly `docker image prune -f`.

1. `scripts/install-cron.sh`, where `block` is assembled, before the logrotate
   line:
   ```bash
   block+="
   0 5 * * 0 docker image prune -f >> '$LOG_DIR/prune.log' 2>&1"
   ```
   Log into `$LOG_DIR/*.log` so the existing logrotate config rotates it.
   Cron has a minimal `PATH`; the block sets one, and project scripts should
   be called as `cd '$ROOT_DIR' && bash scripts/<x>.sh`.
2. Optionally make it a flag (`--with-prune`) like `--with-healthcheck`.
3. `scripts/install-cron.sh --dry-run` to see the result, then run it without
   `--dry-run` (as `deploy`, not root). The managed block is replaced, other
   crontab lines stay.
4. Document it in [Backup and restore → Daily backup with cron](../prod/backup-restore.md#daily-backup-with-cron).

## 6. Pitfalls and couplings

- **LF line endings.** A `*.sh` with CRLF fails with `$'\r': command not
  found`; a CRLF template can break nginx. `.gitattributes` enforces LF, but
  editors can still save CRLF in new files ([Troubleshooting](../dev/troubleshooting.md#shell-scripts-fail-with-r-command-not-found)).
- **`.env.release` is state, not config.** Gitignored, written by
  `write_release` (atomic `mv`). `prod-deploy --tag` writes it **before** the
  health wait, so after a failed deploy it already names the new tag;
  `rollback.sh` uses `IMAGE_TAG_PREVIOUS`. Don't hand-edit it.
- **`pull_policy: never` + `no-release`.** If `.env.release` is missing,
  compose looks for `fbi/backend:no-release` and fails instead of pulling a
  stranger's image. That error means "no release on this VPS yet".
- **Docker bypasses ufw.** Any `ports:` entry in prod is reachable from the
  internet regardless of ufw. Keep consoles on `127.0.0.1`.
- **Builds hang in background shells.** `docker build` / `compose build`
  started from a non-interactive (agent/background) shell sometimes never
  exited after writing the image (TODO.md step 1). `f288b3f` switched
  `release-build` to `docker build --progress=plain </dev/null` one service at
  a time, but run it from an interactive Git Bash window anyway.
- **The release tree must be clean, including untracked files.**
  `sync-faces.sh` writes `logs/sync-faces/<env>-sync-*.log`, and those files
  are deliberately *not* gitignored, so a sync on the PC blocks the next
  `release-build` until you commit (or move) the report.
- **One `.env.prod`, two copies.** `DOMAIN` and `API_KEY_SHARED` from the PC's
  copy end up in the frontend bundle; the VPS copy configures the containers.
  If they differ, uploads fail (wrong key) or the UI calls the wrong host.
- **Secrets that are read only once** (Postgres, RabbitMQ, Keycloak bootstrap
  admin, the realm import, `postgres-init/`): see recipe 5.8.
- **`NEXT_PUBLIC_*` need a rebuild**, never just a restart.
- **Rollback is images only.** No schema rollback, no checkout change
  (recipe 5.6).
- **The VPS checkout is a detached HEAD** at the image commit; `release-push`
  refuses if it has modified tracked files (it ignores untracked ones).
- **`docker load` across image stores** (Docker Desktop containerd → VPS
  classic) is not yet tested end to end (TODO.md step 1.5).
- **`compose run` doesn't publish ports**, which is why `backup.sh`,
  `restore.sh` and `init-ssl.sh` can start temporary `minio`/`keycloak`/
  `certbot`/`python-ai` containers next to the running ones.
- **`healthcheck.sh` ignores `HTTP_PORT`/`HTTPS_PORT`**: in a local prod test
  on other ports, its HTTP and certificate checks fail.
- **Stale comment:** `reload_nginx` (and `dev-up.ps1`) say nginx resolves
  upstreams only on reload. Since the resolver + variables change that is no
  longer true; the reload is only a safety net, and it does not re-render
  templates ([nginx-and-tls.md](nginx-and-tls.md#6-pitfalls-and-couplings)).
- **`push-face-index.sh` uses any local `fbi/python-ai` image** (the first one
  listed) just to run Python/tar; harmless but surprising.
- **`dev-reset.sh` deletes only volumes labelled with this compose project.**
  A renamed `COMPOSE_PROJECT_NAME` leaves the old volumes behind.
- **Backups contain secrets** (realm export with client secret and password
  hashes, DB dumps). Encrypt off-site copies (security checklist).

Already fixed (from git history):

| Problem | Fix |
|---|---|
| `release-build` hung after building (parallel `compose build` via buildx bake) | `f288b3f`: plain `docker build` per service, specs from `compose config --format json` |
| Dev debug ports reachable from the LAN with dev credentials | `0fd38ed`: all dev ports bound to `127.0.0.1` |
| VPS built images (needed SDKs, RAM, time) | `b5e8fb0` + `b4b4922`: `docker-compose.build.yml`, image-only prod overlay, `release-build`/`release-push`, `prod-update.sh` removed |
| Every container got every secret (`env_file: .env`) | `e244451`: explicit `environment:` per service |
| CRLF scripts after a Windows checkout | `d9fb2b6`: `.gitattributes` |
| Transient fbi.gov errors left persons unindexed | `6fa0252`: `SYNC_RETRY_DELAYS` |

## 7. Troubleshooting

| Symptom | Likely causes | How to check | Fix |
|---|---|---|---|
| (dev) `Lipseste .env` | No env file | – | `cp .env.example .env` |
| (dev) `required variable X is missing a value` | `${X:?}` and X missing from `.env` | `grep X .env.example` | Copy the line from the example |
| (dev) `port is already allocated` | Another process on a `DEV_*_PORT` | `netstat -ano` / `ss -ltnp` | Change the port (5.1) |
| (dev) `dev-up` times out on one service | Slow first start, failing migration, crash loop | The logs `show_logs` prints; `dcd ps` | Fix the cause; `--timeout 1800` for slow machines |
| (dev) `$'\r': command not found` | CRLF in a `.sh` | `file scripts/x.sh` | Re-checkout or convert to LF |
| (dev) `dev-up` URLs show `localhost:` with no port | The `DEV_*_PORT` line is missing from `.env` (compose uses the default, the summary doesn't) | `grep DEV_ .env` | Add the lines from `.env.example` |
| `release-build`: `Working tree-ul nu e curat` | Uncommitted or untracked files (often a new `logs/sync-faces/*.log`) | `git status --porcelain` | Commit/stash; `--allow-dirty` only for tests |
| `release-build` hangs at the end | Background shell | – | Interactive Git Bash window |
| `release-push`: `nu e pe niciun branch remote` | Commit not pushed | `git branch -r --contains HEAD` | `git push` |
| `release-push`: arch mismatch | VPS is `aarch64` | Message shows `uname -m` | `TARGET_PLATFORM=linux/arm64` in the PC's `.env.prod`, rebuild |
| `release-push`: `Docker nu raspunde pe VPS` | User not in `docker` group, daemon down | `ssh vps docker info` | `setup-vps.sh`; re-login |
| `prod-deploy`: `Lipsesc imaginile` | Images not sent / pruned | `docker image ls 'fbi/*'` | `release-push` from the PC |
| `prod-deploy`: `Nu exista certificat` | First deploy without TLS | – | `scripts/init-ssl.sh` |
| `prod-deploy` fails, backend restarting | Migration error | `dc logs backend`, `eroare la migrare` | Fix + new release, or rollback + restore |
| Container OOM-killed | `mem_limit` reached (python-ai, Keycloak) | `docker inspect -f '{{.State.OOMKilled}}' <id>` | Raise `AI_MEMORY_LIMIT`/`KEYCLOAK_MEMORY_LIMIT`, add RAM/swap |
| Backend/Keycloak can't log in to Postgres after a secret change | `DB_PASSWORD` changed only in `.env.prod` | `dc logs keycloak backend` (`password authentication failed`) | `ALTER USER` (5.8) or revert the value |
| `backup.sh`: `Serviciul db nu ruleaza` | Stack down | `dc ps` | Start it; cron backups fail silently otherwise (check `logs/backup.log`) |
| `restore.sh`: `pg_restore a esuat` | Dump from an incompatible Postgres major, corrupt file | Error text | Restore with a matching `postgres` image tag |
| Cron jobs don't run | Installed as another user, cron not installed | `crontab -l` as `deploy`; `grep CRON /var/log/syslog` | Re-run `install-cron.sh` as `deploy` |
| Disk filling up | Old images, backups, build cache | `docker system df`, `du -sh backups` | `--prune`, `BACKUP_KEEP`, `docker image prune` |

## 8. Improvement roadmap

Effort: S = hours, M = a day or two, L = several days.

| # | Item | Why | Effort | Where to start |
|---|---|---|---|---|
| 1 | Finish TODO.md step 1 (end-to-end release test) | The release flow has never run against a VPS | M | TODO.md checklist; section 4.2 |
| 2 | CI checks | Broken compose/scripts/templates surface only at deploy | S–M | GitHub Action: `shellcheck scripts/*.sh scripts/lib/common.sh`, `docker compose ... config -q` for dev and prod (assert no `build:` in prod), `nginx -t` on both templates ([nginx-and-tls.md](nginx-and-tls.md#8-improvement-roadmap)) |
| 3 | Alerting | `healthcheck.sh` failures only land in a log file | S | In the cron line, on exit 1 call a webhook / Healthchecks.io ping URL from a new `.env.prod` variable |
| 4 | Don't block releases on sync reports | Untracked `logs/sync-faces/*.log` makes `release-build` refuse | S | Either gitignore them again or make `release_tag_from_git` ignore `logs/` in `git status --porcelain` |
| 5 | Private registry (GHCR) | `docker save` resends whole images (python-ai is GBs for a one-line fix) | M | [Update and rollback → Future improvement](../prod/update-and-rollback.md#future-improvement-a-private-registry); change `IMAGE_PREFIX`, `pull_policy`, replace the transfer in `release-push.sh` |
| 6 | Slim the python-ai image | ~5.1 GB → ~3.9 GB, faster pushes | M | TODO.md step 2 |
| 7 | Memory limits for every service | One runaway container can starve the VPS | S | `mem_limit` in the prod overlay from measured values ([Server requirements](../prod/requirements.md#sizing)) |
| 8 | Automated restore test | A backup never restored isn't proven | M | Weekly job on the PC: fetch latest from the remote, `restore.sh --dev --yes`, run `healthcheck.sh --dev` |
| 9 | Encrypted off-site backups by default | Backups contain secrets | S | rclone `crypt` remote; document in `.env.prod.example` |
| 10 | containerd image store on the VPS | Possible `docker load` incompatibility (TODO 1.5) | S | `"features": {"containerd-snapshotter": true}` in `/etc/docker/daemon.json` from `setup-vps.sh` |
| 11 | Secret rotation helper | Recipe 5.8 is manual and error-prone | M | `scripts/rotate-secret.sh <VAR>` doing the `ALTER USER` / `change_password` + env edit + `prod-deploy` |
| 12 | `healthcheck.sh` honours `HTTP_PORT`/`HTTPS_PORT` | Local prod tests report false failures | S | Build URLs with the ports from `env_get` when they aren't 80/443 |
| 13 | Metrics | No history of CPU/RAM/disk | M | Netdata or cAdvisor + Prometheus + Grafana on loopback ports + SSH tunnel ([Logs and monitoring](../prod/logging-monitoring.md#resource-usage-over-time)) |
| 14 | Remove legacy compose + `nginx/default.conf` | Two setups to confuse | S | After item 1 passes |
| 15 | Log rotation in dev | Dev container logs grow unbounded | S | `logging:` in `docker-compose.dev.yml` |

## 9. Exercises

1. **Read the merge.** Run `dcd config` and the prod equivalent
   (`docker compose -f docker-compose.yaml -f docker-compose.prod.yml --env-file .env.prod.example config`)
   and list, for `python-ai`, every key that differs and which file set it.
   *Hints:* compare `image`, `environment.IMAGE_URL_REWRITE`, `ports`,
   `mem_limit`. What would `config` say if `DOMAIN` were empty, and why?
2. **Trace a script.** Run `bash -x scripts/healthcheck.sh --dev 2>&1 | less`
   and find the exact `docker compose` command line the wrapper built.
   *Hints:* look for `--project-directory`; how does it differ on Windows
   (`host_path`)?
3. **Local prod rehearsal.** Do TODO.md step 1 items 1–3 with a
   `fbi-prodtest` project.
   *Hints:* `PROD_ENV_FILE`, `RELEASE_FILE`, `HTTP_PORT`; the certificate must
   exist in the `fbi-prodtest_letsencrypt` volume before `prod-deploy`.
4. **Restore drill.** `scripts/backup.sh --dev`, create a test report, then
   `scripts/restore.sh --dev backups/<ts>` and confirm the report is gone.
   *Hints:* which services does `restore.sh` stop, and why not the frontend?
5. **Cron dry run.** Add the prune job from recipe 5.9 behind a
   `--with-prune` flag and check the output of `install-cron.sh --dry-run`.
   *Hints:* `--dry-run` doesn't write `logs/logrotate.conf`; where is `$LOG_DIR`
   defined, and does `--dry-run` still need `.env.prod`?
