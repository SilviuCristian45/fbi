# File API (`fbi-media-service/`) and object storage (`minio`)

A tiny upload service plus the S3-compatible store behind it. The browser
uploads a sighting photo to `POST /upload`; the file API writes it to a public
bucket and returns a URL served by nginx under `/files/`. That URL is what the
backend stores and what python-ai downloads for face analysis.

## 1. What it does and where it sits

- `fbi-media-service` is a single-file **.NET 10 minimal API** (`Program.cs`):
  `POST /upload` (multipart, header `X-Api-Key`) and `GET /health`.
- On upload it creates the bucket on first use (with a public-read policy),
  stores the file as `<guid><original extension>` and returns
  `{ "url": "<Minio:PublicUrl>/<bucket>/<guid>.<ext>" }`.
- Storage is the compose service **`minio`**, running **Silo**
  (`pgsty/silo`), a community fork of MinIO with the same `MINIO_*` variables,
  data format, S3 API and the `mcli` client
  ([why Silo](../architecture.md#why-silo-instead-of-miniominio)).
- Nobody downloads files through the file API. Reads go
  browser/python-ai → nginx `/files/<bucket>/<object>` → `minio:9000/<bucket>/<object>`
  as anonymous S3 GETs, allowed by the bucket policy.

| Talks to | Direction | How |
|---|---|---|
| Browser (frontend) | in | `POST /upload` via nginx, `X-Api-Key: NEXT_PUBLIC_FILE_API_KEY` (= `API_KEY_SHARED`) |
| minio | out | AWS S3 SDK (`AmazonS3Client`, path-style) to `Minio:Url` (`http://minio:9000`) with the root user |
| Browser, python-ai | in (to minio, via nginx) | `GET /files/<bucket>/<object>`, anonymous, `GET`/`HEAD` only |
| Backend | none | The backend only stores the URL string it receives (`LocationWantedPersons.FileUrl`) |
| Backup scripts | out (to minio) | `mcli mirror` in a temporary container from the `minio` image |

```mermaid
flowchart LR
    browser([Browser]) -- "POST /upload + X-Api-Key" --> nginx
    nginx -- "/upload" --> fa[file-api :7005]
    fa -- "S3 PutObject (root creds)" --> s3[(minio :9000<br/>bucket MINIO_BUCKET)]
    browser -- "GET /files/bucket/obj" --> nginx
    ai[python-ai] -- "GET photo URL (rewritten in dev)" --> nginx
    nginx -- "rewrite /files/x -> /x" --> s3
    browser -- "report-location {fileUrl}" --> be[backend]
```

## 2. File map

| Path | What it is |
|---|---|
| `fbi-media-service/Program.cs` | Everything: CORS, S3 client registration, API-key middleware, `/health`, `/upload`, `InsecureHttpClientFactory`. |
| `fbi-media-service/appsettings.json` | Defaults for a non-Docker run (`Minio:Url` = `https://localhost:9000`, dev key). Compose overrides all of them. |
| `fbi-media-service/Fbi.MediaService.csproj` | `net10.0`, one package: `AWSSDK.S3`. |
| `fbi-media-service/Properties/launchSettings.json` | `dotnet run` profiles (port 5229), effectively ignored: see section 6. |
| `fbi-media-service/Dockerfile` | SDK 10 build → `aspnet:10.0` runtime + `curl` for the healthcheck. |
| `docker-compose.yaml` | `minio` (Silo image, `minio_data` volume, healthcheck `silo healthcheck ready`) and `file-api` (env, healthcheck on `/health`). |
| `docker-compose.dev.yml` | `file-api` `Minio__PublicUrl=${FILES_PUBLIC_URL}`, debug ports 17005 (file API), 19000/19001 (S3 API / console). |
| `docker-compose.prod.yml` | `file-api` `Minio__PublicUrl=https://${DOMAIN}/files`; minio console on `127.0.0.1:19001` only. |
| `nginx/templates/{dev,prod}/default.conf.template` | `location /upload` (`client_max_body_size ${UPLOAD_MAX_SIZE}`), `location /files/` (rewrite + `$files_disposition` map). |
| `nginx/snippets/files-security.conf` | `nosniff`, `Content-Disposition`, sandbox CSP for `/files/`. |
| `scripts/backup.sh`, `scripts/restore.sh` | Bucket mirror + anonymous policy via `mcli`. |

Where each concept lives:

| Concept | File | Symbol |
|---|---|---|
| S3 client config (endpoint, path-style, HTTP vs HTTPS) | `Program.cs` | `AddSingleton<IAmazonS3>` factory |
| API key check | `Program.cs` | inline `app.Use(...)` middleware (`X-Api-Key` vs `config["ApiKey"]`) |
| Upload endpoint | `Program.cs` | `app.MapPost("/upload", ...)` |
| Bucket auto-create + public policy | `Program.cs` | `ListBucketsAsync` → `PutBucketAsync` → `PutBucketPolicyAsync` |
| Object key | `Program.cs` | `fileName = $"{Guid.NewGuid()}{Path.GetExtension(file.FileName)}"` |
| Returned URL | `Program.cs` | `publicBaseUrl` (`Minio:PublicUrl` → `Minio:Url` → `http://localhost:9000`) |
| Listening port | `Program.cs` | `app.Run($"http://*:{appPort}")` (`AppPort`, default 7005) |
| `/files/` → bucket | nginx templates | `rewrite ^/files/(.*)$ /$1 break;` + `proxy_pass $upstream_minio` |
| Inline vs download | nginx templates | `map $upstream_http_content_type $files_disposition` |
| Upload size limit (proxy) | nginx templates | `client_max_body_size ${UPLOAD_MAX_SIZE}` in `location /upload` |
| Frontend caller | `fbi-frontend/src/lib/api-client.ts` | `uploadFile` |
| python-ai download | `face-recog-microservice/main.py` | `load_image_from_url`, `rewrite_image_url` (`IMAGE_URL_REWRITE`) |

Configuration (compose env → .NET key; `__` = `:`):

| Env in compose | .NET key | Source |
|---|---|---|
| `Minio__Url` | `Minio:Url` | fixed `http://minio:9000` |
| `Minio__AccessKey` / `Minio__SecretKey` | `Minio:AccessKey` / `SecretKey` | `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` |
| `Minio__Bucketname` | `Minio:Bucketname` (keys are case-insensitive, so `BucketName` in `appsettings.json` is the same key) | `MINIO_BUCKET` |
| `Minio__PublicUrl` | `Minio:PublicUrl` | dev `FILES_PUBLIC_URL`, prod `https://${DOMAIN}/files` |
| `ApiKey` | `ApiKey` | `API_KEY_SHARED` |
| `AppPort` | `AppPort` | `"7005"` |

Full variable reference: [Environment variables → MinIO](../dev/environment.md#minio-silo)
and [Keys between services](../dev/environment.md#keys-between-services).

## 3. Concepts to know

### Minimal API for an Express developer

| .NET minimal API | Express analogy |
|---|---|
| `var builder = WebApplication.CreateBuilder(args)` | `const app = express()` + config loading (`appsettings.json` + env vars) |
| `builder.Services.AddSingleton<IAmazonS3>(sp => ...)` | A module-level singleton, but injected by type into handlers |
| `app.Use(async (context, next) => { ... await next(); })` | `app.use((req, res, next) => ...)` |
| `app.MapPost("/upload", async (IFormFile file, IAmazonS3 s3, IConfiguration config) => ...)` | `app.post("/upload", upload.single("file"), handler)`; parameters are bound by type: `IFormFile` from the multipart form, the others from DI |
| `Results.Ok(new { Url = ... })` | `res.json({ url })` (JSON is camelCase by default, hence `url`) |
| `Results.Problem(...)` | `res.status(500).json({...})` in RFC 7807 "problem details" shape |
| `.DisableAntiforgery()` | Turning off CSRF middleware for this route (form binding in .NET 8+ otherwise requires an antiforgery token) |
| `app.Run("http://*:7005")` | `app.listen(7005)` |

Docs: [Minimal APIs overview](https://learn.microsoft.com/aspnet/core/fundamentals/minimal-apis),
[File uploads in ASP.NET Core](https://learn.microsoft.com/aspnet/core/mvc/models/file-uploads),
[Kestrel limits](https://learn.microsoft.com/aspnet/core/fundamentals/servers/kestrel/options).

### S3 vocabulary (MinIO/Silo speak S3)

| Term | Meaning here |
|---|---|
| Bucket | Top-level container: `MINIO_BUCKET` (default `fbi-evidence`). |
| Object / key | A file and its name inside the bucket: `<guid>.jpg`. Keys may contain `/` ("prefixes" act like folders). |
| Path-style | URL form `http://host/<bucket>/<key>` (`ForcePathStyle = true`). Required for MinIO; it is also why nginx can map `/files/<bucket>/<key>` straight through. |
| Bucket policy | JSON IAM-style policy. Here: `s3:GetObject` for `Principal: *` on `arn:aws:s3:::<bucket>/*`, i.e. anyone can read an object if they know its key, but cannot list the bucket. |
| Canned ACL `PublicRead` | Set on each upload as well; redundant with the policy (MinIO relies on policies). |
| `TransferUtility` | SDK helper that streams uploads (multipart for large files). |

Docs: [AWS SDK for .NET](https://docs.aws.amazon.com/sdk-for-net/), Amazon S3
User Guide sections "Bucket policies" and "Uploading objects". For `mcli`:
the MinIO Client (`mc`) reference; `mcli` is the same tool under another name.

### Security model (as it is today)

| Layer | Protection | Gap |
|---|---|---|
| `POST /upload` | Shared static key in `X-Api-Key` | The key is in the browser bundle: anyone can upload anything ([security #1](../prod/security-checklist.md#1-upload-api-key-is-public-next_public_file_api_key--pending)) |
| File type / size | Frontend accepts `image/*`; nginx `UPLOAD_MAX_SIZE` (20m) | The API accepts any type and keeps the client's extension |
| Reads | GUID keys, no listing, nginx `nosniff` + sandbox CSP + `attachment` for non-images | Objects are public forever once the URL is known |
| S3 credentials | Root user, internal network only | No least-privilege user for the file API |
| `fileUrl` sent to the backend | None | Any URL is accepted and later fetched by python-ai (section 6) |

`files-security.conf` details: `X-Content-Type-Options: nosniff`, a
`Content-Disposition` from `$files_disposition` (empty = inline for `image/*`
except SVG, `attachment` for everything else), and
`Content-Security-Policy: sandbox; default-src 'none'; ...` so an HTML/SVG
opened directly runs without scripts. `add_header` in a `location` cancels
inherited headers, which is why the prod `/files/` block repeats HSTS.

### URLs: public vs internal

- The stored URL is **public**: dev `http://localhost:8088/files/<bucket>/<key>`,
  prod `https://<DOMAIN>/files/<bucket>/<key>`.
- python-ai downloads that same URL from inside Docker. In dev `localhost`
  would be its own container, so the dev overlay sets
  `IMAGE_URL_REWRITE="${PUBLIC_URL}=>http://nginx"`; in prod nginx has a network
  alias equal to `DOMAIN`, so the URL resolves internally. See
  [How the dev URLs work](../dev/local-setup.md#how-the-dev-urls-work) and
  [face-recognition.md](face-recognition.md).
- URLs are stored in full in the DB, so a domain change needs a SQL rewrite
  ([Restoring onto a different domain](../prod/backup-restore.md#restoring-onto-a-different-domain)).

## 4. Run and debug it yourself

### In Docker (default)

```bash
scripts/dev-up.sh file-api            # rebuild + restart
scripts/dev-logs.sh file-api
curl http://localhost:17005/health    # direct (DEV_FILE_API_PORT) -> "ok"
```

Upload test (from the repo root, Git Bash; key = `API_KEY_SHARED` in `.env`):

```bash
curl -s -X POST http://localhost:8088/upload \
  -H "X-Api-Key: dev_shared_upload_key" -F "file=@face.jpg"
# -> {"url":"http://localhost:8088/files/fbi-evidence/<guid>.jpg"}
curl -sI "http://localhost:8088/files/fbi-evidence/<guid>.jpg"   # 200, image/jpeg, nosniff
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:8088/upload -F "file=@face.jpg"  # 401
```

MinIO console (dev): http://localhost:19001, log in with `MINIO_ROOT_USER` /
`MINIO_ROOT_PASSWORD`. S3 API: `http://localhost:19000`.

### `mcli` (inspect the bucket)

`mcli` ships in the Silo image. Run it inside the `minio` container (dev
compose command from CLAUDE.md; define an alias to save typing):

```bash
alias dcd='docker compose -f docker-compose.yaml -f docker-compose.build.yml -f docker-compose.dev.yml --env-file .env'
dcd exec minio sh -c 'mcli alias set local http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null &&
  mcli ls local/$MINIO_BUCKET | tail -5 &&
  mcli du local/$MINIO_BUCKET &&
  mcli anonymous get-json local/$MINIO_BUCKET'
dcd exec minio sh -c 'mcli alias set local http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null &&
  mcli stat local/$MINIO_BUCKET/<guid>.jpg'     # shows the stored Content-Type
```

Prod: same through `dc exec minio ...` on the VPS
([Admin consoles → MinIO](../prod/admin-consoles.md#minio-silo-console)).

### Without Docker (to use a debugger)

Follow [Local setup → File API](../dev/local-setup.md#file-api-fbi-media-service):
keep `minio` in Docker, set `Minio__Url=http://localhost:19000` and the other
`Minio__*` / `ApiKey` / `AppPort` env vars, `dotnet run` (needs the **.NET 10
SDK**; the backend uses .NET 9). Stop the `file-api` container first if you use
port 7005, or set `AppPort=7006` and point `NEXT_PUBLIC_FILE_API` in the
frontend's `.env.local` at it.

Without `Minio__Url`, `appsettings.json` points at `https://localhost:9000`
and the code switches to `InsecureHttpClientFactory` (TLS not validated).

### Attach a debugger

- **Rider / Visual Studio**: open `Fbi.MediaService.csproj`, env vars in the run
  configuration, Debug. Breakpoints: the middleware lambda, the `MapPost`
  handler (`ListBucketsAsync`, `UploadAsync`).
- **VS Code**: C# Dev Kit, "Run and Debug" → C#; no committed `launch.json`.
- **In the container**: not set up (runtime image only).

### Logs

stdout only, plain `Console.WriteLine`: `[MinIO] HTTP detectat pe ...` (client
config, logged on first use of the S3 client), `Bucket '<name>' creat.` and
`Policy PUBLIC aplicat pe bucket-ul <name>` (first upload),
`Media Microservice running on port 7005` (hard-coded text, even if `AppPort`
differs). Failed uploads are **not logged**: the error only goes back to the
client as a 500 problem body starting with `EROARE MINIO:`. Use devtools or
`curl` to see it. minio logs: `scripts/dev-logs.sh minio`.

### Check that it works

`scripts/healthcheck.sh --dev` checks container health and that python-ai can
reach `FILES_PUBLIC_URL` (`python-ai -> fisiere`). Then the `curl` upload
above, then a sighting with a photo in the UI
([Testing face recognition](../dev/testing-face-recognition.md#through-the-api-curl)).

## 5. Recipes

### 5.1 Restrict allowed types and the size limit

Today: any type, size limited by nginx (`UPLOAD_MAX_SIZE`, default `20m`) and
Kestrel's default request body limit (about 30 MB).

1. Whitelist in the `MapPost("/upload")` handler, before touching S3:
   ```csharp
   var allowed = new Dictionary<string, string> {
       [".jpg"] = "image/jpeg", [".jpeg"] = "image/jpeg",
       [".png"] = "image/png",  [".webp"] = "image/webp" };
   var ext = Path.GetExtension(file.FileName).ToLowerInvariant();
   if (!allowed.TryGetValue(ext, out var contentType))
       return Results.BadRequest("Only JPG, PNG or WebP images.");
   ```
   Better: sniff the first bytes (JPEG `FF D8 FF`, PNG `89 50 4E 47`) instead
   of trusting the name or `file.ContentType`.
2. Set `ContentType = contentType` on `TransferUtilityUploadRequest`, so nginx's
   `$files_disposition` map sees the right type.
3. Size: `if (file.Length > 10 * 1024 * 1024) return Results.BadRequest(...)`,
   and/or `builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = 10_000_000)`.
4. Keep nginx consistent: `UPLOAD_MAX_SIZE` in `.env` / `.env.prod` (nginx
   rejects first, with a 413 HTML page).
5. Frontend: `MapModal.handleDrop` / `handleFileSelect` check `image/*`; add a
   size check and the same list (the hint text says "JPG, PNG or GIF"). Keep the
   list readable by python-ai (`cv2.imdecode` in `load_image_from_url`; GIF
   decoding depends on the OpenCV version installed, unverified).
6. `scripts/dev-up.sh file-api frontend nginx`, test with the `curl` calls in
   section 4 using a `.txt` and a large file.

### 5.2 New bucket or key prefix

**Prefix** (e.g. `sightings/2026/11/<guid>.jpg`):

1. Change `fileName` in the handler; S3 keys may contain `/`.
2. Nothing else: the nginx rewrite passes the whole path through, and the
   policy covers `<bucket>/*`.

**Another bucket** (e.g. `MINIO_BUCKET=fbi-evidence-v2`):

1. Change `MINIO_BUCKET` in `.env` / `.env.prod`; recreate `file-api`
   (`scripts/dev-up.sh file-api` / `prod-deploy.sh`).
2. The first upload creates the bucket and its read policy automatically.
3. Old rows keep pointing at the old bucket, which still serves them, but
   `backup.sh` mirrors **only** `MINIO_BUCKET`: copy the old objects over
   (`mcli mirror local/old local/new`) and rewrite `FileUrl` with SQL
   (pattern in [backup-restore](../prod/backup-restore.md#restoring-onto-a-different-domain)).
4. A bucket created by hand in the console has **no** policy: the file API
   skips policy setup when the bucket already exists, so `/files/` returns 403.
   Set it with `mcli anonymous set-json` (see `restore.sh` for the JSON);
   avoid `mcli anonymous set download`, which also allows listing.

### 5.3 Change the public URL or domain

1. Dev: `FILES_PUBLIC_URL` and `PUBLIC_URL` must use the same host/port as
   `DEV_HTTP_PORT` ([Values that must match](../dev/environment.md#values-that-must-match)).
   Prod: derived from `DOMAIN` (`https://${DOMAIN}/files`), nothing to set.
2. Recreate `file-api` (env only, no rebuild). Rebuild the frontend too if
   `PUBLIC_URL`/`DOMAIN` changed (`NEXT_PUBLIC_FILE_API` is baked).
3. Rewrite existing `"LocationWantedPersons"."FileUrl"` rows with SQL
   ([Restoring onto a different domain](../prod/backup-restore.md#restoring-onto-a-different-domain)).
4. Dev only: `IMAGE_URL_REWRITE` follows `PUBLIC_URL` automatically
   (`docker-compose.dev.yml`); old rows with another prefix won't be rewritten
   and python-ai can't download them.
5. Changing the `/files/` path itself means editing both nginx templates, the
   two `Minio__PublicUrl` values and `FILES_PUBLIC_URL`
   ([nginx-and-tls.md](nginx-and-tls.md)).

### 5.4 Rotate the upload API key

1. New random value in `API_KEY_SHARED` (`.env` or the PC's and the VPS's
   `.env.prod`; they must be the same file content).
2. Dev: `scripts/dev-up.sh file-api frontend` (file API reads env; frontend
   bakes the key).
3. Prod: `scripts/release-build.sh` (new frontend image with the new key) →
   `scripts/release-push.sh <user@vps>`; `prod-deploy` recreates `file-api` with
   the new env in the same run.
4. Open browser tabs keep the old bundle and get 403 on upload until reloaded.
5. Remember it doesn't make the key secret: anyone can read the new one from
   the bundle. Real fix: 5.6.

### 5.5 Inspect and clean the bucket with `mcli`

Inside the `minio` container (alias set as in section 4):

```bash
mcli du local/$MINIO_BUCKET                                  # total size
mcli ls --recursive local/$MINIO_BUCKET | wc -l              # object count
mcli find local/$MINIO_BUCKET --name "*.html"                # non-images someone uploaded
mcli rm --recursive --force --older-than 180d local/$MINIO_BUCKET   # age-based cleanup
```

Before deleting, find which objects are still referenced:

```sql
SELECT "FileUrl" FROM "LocationWantedPersons" WHERE "FileUrl" <> '';
```

Deleting a referenced object leaves a broken photo in the sightings list and
in `/reports`. Take a backup first (`scripts/backup.sh --dev`). Orphans
(uploaded, never reported) are expected: the upload happens before
`report-location`, and any failure in between leaves the object behind.

### 5.6 Move uploads behind authentication (security #1)

Options, from least to most change:

| Option | How | Trade-offs |
|---|---|---|
| nginx `auth_request` | In `location /upload`: `auth_request /_auth;` with an internal location proxying to a new backend endpoint (e.g. `GET /api/Auth/check`, `[Authorize]`, returns 204). The frontend sends `Authorization: Bearer` to `/upload`. | No file API code change; the static key can stay as defence in depth or be removed. Check that the nginx image has the module (`nginx -V`, unverified for this image). |
| Backend proxy | New backend endpoint `POST /api/FbiWanted/upload` (`[Authorize]`, `IFormFile`), forwards to `http://file-api:7005/upload` with a **server-side** key via `HttpClient`. | The key never reaches the browser; extra hop; raise the backend's body limit. `/upload` can then be removed from nginx. |
| Backend writes S3 directly | Move the S3 code into the backend, drop the file API. | Fewer services; bigger refactor. |

For each: remove `NEXT_PUBLIC_FILE_API_KEY` from `docker-compose.build.yml`,
`Dockerfile` and `uploadFile`; add the type/size checks from 5.1; consider
tying `fileUrl` to the upload (store the object key server-side) so
`report-location` can't be given arbitrary URLs. Coordinate with
[frontend.md](frontend.md#8-improvement-roadmap) and
[backend.md roadmap item 7](backend.md#8-improvement-roadmap).

## 6. Pitfalls and couplings

- **Key equality.** `API_KEY_SHARED` → file API `ApiKey` (runtime env) and
  frontend `NEXT_PUBLIC_FILE_API_KEY` (build time). Changing it without
  rebuilding the frontend = 403 on every upload.
- **The key is public** ([security #1](../prod/security-checklist.md#1-upload-api-key-is-public-next_public_file_api_key--pending)).
  Treat `/upload` as an open endpoint when reasoning about abuse (storage
  exhaustion, free hosting).
- **The bucket must stay publicly readable.** The browser `<img>` and
  python-ai download photos anonymously through `/files/`. Making the bucket
  private breaks both (python-ai can't analyse, reports stay Pending).
- **Policy is set only on creation.** Existing bucket without a policy (created
  by hand, or restored with `--skip-minio` then re-created) → 403 on `/files/`.
- **Backups cover one bucket**: only `MINIO_BUCKET` is mirrored, plus
  `policy.json`. Restores re-apply that policy or a read-only default.
- **Stored URLs are absolute.** Domain, port or bucket changes need a DB
  rewrite; dev and prod URLs are not interchangeable.
- **Port settings that don't apply.** `app.Run($"http://*:{appPort}")`
  overrides `ASPNETCORE_URLS` from the Dockerfile and `applicationUrl` (5229)
  from `launchSettings.json`; only `AppPort` matters. `config["Port"]` in the
  handler is read but never used.
- **Two SDK generations.** File API is .NET 10 (`net10.0`), the backend .NET 9:
  install both SDKs to build natively.
- **No least privilege.** The file API uses the MinIO root credentials; a
  compromise of the container is a compromise of all storage.
- **TLS bypass.** With an `https` `Minio:Url`, `InsecureHttpClientFactory`
  disables certificate validation. Compose uses `http://minio:9000`, so it's
  only hit by native runs with the `appsettings.json` default.
- **Errors leak internals.** `Results.Problem($"EROARE MINIO: {ex.Message} ...")`
  returns S3 exception text to the browser.
- **CORS `AllowAll`** on the file API. Harmless today (uploads go through the
  same origin and the key is public anyway), but remember it when adding real
  auth.
- **`location /upload` is a prefix match** in nginx (`/uploads`, `/upload-x` also
  reach the file API); the middleware checks `StartsWithSegments("/upload")`.
- **Content-Type of stored objects** is not set explicitly by the code. Whether
  the SDK infers it from the key's extension is **unverified**; check a real
  object with `mcli stat`. It matters because nginx decides inline vs
  `attachment` from the upstream `Content-Type`.

### Known bugs (not fixed)

| Bug | Where | Effect |
|---|---|---|
| `fileUrl` is not validated, so python-ai fetches any URL (SSRF) | `fbi-backend/models/ReportLocationRequest.cs` `FileUrl` (no rule), sent as `ImageUrl` by `reportLocation`; fetched by `load_image_from_url` in `face-recog-microservice/main.py` | Any logged-in user can call `report-location` with `fileUrl` = an internal address (`http://keycloak:8080/...`, `http://minio:9000/...`, any host); python-ai GETs it from inside the Docker network (5 attempts each). The URL is also rendered as `<img src>`/link in every viewer's sightings list. Fix: accept only URLs starting with `Minio:PublicUrl`/`FILES_PUBLIC_URL` (or store the object key instead of a URL). |
| Bucket creation race on first uploads | `Program.cs` upload handler: `ListBucketsAsync` then `PutBucketAsync` with no handling of "already exists" | Two concurrent first uploads both see "no bucket"; the second `PutBucketAsync` should fail with an "already owned" S3 error (exact error unverified) and that upload returns 500. It also costs a `ListBuckets` call on every upload. Fix: create the bucket (and policy) once at startup, idempotently. |

Already fixed (from git history):

| Problem | Fix |
|---|---|
| No healthcheck; compose couldn't wait for the file API | `71aeb3c`: `GET /health`, `curl` in the image |
| Files served without hardening, URLs on `host.docker.internal` | `e244451`: `/files/` via nginx with `files-security.conf`, `Minio__PublicUrl` per overlay, Silo instead of `minio/minio` |

## 7. Troubleshooting

| Symptom | Likely causes | How to check | Fix |
|---|---|---|---|
| Upload 401 `API Key missing` | Header not sent (frontend built without `NEXT_PUBLIC_FILE_API_KEY`) | Devtools request headers | Rebuild frontend ([Upload returns 401/403](../dev/troubleshooting.md#upload-returns-401403)) |
| Upload 403 `Invalid API Key` | Key ≠ `API_KEY_SHARED` (rotation, stale bundle) | Compare header with `.env` | Rebuild frontend / reload the tab |
| Upload 413 | Larger than `UPLOAD_MAX_SIZE` or Kestrel's ~30 MB | Response from nginx (HTML) vs file API | [Upload fails with 413](../dev/troubleshooting.md#upload-fails-with-413); see 5.1 |
| Upload 500 `EROARE MINIO: ...` | minio down, wrong credentials, bucket race | Response body; `scripts/dev-logs.sh minio` | Fix creds (`MINIO_ROOT_*`), retry |
| Upload 502 | file-api container down/restarting | `docker compose ps`, `curl :17005/health` | `scripts/dev-up.sh file-api`; logs |
| `file-api` never healthy | minio unhealthy (password < 8 chars), crash at startup | `scripts/dev-logs.sh minio file-api` | `MINIO_ROOT_PASSWORD` ≥ 8 chars |
| Photo URL 403 | Bucket has no anonymous read policy | `mcli anonymous get-json local/$MINIO_BUCKET` | `mcli anonymous set-json` (5.2) |
| Photo URL 404 | Object deleted; wrong bucket in URL; restored without bucket | `mcli stat` on the key | Restore from backup; fix URL |
| Photo URL points to wrong host/port | `FILES_PUBLIC_URL` ≠ `PUBLIC_URL` port; old domain in DB | Inspect `FileUrl` | [Photo URL doesn't load](../dev/troubleshooting.md#photo-url-doesnt-load-in-the-browser) |
| Photo downloads instead of displaying | Stored `Content-Type` isn't `image/*` (or is SVG) | `curl -I` on the URL, `mcli stat` | Set `ContentType` on upload (5.1) |
| Reports stay Pending, upload OK | python-ai can't download the URL (`IMAGE_URL_REWRITE`, DNS alias) | `scripts/healthcheck.sh --dev` (`python-ai -> fisiere`); python-ai logs `load_image_from_url` | [face-recognition.md](face-recognition.md), [Analysis never finishes](../dev/troubleshooting.md#analysis-never-finishes) |
| Native run: SSL / connection errors | `Minio:Url` default `https://localhost:9000` | Startup line `[MinIO] HTTPS detectat` | `Minio__Url=http://localhost:19000` |

## 8. Improvement roadmap

Ordered by value / effort. Effort: S = hours, M = a day or two, L = several days.

| # | Item | Why | Effort | Where to start |
|---|---|---|---|---|
| 1 | Validate `fileUrl` against the public files prefix | SSRF via python-ai, arbitrary images in feeds | S | `ReportLocationRequest` (FluentValidation rule or check in `reportLocation`); config `Files:PublicUrl` in backend env |
| 2 | Type, content and size whitelist (5.1) | Any file type is stored and served publicly | S | `MapPost("/upload")` |
| 3 | Uploads behind auth (security #1, 5.6) | Public upload key | M–L | nginx `auth_request` first; backend proxy later |
| 4 | Bucket + policy at startup | Race, extra `ListBuckets` per upload, manual buckets without policy | S | Move the create/policy block into a startup step after `builder.Build()`; use `PutBucketPolicyAsync` unconditionally |
| 5 | Least-privilege S3 user | Root creds in an internet-facing service | S–M | `mcli admin user add` + a policy allowing `s3:PutObject` on the bucket; new env `FILE_API_S3_USER/PASSWORD` |
| 6 | Structured logging + no exception text to clients | Failed uploads are invisible in logs; internals leak | S | `ILogger<Program>` in the handler; return a generic `Results.Problem("Upload failed")` |
| 7 | Constant-time key comparison | Timing side channel (minor while the key is public) | S | `CryptographicOperations.FixedTimeEquals` on the UTF-8 bytes |
| 8 | Orphan and retention cleanup | Unreferenced and old evidence accumulates | M | Scheduled job comparing `mcli ls` with `FileUrl`, or a bucket lifecycle rule (`mcli ilm`) |
| 9 | Strip EXIF / downscale on upload | Photos leak GPS and device data publicly; large files | M | An image library in the file API (e.g. ImageSharp, check license) or do it in python-ai's copy only |
| 10 | Remove dead config | Confusion | S | `config["Port"]`, `launchSettings.json` URLs, `InsecureHttpClientFactory` if HTTPS MinIO is never used, `appsettings.json` secrets (security #5) |
| 11 | Tests | None | M | `WebApplicationFactory` + a MinIO/Silo Testcontainer: 401/403/200 paths, URL format |

## 9. Exercises

1. **Trace one upload.** Upload a photo in the UI and find it in three places:
   the browser's network tab, the bucket (`mcli ls`), and the DB row.
   *Hints:* which request carries `X-Api-Key`, which one carries the URL?
   Which table/column holds it? What does `mcli stat` say about its
   `Content-Type`?
2. **Implement the whitelist (roadmap 2).** Reject non-images and files over
   5 MB with a 400 and an English message, and set the content type.
   *Hints:* recipe 5.1; test with `curl -F "file=@notes.txt"`; how does the
   frontend currently show a 400 from `uploadFile`?
3. **Break and repair the policy.** In the dev console, remove the bucket's
   anonymous access, observe what breaks (UI photos, python-ai), and restore it
   with `mcli` without allowing listing.
   *Hints:* compare `mcli anonymous set download` with `set-json` using the
   JSON from `restore.sh`; check listing with `curl http://localhost:8088/files/fbi-evidence/`.
4. **Close the SSRF (roadmap 1).** Make `report-location` reject any `fileUrl`
   that isn't empty and doesn't start with the configured public files URL.
   *Hints:* the backend doesn't know `FILES_PUBLIC_URL` today: add it to the
   backend `environment:` in `docker-compose.yaml` (dev and prod values
   differ, like `Minio__PublicUrl`); empty string must stay valid (reports
   without a photo).
5. **Startup bucket init (roadmap 4).** Move bucket creation out of the
   request path and make it idempotent.
   *Hints:* minimal API code after `builder.Build()` can resolve
   `app.Services.GetRequiredService<IAmazonS3>()`; what happens if minio isn't
   ready yet (compose `depends_on: service_healthy` helps, native runs don't)?
