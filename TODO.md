# TODO

Open work from the move to "build on the PC, push over SSH" (Nov 2026).

## 1. Test the release flow end to end

Not done yet. Builds started from an agent's background shell hung after the
image was written (`docker build` / `compose build` never exited). Run the
build from an interactive Git Bash window.

1. `scripts/release-build.sh --measure` with a test `.env.prod`
   (`DOMAIN=fbi-prodtest.internal`, `COMPOSE_PROJECT_NAME=fbi-prodtest`,
   `HTTP_PORT`/`HTTPS_PORT` on free ports). Note the uncompressed and gzip
   sizes and fill in the TODOs in `docs/prod/requirements.md`.
2. Start a local `fbi-prodtest` stack only from those images
   (`PROD_ENV_FILE=<test env> RELEASE_FILE=<tmp> scripts/prod-deploy.sh --tag <sha>`).
   Put a self-signed certificate for the test domain in the `letsencrypt`
   volume (`live/<domain>/fullchain.pem` + `privkey.pem`) first. Bind the
   ports to `127.0.0.1` on a shared network.
3. Check: every service healthy, `up` with `--pull never`, login through
   `/api/Auth/login`, an API call with the token, and the frontend bundle
   containing `https://<domain>/api` (not `localhost`).
4. Test `scripts/push-face-index.sh` locally against `fbi-prodtest` (everything
   except the ssh hop): stats from `fbi-dev_face_index`, tar into the prod
   volume through `compose run python-ai`, python-ai restart, `/index-status`.
5. With a VPS: `release-push.sh` (arch check, checkout, image comparison,
   `docker save | ssh | docker load` from Docker Desktop's containerd store
   into the classic store, `--backup`, `--prune`), `--with-index`,
   `rollback.sh`. If `docker load` fails on the VPS, enable the containerd
   image store there (`"features": {"containerd-snapshotter": true}` in
   `/etc/docker/daemon.json`) and consider adding it to `setup-vps.sh`.

## 2. Slim down the python-ai image (~5.1 GB → ~3.9 GB)

Do this after step 1 works with the current images, so there is a baseline.

`docker history fbi/python-ai:dev` (Docker Desktop reports 5.12 GB):

| Layer | Size | Change | Estimate |
|---|---|---|---|
| `apt-get install build-essential cmake git wget unzip libgl1 libglib2.0-0` | 777 MB | Neither dlib nor face_recognition is in `requirements.txt` or the code, so drop `build-essential`, `cmake`, `git`, `wget` and `unzip` (gcc/g++ ~140 MB, git ~50 MB, cmake ~40 MB, plus perl and other dependencies). `libgl1` pulls `libllvm19` + mesa (~250 MB) and is only needed by the non-headless `opencv-python`. Keep only `libglib2.0-0`, with `--no-install-recommends`. | −0.7 GB |
| `pip install -r requirements.txt` | 2.81 GB | Delete `tensorflow/include` (351 MB of C++ headers, not used at runtime) in the same `RUN`. Keep only `opencv-python-headless` and drop `opencv-python` (~115 MB + its libs; check that no other dependency pulls it back in). `tensorflow-cpu` instead of `tensorflow` gains little: `libtensorflow_cc.so` is 973 MB either way and CUDA isn't installed. Drop Flask, gunicorn and flask-cors only if `grep` confirms nothing imports them. | −0.4…0.5 GB |
| Facenet weights | 94 MB | needed | 0 |

Verification:

- the same test photo gives the same top match with practically the same
  confidence (±0.5%);
- a sync of 10 persons works;
- `/health` is OK;
- report the new size, uncompressed and gzip.

Commit it separately.

## 3. Known bugs (found while writing roadmaps)

Found by reading the code (Nov 2026), not fixed yet. Each entry links to the
guide that explains the context and where to start.

### Backend

- **`reportLocation` returns 200 on failure.** Its `catch` returns
  `new OperationStatus(false)`, which the implicit conversion turns into a
  successful `ServiceResult`: the client gets HTTP 200 with
  `data.isSuccess = false`. `GetSightings` does the same (empty list on error).
  [backend.md](docs/roadmaps/backend.md#6-pitfalls-and-couplings)
- **Login usernames are limited to 10 characters.** `CreateLoginValidator`
  enforces 2–10 characters (password 2–20), so longer Keycloak usernames can't
  log in through the API. [backend.md](docs/roadmaps/backend.md#6-pitfalls-and-couplings)
- **Multi-tab users lose nearby alerts.** `ConnectionMapping.Remove(userId)`
  drops all of a user's connections when any one tab disconnects.
  [backend.md](docs/roadmaps/backend.md#8-improvement-roadmap) (item 10)
- **Reports stuck in `Pending`.** When python-ai can't download the photo it
  acks the message without publishing a result: the report stays `Pending`, no
  `ReportProcessed` event is sent, and `ReportStatus.Failed` is never written.
  [backend.md](docs/roadmaps/backend.md#8-improvement-roadmap) (item 5)
- **`GetAllUsers` paging and cache.** It passes `PageNumber` as Keycloak's
  `first` (an offset), and caches results for 300 minutes, so pages are wrong
  and new users don't appear for hours.
  [backend.md](docs/roadmaps/backend.md#8-improvement-roadmap) (item 12)
- **No unique constraints.** `WantedPersons.ExternalId` and
  (`SaveWantedPersons.UserId`, `WantedPersonId`) are not unique: saving a
  favourite twice inserts two rows.
  [backend.md](docs/roadmaps/backend.md#8-improvement-roadmap) (item 9)
- **`/secure-data` always returns 403.** It requires role `admin` in lowercase;
  the realm roles are uppercase. Demo endpoint, can be deleted.
  [backend.md](docs/roadmaps/backend.md#2-file-map)

### Backend (more)

- **SignalR hub accepts anonymous connections.** `SurveilanceHub` has no
  `[Authorize]` and `MapHub` no `.RequireAuthorization()`: anyone who reaches
  `/hubs/surveillance` receives every `Clients.All` event (`ReceiveLocation`
  with coordinates, username, photo URL). An expired token reconnects silently
  as anonymous, so nearby alerts stop without an error.
  [auth-keycloak.md](docs/roadmaps/auth-keycloak.md#6-pitfalls-and-couplings)
- **`fileUrl` is not validated (SSRF).** `ReportLocationRequest.FileUrl` accepts
  any URL; python-ai's `load_image_from_url` downloads it from inside the Docker
  network (5 tries, `verify=False`), and every viewer's browser loads it as
  `<img src>`. [file-api.md](docs/roadmaps/file-api.md#known-bugs-not-fixed)
- **Sighting command lost when RabbitMQ is down.** `reportLocation` saves the
  row before `Send`; if `Send` throws, the report stays `Pending` and nothing
  re-sends it (no outbox). [messaging-rabbitmq.md](docs/roadmaps/messaging-rabbitmq.md#pitfalls)
- **`Users.UserId` is neither unique nor indexed.** `setUserLocation` reads then
  inserts; two concurrent first saves can create duplicate rows.
  [database-postgres.md](docs/roadmaps/database-postgres.md#6-pitfalls-and-couplings)

### Face recognition (python-ai)

- **Analysis is not paused during a face sync.** `lifespan` starts the RabbitMQ
  consumer thread before `run_sync_job()`, so reports are analysed against an
  empty or partial index during `sync-faces.sh --full` and marked `Completed`
  for good. The `sync-faces.sh` help text and
  [Logs and monitoring](docs/prod/logging-monitoring.md#rebuilding-the-face-index)
  say the opposite. [face-recognition.md](docs/roadmaps/face-recognition.md#pitfalls)
- **A failed DB write is reported as success.** `save_results_to_postgres`
  swallows its exception, so `process_rabbitmq_message` still publishes
  `{"success": true}`: the UI shows the report as processed while `"Status"`
  stays 0. [face-recognition.md](docs/roadmaps/face-recognition.md#pitfalls)
- **Redelivery duplicates match rows.** A crash between `conn.commit()` and
  `basic_ack` re-runs the `INSERT INTO "PersonMatchResults"`.
  [messaging-rabbitmq.md](docs/roadmaps/messaging-rabbitmq.md#pitfalls)
- **`scheduler.shutdown()` on a scheduler never started.** The cron job is
  commented out but `lifespan` still calls `shutdown()` (traceback on every
  stop) and logs "Scheduler started". [face-recognition.md](docs/roadmaps/face-recognition.md#pitfalls)
- **Report photos without a face are still matched.** `get_embedding` uses
  `enforce_detection=False`, embedding the whole image, which can give false
  matches. [face-recognition.md](docs/roadmaps/face-recognition.md#pitfalls)
- **Download retries without pause.** `load_image_from_url` tries 5 times back
  to back, also on 404, with `verify=False`.
  [face-recognition.md](docs/roadmaps/face-recognition.md#pitfalls)
- **`/fast-search` (unused) blocks the event loop.** It's `async def` but does
  blocking download + TensorFlow work; it also checks the index before the API
  key and returns 400 for a wrong key. [face-recognition.md](docs/roadmaps/face-recognition.md#pitfalls)

### Frontend

- **`/reports` reloads the wrong page after an analysis.** The `ReportProcessed`
  handler is registered with deps `[connection]`, so it calls the `loadData`
  closure from mount (page 1, size 10) while the pager shows another page.
  [frontend.md](docs/roadmaps/frontend.md#known-bugs-not-fixed)
- **Non-JSON error responses become JSON parse errors.** `fetchWithGeneric` calls
  `response.json()` before checking `response.ok`: an empty 403 or an nginx
  413/502 HTML page shows `Unexpected end of JSON input` / `Unexpected token '<'`.
  [frontend.md](docs/roadmaps/frontend.md#known-bugs-not-fixed)
- **Logout is client-side only (low).** `AppShell.handleLogout` clears
  localStorage but never calls Keycloak's logout; the session and refresh token
  stay valid. [auth-keycloak.md](docs/roadmaps/auth-keycloak.md#6-pitfalls-and-couplings)
- **`AuthGuard` doesn't check token expiry (low).** Pages render with an expired
  token and SignalR connects anonymously until the first API 401.
  [auth-keycloak.md](docs/roadmaps/auth-keycloak.md#6-pitfalls-and-couplings)

### File API

- **Bucket creation race.** The upload handler does `ListBucketsAsync` then
  `PutBucketAsync` without handling "already exists": two concurrent first
  uploads can return 500. It also lists buckets on every upload.
  [file-api.md](docs/roadmaps/file-api.md#known-bugs-not-fixed)

### Nginx, TLS and scripts

- **A face sync blocks the next release build.** `sync-faces.sh` writes
  `logs/sync-faces/*.log`, which are deliberately not gitignored;
  `release_tag_from_git` treats untracked files as dirty, so `release-build.sh`
  refuses to run until the report is committed (first-deploy step 3 → 4).
  [deploy-and-ops.md](docs/roadmaps/deploy-and-ops.md#6-pitfalls-and-couplings)
- **Template edits are not applied by reload/redeploy.** Templates are rendered
  by envsubst only at container start; `reload_nginx` / `nginx -s reload` and an
  unchanged-image `up` keep the old config. Use `--force-recreate`.
  [nginx-and-tls.md](docs/roadmaps/nginx-and-tls.md#6-pitfalls-and-couplings)
- **`init-ssl.sh --force` deletes the certificate before reissuing.** If the
  reissue fails, no certificate is left and nginx can't restart.
  [nginx-and-tls.md](docs/roadmaps/nginx-and-tls.md#6-pitfalls-and-couplings)
- **`healthcheck.sh` ignores `HTTP_PORT`/`HTTPS_PORT`.** Prod checks always use
  `$DOMAIN` on 80/443, so the local prod test (section 1) gives false failures.
  [deploy-and-ops.md](docs/roadmaps/deploy-and-ops.md#6-pitfalls-and-couplings)
- **`https://www.<domain>` serves the app without redirecting** (with
  `--with-www`): the 443 server block has only `server_name ${DOMAIN}`.
  [nginx-and-tls.md](docs/roadmaps/nginx-and-tls.md#6-pitfalls-and-couplings)

### Docs out of date

- [Update and rollback](docs/prod/update-and-rollback.md) says `release-build.sh`
  uses `compose build <service>`; since `f288b3f` it runs `docker build`.
- [Backup and restore → Moving to a new server](docs/prod/backup-restore.md#moving-to-a-new-server)
  runs `prod-deploy.sh` on a fresh VPS, which fails (no images, no
  `.env.release`); the working path is `release-push.sh` from the PC
  ([deploy-and-ops.md](docs/roadmaps/deploy-and-ops.md#57-restore-after-a-disaster-new-vps)).
- Comments in `reload_nginx` (`scripts/lib/common.sh`) and `dev-up.ps1` say nginx
  resolves upstreams only on reload; untrue since the resolver + variables.
