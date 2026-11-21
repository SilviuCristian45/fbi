# Face recognition (`face-recog-microservice/`)

The AI worker (`python-ai` in compose): turns a sighting photo into a face
embedding, compares it with an in-memory index of FBI faces, writes the matches
straight into Postgres, and tells the backend it's done. Everything lives in one
file, `main.py`.

## 1. What it does and where it sits

- Consumes `AnalyzeFaceCommand` messages from RabbitMQ (`face-analysis-queue`)
  in a background thread, one at a time.
- Downloads the reported photo by its public URL, computes a Facenet embedding
  with DeepFace, keeps the indexed faces with cosine distance `< 0.40` (top 5).
- **Writes directly to the backend's EF tables**: `INSERT` into
  `"PersonMatchResults"`, `UPDATE "LocationWantedPersons" SET "Status" = 1`.
- Publishes `{reportId, success}` as plain JSON to `analysis-finished-queue`.
- Builds and keeps the **face index** (one vector per wanted person) from
  `"WantedImages"`, on demand (`scripts/sync-faces.sh`), never on a schedule.
- Exposes a small HTTP API (FastAPI) used by Docker and the scripts:
  `/health`, `/index-status`, `/list-faces`, and the unused `/fast-search`.

| Talks to | Direction | How |
|---|---|---|
| RabbitMQ | in | pika consumer on `RABBIT_QUEUE` (`face-analysis-queue`), MassTransit envelope |
| RabbitMQ | out | pika `basic_publish` to `RABBIT_QUEUE_PUBLISH` (`analysis-finished-queue`), raw JSON |
| PostgreSQL | in/out | psycopg2, raw SQL on EF-owned tables (new connection per call) |
| nginx `/files/` | out | downloads report photos by URL (`curl_cffi`); dev rewrites the prefix with `IMAGE_URL_REWRITE` |
| `www.fbi.gov` | out | downloads FBI poster images during a sync (`curl_cffi`, `impersonate="chrome110"`) |
| Docker / scripts | in | `GET /health` (healthcheck), `GET /index-status` (`check_face_index`, via `compose exec`) |
| backend | in (unused) | `POST /fast-search` from `FaceRecognitionService`; the call is commented out |

```mermaid
flowchart LR
    q1[[face-analysis-queue]] -- "envelope {message:{reportId,imageUrl}}" --> ai[python-ai]
    ai -- "GET photo" --> nginx[nginx /files/]
    ai -- "INSERT matches, UPDATE Status=1" --> db[(Postgres)]
    ai -- "{reportId, success}" --> q2[[analysis-finished-queue]]
    db -- "WantedImages (sync)" --> ai
    fbi([www.fbi.gov]) -- "poster images (sync)" --> ai
    ai <--> idx[(face_index volume<br/>fbi_vectors.pkl)]
    scripts[scripts/*.sh] -- "/index-status" --> ai
```

The queue side (envelopes, acks, error queues) is explained in
[messaging-rabbitmq.md](messaging-rabbitmq.md); the tables in
[database-postgres.md](database-postgres.md).

## 2. File map

| Path | What it is |
|---|---|
| `face-recog-microservice/main.py` | The whole service: config from env, sync job, FastAPI app + lifespan, matching, pika consumer, SQL. CRLF line endings: keep them. |
| `face-recog-microservice/requirements.txt` | Pinned dependencies (like a `package.json` with exact versions and no lockfile). Includes unused ones (Flask, gunicorn, retina-face, mtcnn, both OpenCV builds). |
| `face-recog-microservice/Dockerfile` | `python:3.11-slim`, apt build tools, `pip install`, bakes the Facenet weights (`DeepFace.build_model`), runs `uvicorn main:app --port 8006`. |
| `face-recog-microservice/.dockerignore` | Keeps `venv/`, `.deepface/`, `fbi_vectors.pkl*` and `.env*` out of the image. |
| `face-recog-microservice/.env.example` | Old example; **not loaded** (`main.py` never calls `load_dotenv`). Export variables instead. |
| `face-recog-microservice/readme` | Romanian notes: use WSL, create a venv, run uvicorn. |
| `face-recog-microservice/venv/` | Local virtualenv (gitignored), the Python equivalent of `node_modules/`. |
| `docker-compose.yaml` → `python-ai` | Env vars, `face_index` volume at `/data/face-index`, healthcheck with `start_period: 180s`. |
| `docker-compose.dev.yml` → `python-ai` | `IMAGE_URL_REWRITE="${PUBLIC_URL}=>http://nginx"`, port `DEV_AI_PORT` (18006). |
| `docker-compose.prod.yml` → `python-ai` | `mem_limit: ${AI_MEMORY_LIMIT:-2g}`, `pull_policy: never`; nginx gets a network alias equal to `DOMAIN`. |
| `scripts/sync-faces.sh` | Runs a sync on demand (recreates the container with `RUN_SYNC_AT_STARTUP=true`, waits for `SYNC FINISHED`). |
| `scripts/push-face-index.sh` | Copies the dev index volume into the prod volume over SSH. |
| `scripts/lib/common.sh` | `face_index_stats`, `check_face_index` (bash); `scripts/lib/common.ps1` has `Test-FaceIndex`. |
| `logs/sync-faces/*.log` | Per-image sync reports copied by `sync-faces.sh` (committed to git). |
| `HANDOFF-face-sync-status.md` | Open handoff: index only persons with FBI `Status = 'na'` (34 of 100 fail because the FBI removed their posters). |

Files on the `face_index` volume (`FACE_INDEX_PATH=/data/face-index/fbi_vectors.pkl`):

| File | Content |
|---|---|
| `fbi_vectors.pkl` | `pickle` of a list of `{"url": str, "embedding": list[float]}` (128 floats each). Missing = empty index. |
| `fbi_vectors.pkl.tmp` | Temporary file of the atomic save (`save_index`). |
| `fbi_vectors.pkl.noface.json` | JSON array of image URLs where no face was detected (skipped next time). |
| `sync-reports/sync-YYYYmmdd-HHMMSS.log` | One line per image tried; last `SYNC_REPORT_KEEP` (20) kept. Dir set by `SYNC_REPORT_DIR`. |

Where each concept lives (all in `main.py`):

| Concept | Symbol |
|---|---|
| Startup / shutdown | `lifespan` (loads index, starts consumer thread, optional sync) |
| Env parsing helpers | `env_int`, `env_delays`, `RUN_SYNC_AT_STARTUP` |
| Embedding of a report photo | `get_embedding` (`enforce_detection=False`) |
| Embedding during sync | `DeepFace.represent(..., enforce_detection=True)` inside `sync_index` |
| Distance | `find_cosine_distance` |
| Threshold + top 5 | `process_rabbitmq_message` and `fast_search` (duplicated code, literal `0.40`) |
| Photo download (reports) | `load_image_from_url`, `rewrite_image_url`, `system_resolve_options` |
| Photo download (sync) | `download_image` (retries per `SYNC_RETRY_DELAYS`) |
| Downsizing | `limit_image_size` (`IMAGE_MAX_SIDE`) |
| Which persons are indexed | `fetch_images_from_postgres` (SQL filters) + `select_sync_units` (limit) |
| Sync orchestration | `run_sync_job` → `sync_index`, `SyncReport` |
| Index persistence | `save_index` (atomic `os.replace`), load in `lifespan` |
| Consistency check | `index_status` (`GET /index-status`), `unit_url_map`, `is_no_face` |
| Queue consumer | `start_rabbitmq_consumer` (reconnect loop), `process_rabbitmq_message` |
| DB writes | `save_results_to_postgres` |

## 3. Concepts to know

### Python for a TypeScript developer

| Python here | TypeScript / Node analogy |
|---|---|
| `requirements.txt` + `pip install -r` | `package.json` + `npm install`, but pins are exact and there's no lockfile for transitive deps |
| `python -m venv venv` + `source venv/bin/activate` | A per-project `node_modules/`, except you must "activate" it so `python`/`pip` point inside it |
| FastAPI `app = FastAPI(...)`, `@app.get("/health")` | Express `app.get('/health', ...)`; the Pydantic `BaseModel` body (`SearchRequest`) is like a zod schema that also validates |
| `uvicorn main:app` | `node server.js`: the ASGI server that runs the `app` object from `main.py` |
| `lifespan` (async context manager, code before/after `yield`) | Startup hook before `app.listen()` and a shutdown hook on `SIGTERM` |
| `def` endpoint vs `async def` endpoint | FastAPI runs `def` in a thread pool; `async def` runs on the event loop, so blocking code inside it (like `fast_search`'s download + TensorFlow) stalls every request, like a sync loop in Node |
| `threading.Thread(target=..., daemon=True)` | A `worker_thread`, but sharing memory (the global `vector_db`) without message passing. The GIL lets one thread run Python at a time; numpy/TensorFlow release it during heavy math |
| `global vector_db` | A module-level `let` that a function reassigns |
| `pickle.dump` / `pickle.load` | `JSON.stringify` to a binary file, but for any Python object. Loading a pickle can execute code: only load files you created |
| numpy array | A `Float64Array` with vector math (`np.matmul`, `np.sum`) |
| `os.getenv("X", "default")` | `process.env.X ?? "default"`; always a string (`"False"` is truthy, hence the explicit parse of `RUN_SYNC_AT_STARTUP`) |
| `try: ... except Exception as e:` | `try {} catch (e) {}`; a bare `except:` (as in `get_embedding`) also catches everything |

Official docs: [FastAPI lifespan events](https://fastapi.tiangolo.com/advanced/events/),
[FastAPI concurrency and async/await](https://fastapi.tiangolo.com/async/),
[venv](https://docs.python.org/3/library/venv.html),
[pickle](https://docs.python.org/3/library/pickle.html),
[threading](https://docs.python.org/3/library/threading.html).

### Embeddings, cosine distance and the threshold

1. **Detect** a face in the photo (`detector_backend="opencv"`, a fast Haar
   cascade) and crop it.
2. **Embed** the crop with **Facenet**: a neural network that outputs 128
   numbers. Photos of the same person give vectors pointing in nearly the same
   direction; different people point elsewhere. Think of it as a hash that is
   *similar* (not identical) for similar faces.
3. **Compare** with cosine distance: `1 - cos(angle)`. `0` = same direction,
   `1` = unrelated, `2` = opposite. `find_cosine_distance` computes it with numpy.
4. **Threshold**: a match is anything `< 0.40`. Confidence is stored as
   `(1 - distance) * 100`, so every stored match is above 60%. `0.40` is also
   DeepFace's default threshold for Facenet + cosine.
5. **Top 5**: sorted by confidence, at most 5 rows in `"PersonMatchResults"`.

| Lower threshold (e.g. 0.30) | Higher threshold (e.g. 0.50) |
|---|---|
| Fewer false matches, more missed real matches | More matches, more strangers flagged |

The search is a linear scan of `vector_db` (fine for hundreds or thousands of
vectors; not for millions).

**Vectors from different models are not comparable.** Facenet (128 dims) and
Facenet512 (512 dims) or ArcFace live in different spaces. Change the model and
every stored vector is garbage, so the index must be rebuilt (recipe 5.1).

Report photos use `enforce_detection=False`: if no face is found, DeepFace
embeds the **whole image** instead of failing, and the result is still compared.
The sync uses `enforce_detection=True`, so index entries always come from a
detected face. Only the first face (`objs[0]`) is used in both cases.

Docs: [DeepFace on GitHub](https://github.com/serengil/deepface) (README sections
on `represent`, models, detectors and thresholds).

### The face index and the sync

- **Key = FBI image URL**, not a DB id. A match stores that URL in
  `"PersonMatchResults"."ImageUrl"`; the same index works against any DB that
  imported the same FBI images.
- **Which persons** (`fetch_images_from_postgres` + `select_sync_units`):
  1. rows of `"WantedImages"` joined with `"WantedPersons"`, ordered by person
     `Id`, then image `Id`;
  2. filtered by `SYNC_INCLUDE_CLASSIFICATIONS` on `"PosterClassification"`,
     excluding `"PersonClassification" = 'Victim'` and persons with a `ViCAP%`
     subject (`*` disables all three filters);
  3. the first `SYNC_MAX_PERSONS` persons (default 100), one *unit* each, whose
     candidates are that person's images. `0`/empty = no limit, every image is
     its own unit (key `img:<url>`).
- **One sync run** (`sync_index`): prune vectors outside the selected set (and
  duplicates per unit) → for each unit without a vector, try candidates in order
  until one has a detectable face → save after every `SYNC_BATCH_SIZE` units →
  final line `🏁 SYNC FINISHED. Added A, removed R, failed F, no face N. Index size: S`
  (or `SYNC FAILED`).
- **When it runs**: only at startup with `RUN_SYNC_AT_STARTUP` = `true`/`1`/`yes`,
  inside `lifespan` **before** `yield`, so the HTTP API (and `/health`) is down
  for the whole sync. `scripts/sync-faces.sh` toggles that variable for one run.
  The APScheduler cron job is commented out.
- **Download behaviour**: `download_image` tries `OriginalUrl`, then `LargeUrl`;
  network errors, HTTP 429 and 5xx are retried after each pause in
  `SYNC_RETRY_DELAYS` (default `5,15`), other statuses and `text/html` responses
  fail immediately (`text/html` usually means the FBI removed the poster, see
  `HANDOFF-face-sync-status.md`).

Full description of the selection rule: [Architecture → Face index](../architecture.md#face-index).
All variables: [Environment → AI service](../dev/environment.md#ai-service).

### Threads inside the process

| Thread | Runs | Touches |
|---|---|---|
| Event loop (uvicorn) | HTTP endpoints, `lifespan` (including the whole sync when enabled) | reads `vector_db` |
| `worker_thread` (daemon) | `start_rabbitmq_consumer` → pika `BlockingConnection.start_consuming()` | reads `vector_db`, writes Postgres, publishes |

The consumer thread starts **before** the optional sync in `lifespan`, so both
run at the same time (see section 6). pika's `BlockingConnection` is not thread
safe: all channel calls stay in the worker thread, which is how the code does it.

## 4. Run and debug it yourself

### In Docker (default)

```bash
scripts/dev-up.sh python-ai                  # rebuild + restart (image build is slow: TensorFlow)
scripts/dev-logs.sh python-ai                # follow logs
curl -s http://localhost:18006/health        # {"status":"ok"} once TensorFlow has loaded
curl -s http://localhost:18006/index-status  # index vs expected set
curl -s http://localhost:18006/list-faces | head -c 300
```

`http://localhost:18006/docs` is FastAPI's auto-generated Swagger UI (dev only;
not proxied by nginx in any environment).

### Without Docker (venv)

Follow [Local setup → Face recognition service](../dev/local-setup.md#face-recognition-service-face-recog-microservice).
Key points:

1. Stop the container first (`docker compose ... stop python-ai`), or two
   consumers share the queue and you won't know which one got the message.
2. pika always connects to port **5672** (there is no `RABBIT_PORT`): set
   `DEV_RABBITMQ_AMQP_PORT=5672` in `.env` and restart rabbitmq
   ([Local setup → Running a service without Docker](../dev/local-setup.md#running-a-service-without-docker)).
3. `DB_PORT=15433` (the default in `main.py` is `5433`, and `DB_USER` defaults
   to `keycloak`: always export the real values).
4. Leave `IMAGE_URL_REWRITE` empty: on the host, `http://localhost:8088/files/...` works as-is.
5. `FACE_INDEX_PATH` defaults to `./fbi_vectors.pkl` (relative to the current
   directory). To reuse the dev index:
   `docker compose -f docker-compose.yaml -f docker-compose.dev.yml --env-file .env cp python-ai:/data/face-index/fbi_vectors.pkl face-recog-microservice/`.
6. Python 3.11 like the image; WSL on Windows (the service's `readme`).
   Facenet weights go to `~/.deepface` on first use.

### Attach a debugger

- **VS Code** (Python extension, debugpy built in): no committed
  `.vscode/launch.json`. Create a "Python: Module" configuration with
  `"module": "uvicorn"`, `"args": ["main:app", "--port", "8006"]`,
  `"cwd": "${workspaceFolder}/face-recog-microservice"`, the env vars under
  `"env"`, and the venv interpreter selected. Leave out `--reload`: the
  reloader runs the app in a child process, which makes breakpoints unreliable.
- Breakpoints in the consumer thread work (debugpy follows `threading` threads).
  Good ones: `process_rabbitmq_message`, `save_results_to_postgres`,
  `select_sync_units`, the `DeepFace.represent` call in `sync_index`.
- **In the container**: not set up (no `debugpy` in `requirements.txt`, no port).
  Possible by adding `debugpy` and starting with
  `python -m debugpy --listen 0.0.0.0:5678 -m uvicorn main:app ...` plus a
  published port; usually running natively is simpler.
- Quick experiments: `python -i main.py` won't start the app; use a REPL in the
  venv: `from main import find_cosine_distance, get_embedding, load_image_from_url`
  (importing `main` loads TensorFlow, not the consumer).

### Logs

Everything is `print` to stdout (`PYTHONUNBUFFERED=1`, so lines appear
immediately). Lines worth grepping:

| Log line | Meaning |
|---|---|
| `📂 Loaded N vectors from disk.` / `Index inexistent` / `Cache corrupt` | Index load at startup |
| `⚠️ Indexul facial e gol` | Empty index: every analysis gives 0 matches |
| `🐰 Consumer started. Waiting for messages...` | Consumer connected |
| `⚠️ RabbitMQ Connection Failed: ... Retrying in 5s` | Broker down or wrong credentials |
| `🐰 [RabbitMQ] Received job: {...}` | Message received (prints the inner message) |
| `load_image_from_url : <url> (via <rewritten>)` | Photo download, shows the rewrite |
| `❌ Failed to download image` | Download failed 5×; message acked, report stays `Pending` |
| `✅ Job N finished. Matches found: K` then `notification sent` | Success path |
| `❌ DB Save Error` | SQL failed (schema drift?) |
| `❌ Worker Error` | Any other exception in the callback; message acked and dropped |
| `⏰ SYNC STARTED`, `📊 Progress: X/Y`, `🏁 SYNC FINISHED/FAILED` | Sync |

Prod: `docker compose ... logs python-ai`; see [Logs and monitoring](../prod/logging-monitoring.md).

### Check that it works

```bash
scripts/healthcheck.sh --dev     # consumers on both queues, python-ai -> files URL, index check
docker compose -f docker-compose.yaml -f docker-compose.dev.yml --env-file .env exec rabbitmq \
  rabbitmqctl list_queues name messages consumers
psql -h localhost -p 15433 -U fbi -d fbi \
  -c 'SELECT "Id","Status","FileUrl" FROM "LocationWantedPersons" ORDER BY "Id" DESC LIMIT 5;'
```

Then run the end-to-end test in
[Testing face recognition](../dev/testing-face-recognition.md#where-to-look-at-each-step).

## 5. Recipes

### 5.1 Change the threshold or the model

**Threshold only** (no rebuild needed: stored vectors are unchanged):

1. In `main.py` the literal `0.40` appears in `process_rabbitmq_message` and
   `fast_search`. Better: add `MATCH_THRESHOLD = float(os.getenv("MATCH_THRESHOLD", "0.40"))`
   next to the other settings and use it in both places.
2. If you add an env var: `docker-compose.yaml` (`python-ai` → `environment:`),
   `.env.example`, `.env.prod.example`, [Environment](../dev/environment.md#ai-service).
3. `scripts/dev-up.sh python-ai`, re-test with a photo from `/list-faces`
   (should stay near 100%) and with an unrelated face (should give 0 matches).

**Model or detector** (rebuild required):

1. Change `model_name="Facenet"` in **three** places: `get_embedding`, the
   `DeepFace.represent` call in `sync_index`, and the `Dockerfile`'s
   `DeepFace.build_model(model_name='Facenet')` (so the new weights are baked in).
   Same for `detector_backend` (in `get_embedding` and `sync_index`; keep them equal).
2. Pick the matching threshold (DeepFace's README lists one per model/metric).
3. Rebuild the image, then **rebuild the index from empty**:
   `scripts/sync-faces.sh --dev --full`. Old 128-dim vectors against new ones make
   `find_cosine_distance` throw (`matmul` shape mismatch) → `Worker Error` →
   message acked, report stuck `Pending`.
4. Prod: release the image and push the new index together:
   `scripts/release-push.sh <user@vps> --with-index`.
5. Check memory: bigger models need more RAM (`AI_MEMORY_LIMIT`, default 2g).

### 5.2 Rebuild the index (dev and prod)

| Goal | Command |
|---|---|
| Dev, add missing persons only | `scripts/sync-faces.sh --dev` |
| Dev, from empty | `scripts/sync-faces.sh --dev --full` |
| Prod, build on the PC and push (preferred) | `scripts/sync-faces.sh --dev --full` then `scripts/push-face-index.sh deploy@<vps>` (or `release-push.sh ... --with-index`) |
| Prod, on the VPS | `scripts/sync-faces.sh` / `--full` (downloads from fbi.gov on the VPS) |

Before: `"WantedImages"` must be filled (the script refuses if empty). Use the
same `SYNC_MAX_PERSONS` / `SYNC_INCLUDE_CLASSIFICATIONS` in `.env` and
`.env.prod`, or the pushed index won't match the prod expected set. After a
sync, commit the new report in `logs/sync-faces/` (`release-build.sh` needs a
clean tree). The FBI dislikes bulk downloads: don't run `--full` casually.
Details: [Logs and monitoring → Rebuilding the face index](../prod/logging-monitoring.md#rebuilding-the-face-index),
[First deploy → Build the face index](../prod/first-deploy.md#3-build-the-face-index-on-the-pc).

### 5.3 Change how many persons / which classifications

1. Set `SYNC_MAX_PERSONS` (e.g. `300`; `0` or empty = every image of every
   selected person) and/or `SYNC_INCLUDE_CLASSIFICATIONS` (comma list, `*` = all)
   in `.env` (and `.env.prod`). Note compose uses `${SYNC_MAX_PERSONS-100}`
   (no colon): an empty value is passed through as "no limit".
2. `scripts/dev-up.sh python-ai` (so the running API applies the new rule), then
   `curl -s http://localhost:18006/index-status`: `expected` and `missing`
   change immediately; nothing is indexed yet.
3. `scripts/sync-faces.sh --dev`: prunes persons no longer selected, indexes new ones.
4. To add a new filter (e.g. the FBI `Status = 'na'` from the handoff), edit the
   SQL in `fetch_images_from_postgres`. `index_status` uses the same function,
   so the consistency check follows automatically. Update `docs/architecture.md`,
   `docs/dev/environment.md` and `CLAUDE.md` too.

### 5.4 The EF schema changed: what to update here

Search `main.py` for the quoted names. Today it uses:

| Table | Columns | Where |
|---|---|---|
| `"PersonMatchResults"` | `"LocationWantedPersonId"`, `"ImageUrl"`, `"Confidence"` | `save_results_to_postgres` (INSERT) |
| `"LocationWantedPersons"` | `"Status"`, `"Id"` | `save_results_to_postgres` (UPDATE, value `1`) |
| `"WantedImages"` | `"Id"`, `"WantedPersonId"`, `"OriginalUrl"`, `"LargeUrl"` | `fetch_images_from_postgres` |
| `"WantedPersons"` | `"Id"`, `"PosterClassification"`, `"PersonClassification"` | `fetch_images_from_postgres`, `fetch_person_counts` |
| `"WantedSubjects"` | `"WantedPersonId"`, `"Name"` | `fetch_images_from_postgres` (ViCAP filter) |

1. Mirror every rename/retype in the SQL strings (names are case sensitive and quoted).
2. A new `NOT NULL` column without default on `"PersonMatchResults"` breaks the INSERT.
3. `ReportStatus` numbers (`Pending = 0`, `Completed = 1`, `Failed = 2` in
   `fbi-backend/models/ReportStatus.cs`) are hard-coded as `1`.
4. Rebuild python-ai, run the [end-to-end test](../dev/testing-face-recognition.md)
   and `curl /index-status`. Nothing fails at build time.
See [Migrations → Coupling](../dev/migrations.md#coupling-with-the-python-service).

### 5.5 Mark failed reports (`Status = 2`) and tell the backend

Today a failed download or exception acks the message and leaves the report `Pending`.

1. Add `mark_report_failed(report_id)` next to `save_results_to_postgres`:
   `UPDATE "LocationWantedPersons" SET "Status" = 2 WHERE "Id" = %s`.
2. Make `save_results_to_postgres` return `True/False` (or re-raise) instead of
   swallowing errors.
3. In `process_rabbitmq_message`: on download failure, DB failure, or in the
   `except`, call `mark_report_failed` and publish `{"reportId": id, "success": false}`
   (extract a `publish_result(ch, report_id, success)` helper).
4. Backend: `AnalysisFinishedConsumer` should forward `Success`
   (`status = Success ? "COMPLETED" : "FAILED"`); frontend shows it
   ([backend.md](backend.md) roadmap item 5, [frontend.md](frontend.md)).
5. Optional: let truly unexpected errors go to a dead-letter queue instead
   ([messaging-rabbitmq.md](messaging-rabbitmq.md) recipe "Add a dead-letter queue").

### 5.6 Add a new endpoint

Example: `GET /index-stats` returning the number of vectors and no-face URLs.

1. In `main.py`, after `list_faces`:
   ```python
   @app.get("/index-stats")
   def index_stats():
       return {"vectors": len(vector_db), "no_face": len(no_face_urls)}
   ```
   Use `def` (not `async def`) when the body blocks (DB, downloads, DeepFace):
   FastAPI then runs it in a thread pool and `/health` stays responsive.
2. For a request body, declare a Pydantic model like `SearchRequest`.
3. Protect it if it changes anything: copy the `X-FBI-Key` check from
   `fast_search` (better: return 401, not 400). python-ai has no nginx route,
   so it's reachable only inside the Docker network (and on 127.0.0.1:18006 in dev).
4. `scripts/dev-up.sh python-ai`, try it at `http://localhost:18006/docs`.
5. If the backend calls it, add a method to `FaceRecognitionService` using
   `FaceRecognition:Url` (`http://python-ai:8006` in compose).

### 5.7 Test with a photo

1. Pick an indexed face: `curl -s http://localhost:18006/list-faces`.
2. Synchronous check (no queue, no DB write):
   ```bash
   curl -s http://localhost:18006/fast-search -H 'Content-Type: application/json' \
     -H 'X-FBI-Key: dev_face_recog_key' -d '{"image_to_verify_url":"<url>"}'
   ```
   An indexed URL returns ~100% confidence.
3. Full async path: upload + report as in
   [Testing face recognition → Through the API](../dev/testing-face-recognition.md#through-the-api-curl),
   then watch `scripts/dev-logs.sh python-ai` and query `"PersonMatchResults"`.
4. A face that's not in the index must complete with `Matches found: 0` and `Status = 1`.

## 6. Pitfalls and couplings

### Couplings

| Coupling | With | What breaks |
|---|---|---|
| Raw SQL on EF tables (recipe 5.4) | backend migrations | `DB Save Error` at runtime; report stays `Pending` |
| `"Status" = 1` literal | `ReportStatus` enum | Wrong status shown if enum values change |
| Queue names `RABBIT_QUEUE`, `RABBIT_QUEUE_PUBLISH` | backend `RabbitMq__Queue` / `ReceiveQueue` (same `.env` values) | Messages pile up in a queue nobody consumes |
| `json.loads(body)["message"]` | MassTransit envelope from the backend | `KeyError` → `Worker Error` → message acked and lost |
| Plain JSON reply `{reportId, success}` | `UseRawJsonSerializer` on the backend endpoint | Backend can't deserialize; see [messaging-rabbitmq.md](messaging-rabbitmq.md) |
| `IMAGE_URL_REWRITE` = `${PUBLIC_URL}=>http://nginx` (dev) | `FILES_PUBLIC_URL` prefix | If the file URL doesn't start with `PUBLIC_URL`, no rewrite → download of `localhost` inside the container fails |
| Prod download of `https://DOMAIN/files/...` | nginx network alias `DOMAIN` | Without the alias the container goes out via the public IP (hairpin) |
| Index keys = FBI image URLs | scraper's `OriginalUrl` / `LargeUrl` | If the FBI changes URLs, vectors become orphans and are pruned on next sync |
| `select_sync_units` rule | `index_status`, `check_face_index`, `Test-FaceIndex` | Scripts warn about a mismatch that isn't real |
| Model name | `Dockerfile` baked weights + stored vectors | Runtime download from GitHub, or shape mismatch errors |

### Pitfalls

- **The consumer keeps working during a sync.** `lifespan` starts
  `worker_thread` *before* `run_sync_job()`. The help of `scripts/sync-faces.sh`
  and [Logs and monitoring](../prod/logging-monitoring.md#rebuilding-the-face-index)
  say analysis is paused, but messages are consumed while the index is being
  rebuilt. With `--full` the index starts empty, so reports analysed during the
  sync get 0 (or partial) matches and are marked `Completed` for good.
- **A DB failure is still reported as success.** `save_results_to_postgres`
  catches its own exception (`DB Save Error`) and returns normally, so
  `process_rabbitmq_message` publishes `success: True`: the UI shows the report
  as processed while `"Status"` stays `0` and no matches exist.
- **Failed downloads/exceptions leave reports `Pending`** (known: TODO "Reports
  stuck in Pending"). `load_image_from_url` tries 5 times back-to-back with no
  pause, also on 404, with `verify=False` (TLS not checked).
- **Whole-image embeddings.** `get_embedding` uses `enforce_detection=False`:
  a photo without a detectable face is embedded as a whole and can still produce
  matches above 60%. Only the first detected face counts.
- **API down during a sync.** The sync runs inside `lifespan` before `yield`, so
  `/health` fails and the container shows `unhealthy` (expected; the script waits
  for the log line instead).
- **`scheduler.shutdown()` on a scheduler that was never started.** The cron job
  and `scheduler.start()` are commented out, yet `lifespan` calls
  `scheduler.shutdown()` on exit; APScheduler raises `SchedulerNotRunningError`,
  so every stop logs a traceback. The startup log `Scheduler started (Runs daily
  at 03:00)` is also false.
- **`/fast-search` blocks the event loop.** It's `async def` but downloads and
  runs TensorFlow synchronously; while it runs, `/health` doesn't answer. It also
  checks for an empty index before the API key, returns 400 (not 401) for a
  wrong key, and its error text mentions a nonexistent `/sync-db`. Unused today.
- **Unauthenticated `/list-faces` and `/docs`** (security-checklist item 6): fine
  only while python-ai has no public port.
- **`.env.example` in the service folder is never loaded**, and its defaults are
  stale (`DB_USER=root`). `main.py`'s own defaults (`DB_USER=keycloak`,
  `DB_PORT=5433`) don't match the dev stack either.
- **Native runs write next to `main.py`**: `fbi_vectors.pkl.noface.json` is not
  in `.gitignore` (only `fbi_vectors.pkl` and `.tmp` are); `sync-reports/*.log`
  is covered by the global `*.log` rule.
- **Pickle trust.** Never load an index file from an untrusted source:
  unpickling can run code.
- **Memory.** TensorFlow idles around 650 MiB, peaks ~850 MiB during a sync
  (measured, `docker-compose.prod.yml` comment). Over `AI_MEMORY_LIMIT` the
  container is OOM-killed and the sync stops.
- **New DB connection per call.** Each `save_results_to_postgres` /
  `fetch_*` opens and closes a psycopg2 connection; fine at this volume.

### Already fixed (from git history)

| Problem | Fix |
|---|---|
| `RUN_SYNC_AT_STARTUP="False"` was truthy (`os.getenv` returns a string), so the sync ran at every start | `9d93100`: explicit parse of `1`/`true`/`yes` |
| Double `basic_ack` on the success path (channel error) | `9d93100` |
| Reply queue hard-coded instead of `RABBIT_QUEUE_PUBLISH` | `9d93100` |
| `fast_search` printed the received and expected API keys | `9d93100` |
| Index committed to git; whole-DB sync including victims; 2.4 GiB peak during sync | `9d93100`: volume + `FACE_INDEX_PATH`, `SYNC_MAX_PERSONS`, classification filter, `IMAGE_MAX_SIDE`, `MALLOC_ARENA_MAX=2` (peak ~850 MiB) |
| Dev photo downloads hit `localhost` inside the container; curl_cffi took ~4 s to resolve Docker names (5 s timeout); one failed try aborted all retries | `9d93100`: `IMAGE_URL_REWRITE`, `system_resolve_options` (`CURLOPT_RESOLVE`), per-try `try/except` |
| Transient fbi.gov errors left persons without a vector | `6fa0252`: `SYNC_RETRY_DELAYS` |
| No way to see *why* images failed | `2eb33bb`: `SyncReport`, reasons in `download_image`, reports in `logs/sync-faces/` |

## 7. Troubleshooting

| Symptom | Likely causes | How to check | Fix |
|---|---|---|---|
| Container `unhealthy` for minutes | TensorFlow import (normal up to `start_period` 180 s); a sync is running | `scripts/dev-logs.sh python-ai`: `SYNC STARTED`/`Progress` lines | Wait; for a sync, wait for `SYNC FINISHED` |
| Container restarts during a sync | OOM kill | `docker inspect <container> --format '{{.State.OOMKilled}}'`, `docker stats` | Raise `AI_MEMORY_LIMIT`, lower `SYNC_BATCH_SIZE`/`IMAGE_MAX_SIDE` |
| `RabbitMQ Connection Failed` forever | Wrong credentials (user created only on empty volume); native run on 15674 | Broker logs; [Troubleshooting](../dev/troubleshooting.md#rabbitmq-connection-failed-retrying-in-5s) | Fix credentials ([messaging-rabbitmq.md](messaging-rabbitmq.md)); `DEV_RABBITMQ_AMQP_PORT=5672` for native |
| Report stays `Pending`, log `Failed to download image` | URL not reachable from the container; rewrite not applied | Log shows `(via http://nginx/...)` or not; `scripts/healthcheck.sh --dev` (`python-ai -> fisiere`) | Align `FILES_PUBLIC_URL` with `PUBLIC_URL` ([Troubleshooting](../dev/troubleshooting.md#analysis-never-finishes)) |
| Report stays `Pending`, log `DB Save Error` (UI may still say processed) | Schema drift | Error text names the column/table | Recipe 5.4 |
| `Worker Error: 'message'` | Message published without MassTransit envelope (e.g. by hand) | Log line | Wrap the payload in `{"message": {...}}` |
| `Worker Error` with `shapes ... not aligned` | Index built with another model | `python -c` load pickle, `len(embedding)` | `sync-faces.sh --full` after the model change |
| Always `Matches found: 0` | Empty/unrelated index; photo without detectable face | `/index-status` (`indexed`), startup log `Indexul facial e gol` | `scripts/sync-faces.sh --dev --full`; test with a `/list-faces` URL |
| Unexpected matches on non-face photos | `enforce_detection=False` | Check the photo; confidence near 60% | Lower threshold, or skip when no face (see roadmap) |
| `/index-status` → 503 | DB unreachable / wrong `DB_*` | Log `DB Connection Error` | Fix env |
| `index-status`: `missing > 0` after a sync | FBI removed posters (HTML instead of image), timeouts | Latest `logs/sync-faces/*.log`, `DESCARCARE_ESUATA` reasons | See `HANDOFF-face-sync-status.md`; rerun later |
| `sync-faces.sh`: `"WantedImages" e goala` | FBI import not finished | Backend log `Nu mai sunt date. Sincronizare completă.` | Wait, rerun |
| `sync-faces.sh` warns `nicio persoana nu corespunde` | Persons imported before `PosterClassification` existed | `/index-status` → `persons_unclassified` | `SCRAPER_RUN_AT_STARTUP=always`, restart backend, then sync |
| Traceback with `SchedulerNotRunningError` when stopping | Known pitfall (section 6) | Shutdown log | Harmless; guard with `if scheduler.running:` |

## 8. Improvement roadmap

Effort: S = hours, M = a day or two, L = several days.

| # | Item | Why | Effort | Where to start |
|---|---|---|---|---|
| 1 | Mark failed reports and publish `success: false` | Reports stuck `Pending`; DB errors reported as success | M | Recipe 5.5; `process_rabbitmq_message`, `save_results_to_postgres` |
| 2 | Pause the consumer during a sync | Reports analysed against a half-built index | S | `lifespan`: start `worker_thread` after `run_sync_job()` (or skip messages while a `sync_running` flag is set) |
| 3 | Configurable threshold + single matching function | Duplicated logic in two places, literal `0.40` | S | Extract `match(target_emb)` used by `fast_search` and the consumer; `MATCH_THRESHOLD` env |
| 4 | Index only persons still wanted (`Status = 'na'`) | 34/100 persons fail because posters were removed | S | `HANDOFF-face-sync-status.md`, `fetch_images_from_postgres` |
| 5 | Skip report photos without a face | Whole-image embeddings cause noise | S | `get_embedding`: `enforce_detection=True`, catch `ValueError` → 0 matches (or a "no face" result) |
| 6 | Slim the image (~5.1 → ~3.9 GB) | Faster push to the VPS | M | TODO.md section 2 |
| 7 | Remove dead code | Less confusion | S | APScheduler import/scheduler, `/fast-search` (if the backend client goes too), Flask/gunicorn/retina-face/mtcnn in `requirements.txt`, the service `.env.example` |
| 8 | Automated tests | Zero tests; matching and selection are pure functions | M | `pytest` for `find_cosine_distance`, `select_sync_units`, `env_int`, `rewrite_image_url`; mock DeepFace |
| 9 | Split `main.py` into modules | 700+ lines, globals everywhere | M | `config.py`, `index.py` (sync), `matching.py`, `consumer.py`, `api.py` |
| 10 | Idempotent result writes | Redelivery after a crash inserts duplicate matches | S | `DELETE FROM "PersonMatchResults" WHERE "LocationWantedPersonId" = %s` in the same transaction before the INSERT |
| 11 | Structured logging | `print` everywhere, no levels | S | `logging` module with level from env |
| 12 | Vector search at scale | Linear scan is O(n) | L | Only if the index grows a lot: numpy matrix (one `matmul` for all), or pgvector in Postgres |
| 13 | Auth on `/list-faces`, `/docs` (security #6) | Defence in depth | S | Same header check; `FastAPI(docs_url=None)` in prod |

## 9. Exercises

1. **Measure your own threshold.** Take 3 indexed FBI images and 3 other photos
   of the same persons (if available) plus 5 unrelated faces. Call `/fast-search`
   for each and write down the confidences.
   *Hints:* temporarily return all distances (not just `< 0.40`) from a copy of
   `fast_search`; where does the gap between "same" and "different" lie?
2. **Prove the sync/consumer race.** Run `scripts/sync-faces.sh --dev --full`
   and, while it's running, report a sighting with a `/list-faces` photo.
   *Hints:* watch for `Received job` in the logs before `SYNC FINISHED`; check
   `"PersonMatchResults"` for that report. Then implement roadmap item 2.
3. **Make failures visible.** Implement recipe 5.5 for the download-failure
   path only, and test it with a report whose `fileUrl` points to a missing file.
   *Hints:* you can send the command without the UI: publish an envelope on
   `face-analysis-queue` from the RabbitMQ console; the report id must exist.
4. **Unit-test the selection.** Write a `pytest` test for `select_sync_units`
   with `SYNC_MAX_PERSONS` = 2 and = 0.
   *Hints:* the value is read at import time; use `monkeypatch.setattr(main, "SYNC_MAX_PERSONS", 2)`.
   Importing `main` loads TensorFlow; consider moving pure functions to a module first.
5. **Inspect the index.** Load `fbi_vectors.pkl` in a Python REPL (copied out of
   the volume) and find the two most similar *different* persons.
   *Hints:* `np.array([e["embedding"] for e in db])`, normalise rows, one matrix
   product gives all cosine similarities.
