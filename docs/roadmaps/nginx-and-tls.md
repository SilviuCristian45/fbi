# Nginx and TLS (`nginx/` + `certbot`)

The single entry point of the stack: one origin for the browser, routing to
the four app services and the S3 storage, TLS termination in prod, and
Let's Encrypt certificates that renew themselves.

## 1. What it does and where it sits

- Gives the browser **one origin** (`http://localhost:8088` in dev,
  `https://<DOMAIN>` in prod), so there is no CORS between frontend, API,
  uploads and files.
- Routes by path prefix to `frontend`, `backend` (REST + SignalR WebSocket),
  `file-api`, `minio` (public files) and, in prod only, `keycloak`.
- Terminates TLS in prod (port 443), redirects port 80 to HTTPS and serves the
  ACME challenge on port 80 for certbot.
- Hardens `/files/` (user uploads): GET/HEAD only, `nosniff`, sandbox CSP,
  downloads instead of inline rendering for anything that isn't a raster image.
- Resolves service names through Docker DNS at request time, so recreated
  containers don't cause lasting 502s.

| Talks to | Direction | How |
|---|---|---|
| Browser | in | HTTP `:80` (dev: host `127.0.0.1:${DEV_HTTP_PORT}`), prod HTTPS `:443` + HTTP `:80` (redirect / ACME) |
| python-ai | in | downloads report photos from `/files/` (prod: via the `DOMAIN` network alias; dev: via `IMAGE_URL_REWRITE` → `http://nginx`) |
| frontend | out | `http://frontend:3000` for `/` |
| backend | out | `http://backend:7002` for `/api/` and `/hubs/` (WebSocket upgrade) |
| file-api | out | `http://file-api:7005` for `/upload` |
| minio (Silo) | out | `http://minio:9000` for `/files/` (prefix stripped) |
| keycloak | out (prod) | `http://keycloak:8080` for `/realms/` and `/resources/` |
| Docker DNS | out | `resolver 127.0.0.11 valid=10s` |
| certbot | shared volumes | `letsencrypt` (certs, read-only for nginx) and `certbot_webroot` (challenge files) |

```mermaid
flowchart LR
    browser([Browser]) -- "80 / 443" --> nginx
    ai[python-ai] -- "GET /files/ (alias DOMAIN)" --> nginx
    nginx -- "/" --> fe[frontend:3000]
    nginx -- "/api/, /hubs/ (WS)" --> be[backend:7002]
    nginx -- "/upload" --> fa[file-api:7005]
    nginx -- "/files/ → /bucket/obj" --> s3[(minio:9000)]
    nginx -- "/realms/, /resources/ (prod)" --> kc[keycloak:8080]
    certbot[certbot] -. "letsencrypt + webroot volumes" .- nginx
```

## 2. File map

| Path | What it is |
|---|---|
| `nginx/Dockerfile` | Own image `fbi/nginx:<tag>`: `FROM nginx:1.30.6-alpine`, copies `snippets/` to `/etc/nginx/snippets/` and `reload-certs.sh` to `/docker-entrypoint.d/99-reload-certs.sh`. Templates are **not** in the image. |
| `nginx/.dockerignore` | Excludes `templates/` and `default.conf` from the build context. |
| `nginx/reload-certs.sh` | Entrypoint hook: background loop `sleep 21600; nginx -s reload` (every 6 h) so renewed certificates are picked up. |
| `nginx/templates/dev/default.conf.template` | Dev config: one HTTP server, no Keycloak routes. Mounted by `docker-compose.dev.yml`. |
| `nginx/templates/prod/default.conf.template` | Prod config: port 80 (health, ACME, redirect) + port 443 (TLS, all routes). Mounted by `docker-compose.prod.yml`. |
| `nginx/snippets/upstreams.conf` | `resolver 127.0.0.11 valid=10s ipv6=off; resolver_timeout 5s;` plus the rules for `proxy_pass` with variables. |
| `nginx/snippets/upstream-vars.conf` | `set $upstream_frontend ...` etc.: the service addresses, `scheme://host:port` only. |
| `nginx/snippets/proxy-headers.conf` | `proxy_http_version 1.1`, `Host`, `X-Real-IP`, `X-Forwarded-*`, `Upgrade`/`Connection` for WebSockets. Included in every proxied `location`. |
| `nginx/snippets/files-security.conf` | Headers for `/files/`: `nosniff`, `Content-Disposition $files_disposition`, sandbox CSP, hides MinIO's own `Content-Disposition`. |
| `docker-compose.yaml` → `nginx` | Base service: image, `UPLOAD_MAX_SIZE` env, `depends_on` backend/frontend/file-api healthy, healthcheck `wget http://127.0.0.1/nginx-health`. |
| `docker-compose.dev.yml` → `nginx` | Mounts `templates/dev`, publishes `127.0.0.1:${DEV_HTTP_PORT:-8088}:80`. |
| `docker-compose.prod.yml` → `nginx`, `certbot` | Mounts `templates/prod`, `letsencrypt` (ro), `certbot_webroot` (ro); env `DOMAIN`; ports `${HTTP_PORT:-80}`/`${HTTPS_PORT:-443}`; network alias `${DOMAIN}`. The `certbot` service runs the renewal loop. |
| `scripts/init-ssl.sh` | First certificate (temporary nginx on :80), `--status`, `--renew`, `--force`, `--staging`, `--with-www`. |
| `scripts/lib/common.sh` | `reload_nginx` (used after deploys), `validate_prod_env` (checks `DOMAIN`). |
| `nginx/default.conf` + `docker-compose.legacy.yaml` | **Legacy** single-file setup (static `upstream` blocks). Not used by any script; kept until the new flow is verified. Don't edit. |

Where each concept lives:

| Concept | File | Symbol |
|---|---|---|
| Route table | `templates/*/default.conf.template` | `location` blocks |
| Docker DNS resolution | `snippets/upstreams.conf` | `resolver` |
| Upstream addresses | `snippets/upstream-vars.conf` | `$upstream_backend`, `$upstream_minio`, ... |
| WebSocket upgrade | template `map $http_upgrade $connection_upgrade` + `snippets/proxy-headers.conf` | `Upgrade` / `Connection` headers |
| SignalR timeouts | template `location /hubs/` | `proxy_read_timeout 1h`, `proxy_buffering off` |
| Upload size | template `location /upload` | `client_max_body_size ${UPLOAD_MAX_SIZE}` |
| Default body size | template `server` | `client_max_body_size 2m` |
| `/files/` prefix strip | template `location /files/` | `rewrite ^/files/(.*)$ /$1 break;` |
| Inline vs download for files | template `map $upstream_http_content_type $files_disposition` | images (not SVG) inline, rest `attachment` |
| Master realm blocked | prod template | `location ^~ /realms/master { return 404; }` |
| HSTS | prod template (server + repeated in `/files/`) | `add_header Strict-Transport-Security` |
| ACME challenge | prod template, port 80 server | `location /.well-known/acme-challenge/` → `root /var/www/certbot` |
| Cert paths | prod template | `ssl_certificate /etc/letsencrypt/live/${DOMAIN}/...` |
| Periodic reload | `nginx/reload-certs.sh` | loop with `sleep 21600` |
| Renewal loop | `docker-compose.prod.yml` → `certbot.entrypoint` | `certbot renew --webroot -w /var/www/certbot` every 12 h |
| Health endpoint | both templates | `location = /nginx-health` |

Routes (both templates unless noted):

| Path | Upstream | Notes |
|---|---|---|
| `= /nginx-health` | none | `200 ok`; prod: only on port 80 |
| `/.well-known/acme-challenge/` | webroot volume | prod port 80 only |
| `/api/` | backend | URI unchanged |
| `/hubs/` | backend | WebSocket upgrade, buffering off, 1 h read/send timeouts |
| `/upload` | file-api | `client_max_body_size ${UPLOAD_MAX_SIZE}` (default `20m`) |
| `/files/` | minio | `limit_except GET HEAD`, `rewrite` strips `/files`, `files-security.conf` |
| `^~ /realms/master` | none | prod: `404` |
| `/realms/`, `/resources/` | keycloak | prod only (dev uses `localhost:18080` directly) |
| `/` | frontend | everything else |
| anything on prod port 80 | none | `301 https://${DOMAIN}$request_uri` |

## 3. Concepts to know

### Nginx for a TypeScript developer

| nginx | TypeScript / Node analogy |
|---|---|
| `server { listen 443; server_name x; }` | One `http.createServer()` bound to a port, picked by `Host` header (virtual host) |
| `location /api/ { ... }` | `app.use('/api', ...)` in Express, or a `rewrites()` entry in `next.config` |
| `proxy_pass $upstream_backend;` | `http-proxy-middleware` / `createProxyMiddleware({ target })` |
| `include snippets/x.conf;` | Copy-paste at parse time (a textual `import`), not a function call |
| `map $a $b { ... }` | A lookup table computed lazily per request: `const b = table[a] ?? default` |
| `set $var value;` | A per-request variable |
| `rewrite ^/files/(.*)$ /$1 break;` | `req.url = req.url.replace(/^\/files\//, '/')` and stop rewriting |
| `add_header` | `res.setHeader()` on the response (only for some status codes unless `always`) |
| `nginx -t` | `tsc --noEmit` for the config |
| `nginx -s reload` | Hot reload: new workers get the new config, old ones finish their requests |

**Location matching** is not "first match wins" like Express. nginx picks the
longest matching prefix; `= /path` is an exact match and wins immediately;
`^~ /prefix` wins over regex locations. Here every location is a plain prefix
except `= /nginx-health` and `^~ /realms/master`, so "longest prefix wins" is
all you need: `/realms/master/...` hits the `404` block, `/realms/dotnet/...`
hits the Keycloak proxy, `/anything-else` falls to `/`.

**Inheritance trap.** Directives like `add_header` and `proxy_set_header` are
inherited from the `server` block into a `location` **only if that location
defines none of its own**. That is why:

- every proxied location includes `proxy-headers.conf` instead of setting
  headers once at server level (comment in that file);
- the prod `/files/` location repeats `Strict-Transport-Security`: it has its
  own `add_header` lines (from `files-security.conf`), so the server-level
  HSTS header is no longer inherited.

Official docs: [How nginx processes a request](https://nginx.org/en/docs/http/request_processing.html),
[`location`](https://nginx.org/en/docs/http/ngx_http_core_module.html#location),
[`add_header`](https://nginx.org/en/docs/http/ngx_http_headers_module.html#add_header),
[`map`](https://nginx.org/en/docs/http/ngx_http_map_module.html).

### Dynamic upstreams: resolver + variables in `proxy_pass`

With a literal `proxy_pass http://backend:7002;`, nginx resolves `backend` once
at startup/reload. When Docker recreates the container (deploy, OOM kill,
restart policy) it may get a new IP, and nginx keeps sending to the old one:
502 until the next reload. The legacy `nginx/default.conf` had exactly this
problem (static `upstream` blocks).

The current setup:

1. `upstreams.conf`: `resolver 127.0.0.11 valid=10s ipv6=off;` (Docker's
   embedded DNS, answers cached 10 s).
2. `upstream-vars.conf`: `set $upstream_backend http://backend:7002;` etc.
3. Every location: `proxy_pass $upstream_backend;`. Because the target is a
   variable, nginx resolves it **per request** through the resolver.

Two rules come with this (also written in `upstreams.conf`):

| Rule | Why |
|---|---|
| The variable holds only `scheme://host:port`, no path | Without a URI part, nginx forwards the original request URI unchanged (`/api/FbiWanted` stays `/api/FbiWanted`) |
| To change the path, use `rewrite ... break;` before `proxy_pass` | With a variable, a URI in `proxy_pass` (e.g. `$upstream_minio/`) **replaces the whole URI** instead of only the matched prefix, unlike the literal form you may know from tutorials |

A side effect worth knowing: nginx starts even if an upstream doesn't exist
yet; you get a 502 at request time instead of a startup failure.

Official docs: [`proxy_pass`](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_pass),
[`resolver`](https://nginx.org/en/docs/http/ngx_http_core_module.html#resolver),
[`rewrite`](https://nginx.org/en/docs/http/ngx_http_rewrite_module.html#rewrite).

### Templates and envsubst

The official nginx image renders every `/etc/nginx/templates/*.template` with
`envsubst` at container start and writes the result to
`/etc/nginx/conf.d/<name without .template>`, here `default.conf` (replacing
the image's default site). Only variables **defined in the container's
environment** are substituted, so nginx variables such as `$host` or
`$request_uri` survive.

| Template variable | Comes from |
|---|---|
| `${UPLOAD_MAX_SIZE}` | base compose `environment: UPLOAD_MAX_SIZE: ${UPLOAD_MAX_SIZE:-20m}` |
| `${DOMAIN}` | prod overlay `environment: DOMAIN: ${DOMAIN:?}` |

Think of it as a build step that runs on every container start, like a
`.env` interpolation into a config file. Consequences:

- A new `${VAR}` in a template must also be added to the nginx `environment:`
  in compose, or it stays literally `${VAR}` and `nginx -t` fails.
- `nginx -s reload` does **not** re-render templates. Only a container
  (re)start does.
- Templates are bind-mounted from the git checkout (on the VPS: the commit
  `release-push` checked out); snippets are baked into the image. A template
  change ships with the checkout, a snippet change needs a new image.

Reference: Docker Hub page of the official `nginx` image, section "Using
environment variables in nginx configuration".

### WebSockets (SignalR)

The browser opens `wss://<DOMAIN>/hubs/surveillance?access_token=...`. An HTTP
proxy must forward the `Upgrade: websocket` handshake, which is hop-by-hop and
dropped by default:

- `map $http_upgrade $connection_upgrade { default upgrade; '' close; }` in
  the template;
- `proxy_http_version 1.1`, `Upgrade $http_upgrade`, `Connection
  $connection_upgrade` in `proxy-headers.conf`;
- `/hubs/`: `proxy_buffering off` and 1 h timeouts (SignalR sends keep-alives
  every 15 s, so idle connections aren't cut at the default 60 s).

Official docs: [WebSocket proxying](https://nginx.org/en/docs/http/websocket.html).

### TLS with Let's Encrypt (webroot)

| Piece | Role |
|---|---|
| ACME HTTP-01 challenge | Let's Encrypt fetches `http://<DOMAIN>/.well-known/acme-challenge/<token>`; whoever can serve that file controls the domain |
| `certbot_webroot` volume | certbot writes the token there; nginx serves it (`root /var/www/certbot`) |
| `letsencrypt` volume | certificates, keys, renewal config (`/etc/letsencrypt/live/<DOMAIN>/fullchain.pem`, `privkey.pem`) |
| `scripts/init-ssl.sh` | first issue: the prod nginx can't start without a cert, so it runs a **temporary** `nginx:1.30.6-alpine` on host port 80 serving the webroot volume, then `certbot certonly --webroot --cert-name <DOMAIN>` |
| `certbot` service | `certbot renew --webroot -w /var/www/certbot --quiet` every 12 h; renews only certs expiring within 30 days |
| `reload-certs.sh` | `nginx -s reload` every 6 h so nginx loads the renewed files |

The lineage name is the domain (`--cert-name "$DOMAIN"`), which is why the
template path `/etc/letsencrypt/live/${DOMAIN}/` and the `prod-deploy.sh`
check (`test -s /etc/letsencrypt/live/$DOMAIN/fullchain.pem`) line up.

Official docs: [Challenge types](https://letsencrypt.org/docs/challenge-types/),
[Rate limits](https://letsencrypt.org/docs/rate-limits/),
[Staging environment](https://letsencrypt.org/docs/staging-environment/),
[certbot webroot plugin](https://eff-certbot.readthedocs.io/en/stable/using.html#webroot).
Project manual: [TLS certificates](../prod/ssl.md).

### The `DOMAIN` network alias

In prod, nginx joins `app_network` with the alias `${DOMAIN}`. Inside the
Docker network, `https://<DOMAIN>/files/...` therefore resolves to the nginx
container itself, not the public IP. python-ai downloads report photos by
their stored public URL, so this avoids NAT hairpinning and keeps traffic
internal. In dev the same problem is solved differently: the stored URL is
`http://localhost:8088/files/...`, and python-ai rewrites the prefix with
`IMAGE_URL_REWRITE="${PUBLIC_URL}=>http://nginx"` (see
[face-recognition.md](face-recognition.md)).

## 4. Run and debug it yourself

### Dev

```bash
scripts/dev-up.sh nginx                       # build image + (re)start
scripts/dev-logs.sh nginx                     # access + error log (stdout/stderr)
curl -i http://localhost:8088/nginx-health    # "ok"
curl -I http://localhost:8088/api/FbiWanted   # 401 from the backend = routing works
curl -I http://localhost:8088/files/fbi-evidence/<file>.jpg   # headers of /files/
```

Compose shortcut for the commands below (the dev scripts wrap the same thing):

```bash
alias dcd='docker compose -f docker-compose.yaml -f docker-compose.build.yml -f docker-compose.dev.yml --env-file .env'
dcd exec nginx nginx -t           # validate the rendered config
dcd exec nginx nginx -T           # print the full effective config (includes resolved)
dcd exec nginx cat /etc/nginx/conf.d/default.conf   # the rendered template
dcd restart nginx                 # re-render templates + start
dcd exec nginx nginx -s reload    # reload without re-rendering
```

### Prod (on the VPS)

Use the `dc` alias from [Production guide → The compose command](../prod/README.md#the-compose-command).

```bash
dc logs --tail=100 nginx
dc logs --no-log-prefix nginx | grep ' 502 '
dc exec nginx nginx -T | less
curl -sI https://<DOMAIN>/ | head -n 20              # HSTS, status
curl -sI http://<DOMAIN>/anything                    # 301 to https
curl -s  http://<DOMAIN>/nginx-health                # ok (port 80 only)
curl -s  -o /dev/null -w '%{http_code}\n' https://<DOMAIN>/realms/master   # 404
scripts/init-ssl.sh --status                         # certs + expiry
scripts/healthcheck.sh                               # includes HTTP + cert days
```

### Test a template without a running stack

The image contains the snippets, so you can render and test any template in a
throwaway container. Dev template (Git Bash: keep `MSYS_NO_PATHCONV=1`):

```bash
MSYS_NO_PATHCONV=1 docker run --rm -e UPLOAD_MAX_SIZE=20m \
  -v "$(pwd)/nginx/templates/dev:/etc/nginx/templates:ro" fbi/nginx:dev nginx -t
```

The prod template also needs a certificate at the expected path. Generate a
self-signed one first:

```bash
mkdir -p /tmp/le/live/example.test
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=example.test \
  -keyout /tmp/le/live/example.test/privkey.pem -out /tmp/le/live/example.test/fullchain.pem
MSYS_NO_PATHCONV=1 docker run --rm -e DOMAIN=example.test -e UPLOAD_MAX_SIZE=20m \
  -v "$(pwd)/nginx/templates/prod:/etc/nginx/templates:ro" \
  -v "/tmp/le:/etc/letsencrypt:ro" fbi/nginx:dev nginx -t
```

(On Windows use a path under the repo or `cygpath -m` for `/tmp/le`.) The
entrypoint runs the envsubst hook because the command starts with `nginx`.

### Check that it works

- `scripts/healthcheck.sh --dev` → `nginx` and `aplicatia` OK, plus
  `python-ai -> fisiere` (python-ai can reach `/files/` through nginx).
- Devtools → Network → WS: `/hubs/surveillance` shows `101 Switching Protocols`.
- An uploaded `.jpg` opens inline; a `.svg` or `.html` downloads
  (`Content-Disposition: attachment`).

## 5. Recipes

### 5.1 Route a new path to a new service

Example: a `reports-service` on port 7010 under `/reports-api/`.

1. Add the service to compose first ([deploy-and-ops.md](deploy-and-ops.md#53-add-a-new-service-to-compose)).
2. `nginx/snippets/upstream-vars.conf`: `set $upstream_reports http://reports-service:7010;`
   (host:port only).
3. Both templates (`templates/dev/` and `templates/prod/`, inside the 443
   server for prod):
   ```nginx
   location /reports-api/ {
       include /etc/nginx/snippets/proxy-headers.conf;
       proxy_pass $upstream_reports;
   }
   ```
   The service receives `/reports-api/...` unchanged. If it expects `/...`,
   add `rewrite ^/reports-api/(.*)$ /$1 break;` before `proxy_pass` (never
   `proxy_pass $upstream_reports/;`).
4. Optional: add the service to nginx `depends_on` in `docker-compose.yaml`
   if nginx should wait for it (it isn't required: resolution is lazy).
5. Test with `nginx -t` (section 4), then `scripts/dev-up.sh nginx` and
   `curl -i http://localhost:8088/reports-api/health`.
6. Prod: the snippet is in the image, so this needs `release-build` +
   `release-push`. Update the routing table in [Architecture → Nginx routing](../architecture.md#nginx-routing).

A new path under `/api/` needs **no** nginx change.

### 5.2 Change the upload size limit

1. `.env` / `.env.prod`: `UPLOAD_MAX_SIZE=50m` (nginx size syntax).
2. The file API (Kestrel) has its own limit, about 30 MB per
   [Environment variables → Nginx](../dev/environment.md#nginx). Raise it too
   if you go above that ([file-api.md](file-api.md)); otherwise nginx lets the
   body through and Kestrel rejects it.
3. Dev: `scripts/dev-up.sh nginx` is not enough if the image didn't change
   (compose won't recreate the container); use `dcd up -d --force-recreate nginx`.
   Prod: `scripts/prod-deploy.sh` recreates nginx because its environment
   changed.
4. Verify: `dcd exec nginx nginx -T | grep client_max_body_size`.

### 5.3 Add a security header

Example: `Referrer-Policy` and `X-Frame-Options` for the app.

1. Prod template, 443 server, next to HSTS:
   ```nginx
   add_header Referrer-Policy "strict-origin-when-cross-origin" always;
   add_header X-Frame-Options "DENY" always;
   ```
2. Inheritance: `/files/` defines its own `add_header`s, so it won't get these.
   Repeat them there if needed (as HSTS is), or move all app headers into a
   new snippet (`snippets/security-headers.conf`) included in the server
   block **and** in `/files/`.
3. A header set by the upstream (e.g. Next.js) and by nginx appears twice;
   check with `curl -sI https://<DOMAIN>/`.
4. A `Content-Security-Policy` for the app must allow the WebSocket
   (`connect-src 'self' wss://<DOMAIN>`), Leaflet tiles (`img-src` for the tile
   host used in `fbi-frontend`, unverified which) and Next.js inline scripts.
   Start with `Content-Security-Policy-Report-Only`.
5. Validate (`nginx -t`), release, check every page in the browser console.

### 5.4 Debug a 502 / 504

1. Which route? `dc logs --no-log-prefix nginx | grep ' 50[24] '` shows the path.
2. Error log lines in the same output:
   - `could not be resolved (3: Host not found)`: the service has no running
     container (stopped, crashed, wrong name in `upstream-vars.conf`).
   - `connect() failed (111: Connection refused)`: container up, app not
     listening yet (startup, migrations) or wrong port.
   - `upstream timed out`: the app is too slow; 504.
3. `dc ps <service>` and `dc logs --tail=100 <service>`.
4. From inside nginx: `dc exec nginx wget -qO- http://backend:7002/health`.
5. After a recreate, wait 10 s (resolver cache) before concluding; `reload_nginx`
   in the deploy scripts is a safety net.

### 5.5 Renew the certificate manually

1. `scripts/init-ssl.sh --status`: expiry date per certificate.
2. `scripts/init-ssl.sh --renew`: `certbot renew --webroot -w /var/www/certbot`
   (only certs within 30 days of expiry are renewed), then `reload_nginx`.
   The prod nginx must be running: it serves the challenge.
3. To force a brand-new certificate: `scripts/init-ssl.sh --force` (see the
   risk in section 6 first).
4. If renewal keeps failing: `dc logs --tail=50 certbot`, and check that
   `http://<DOMAIN>/.well-known/acme-challenge/test` reaches nginx (a 404 from
   *this* nginx is fine; a timeout is a firewall/DNS problem).

### 5.6 Change the domain

Follow [TLS certificates → Changing the domain](../prod/ssl.md#changing-the-domain).
What changes inside the stack when `DOMAIN` changes:

| Where | Effect |
|---|---|
| prod template | `server_name`, redirect target, certificate path |
| nginx network alias | python-ai reaches the new domain internally |
| Keycloak `KC_HOSTNAME` | token issuer becomes `https://<new>/realms/...` |
| file-api `Minio__PublicUrl` | new uploads get `https://<new>/files/...` |
| frontend bundle | `NEXT_PUBLIC_*` must be rebuilt on the PC |
| stored `FileUrl`s | still the old domain: SQL fix in [Backup and restore](../prod/backup-restore.md#restoring-onto-a-different-domain) |

### 5.7 Test and apply a template change

1. Edit the template (LF line endings are enforced by `.gitattributes`).
2. Render + `nginx -t` in a throwaway container (section 4).
3. Dev: `dcd restart nginx` (re-renders), then `dcd exec nginx nginx -T` to
   see the result.
4. Prod: commit + push, then a normal release (`release-push` moves the VPS
   checkout; the new image tag recreates nginx, which re-renders). For a
   hot-fix edited directly on the VPS: `dc exec nginx nginx -t` won't see it
   (old render); use `dc up -d --force-recreate nginx` and watch
   `dc logs nginx`. Commit the same change afterwards, or `release-push`
   will refuse the dirty checkout.

## 6. Pitfalls and couplings

- **`add_header` / `proxy_set_header` inheritance.** One `add_header` in a
  location silently drops all server-level ones (section 3). Always include
  `proxy-headers.conf` in a new proxied location, or the backend sees the
  wrong `Host` / scheme and WebSockets fail.
- **URI in a variable `proxy_pass`.** `proxy_pass $upstream_minio/;` sends
  every `/files/x` request to `/`. Use `rewrite ... break`.
- **Template changes need a container (re)start.** `nginx -s reload` (what
  `reload_nginx` and `reload-certs.sh` do) reloads the already-rendered
  `default.conf`. `dev-up.sh nginx` doesn't recreate the container when the
  image is unchanged, and `prod-deploy.sh` without a new tag doesn't either.
- **Snippets are in the image, templates are not.** A snippet edit needs
  `release-build` + `release-push`; a template edit needs only the checkout
  (plus a restart). `nginx/.dockerignore` excludes `templates/`.
- **Undefined template variables stay literal.** `${FOO}` without
  `FOO` in the nginx `environment:` breaks the config at startup.
- **`/upload` has no trailing slash**, so it also matches `/uploads`,
  `/upload-foo`, etc. Harmless today; keep it in mind when adding routes.
- **Body size: 2 MB everywhere except `/upload`.** A JSON body above 2 MB on
  `/api/` gets `413` from nginx, not from the backend.
- **Keycloak is proxied only in prod.** In dev the browser never needs it (the
  backend does the password grant server-side); the console is on
  `localhost:18080`.
- **Port 80 in prod is not the app.** It answers only `/nginx-health`, the ACME
  challenge and redirects. The compose healthcheck relies on port 80.
- **`--with-www` and `server_name`.** `init-ssl.sh --with-www` adds `www` to
  the certificate, and port 80 redirects `www` to the bare domain, but the 443
  server only names `${DOMAIN}`. `https://www.<DOMAIN>` is still answered by
  that server (it is the only one on 443) and serves the app without
  redirecting to the bare domain.
- **`init-ssl.sh --force` deletes before it reissues.** If the new `certonly`
  fails (DNS, firewall, rate limit), there is no certificate left: the running
  nginx keeps the old one in memory, but its next 6 h reload fails and a
  restart can't start nginx. Prefer `--staging` checks first.
- **A renewed cert is live up to 6 h later** (reload interval), not
  immediately. Fine with a 30-day renewal window.
- **Docker publishes ports past ufw.** Never add `ports:` to anything but nginx
  in prod (loopback tunnels excepted). See
  [Security checklist](../prod/security-checklist.md).
- **`HTTP_PORT`/`HTTPS_PORT`** exist only for local prod tests. Let's Encrypt
  needs the real port 80, and `healthcheck.sh` always probes `http://<DOMAIN>`
  and `https://<DOMAIN>` on the default ports.
- **Legacy files**: `nginx/default.conf` (static `upstream` blocks) and
  `docker-compose.legacy.yaml` are not wired to any script.
  Editing them changes nothing.

Already fixed (from git history):

| Problem | Fix |
|---|---|
| 502s after a container was recreated (static `upstream` blocks in `nginx/default.conf`) | `e244451`: resolver + variables in `proxy_pass`, templated dev/prod configs, `/files/` hardening, periodic reload |
| Templates/scripts with CRLF after a Windows checkout broke nginx and bash | `d9fb2b6`: `.gitattributes` forces LF for `*.template`, `nginx/**/*.conf`, `*.sh` |
| Domain hard-coded in the nginx config | `e244451`: only `DOMAIN` from `.env.prod`, envsubst at start |
| Images (including nginx) built on the VPS | `b5e8fb0`: own `fbi/nginx` image built on the PC, templates mounted from the checkout |

## 7. Troubleshooting

| Symptom | Likely causes | How to check | Fix |
|---|---|---|---|
| nginx container exits at start (prod) | No certificate for `DOMAIN`; template syntax error; undefined `${VAR}` | `dc logs nginx` (`cannot load certificate`, `unknown directive`, literal `${...}`) | `scripts/init-ssl.sh`; fix the template; add the env var |
| 502 on one path | Upstream container down / not listening | Section 5.4 | Fix the service; wait 10 s after recreate |
| 502 on every path right after deploy | Upstreams still starting | `dc ps` | Wait for health; `prod-deploy` waits before reporting |
| 413 Request Entity Too Large on upload | Photo > `UPLOAD_MAX_SIZE` | Response comes from nginx (HTML body) | Raise `UPLOAD_MAX_SIZE` (5.2) |
| 413 on an API call | JSON body > 2 MB | Same | Raise `client_max_body_size` in that location |
| SignalR falls back to long polling / disconnects every minute | Missing upgrade headers or timeouts in a new location | Devtools WS tab; `nginx -T | grep -A8 'location /hubs/'` | Include `proxy-headers.conf`, keep the 1 h timeouts |
| Photo URL downloads instead of displaying | Content type isn't `image/*` (or is SVG) | `curl -sI .../files/...` → `Content-Type` | Upload real images; by design for others |
| `/files/...` 403 | Non-GET method, or bucket not public | `curl -I` (HEAD works) | GET only; restore bucket policy ([file-api.md](file-api.md)) |
| `/files/...` 404 from MinIO (XML body) | Wrong bucket/object, or prefix not stripped | `dc logs nginx` request line | Check the `rewrite` line |
| Template edit has no effect | Container not restarted (render happens at start) | `exec nginx cat /etc/nginx/conf.d/default.conf` | `restart` / `--force-recreate` nginx |
| Browser shows old/staging certificate | Staging cert; reload hasn't happened yet | `scripts/init-ssl.sh --status` | `init-ssl.sh --force` (real cert), or `dc exec nginx nginx -s reload` |
| certbot: `Timeout during connect` | Port 80 blocked (ufw/provider), DNS elsewhere | `curl http://<DOMAIN>/nginx-health` from outside | Open 80; fix DNS ([ssl.md](../prod/ssl.md#troubleshooting)) |
| `/realms/<realm>/...` 404 in dev | Not routed in dev | – | Use `http://localhost:18080` |
| `healthcheck.sh` fails `python-ai -> fisiere` (dev) | `IMAGE_URL_REWRITE` doesn't match `PUBLIC_URL`/`FILES_PUBLIC_URL` port | `.env` values | Keep all three on `DEV_HTTP_PORT` |

## 8. Improvement roadmap

Effort: S = hours, M = a day or two, L = several days.

| # | Item | Why | Effort | Where to start |
|---|---|---|---|---|
| 1 | `nginx -t` for both templates in CI or a script | Template errors surface only at container start (prod: site down) | S | Wrap the section 4 commands in `scripts/` (or a GitHub Action); generate the throwaway cert there |
| 2 | Rate limiting on login and upload | Brute force on `/api/Auth/login`; abuse of the public upload key (security #1) | S | `limit_req_zone` at http level in the template, `limit_req` in a dedicated `location = /api/Auth/login` and `/upload` |
| 3 | Protect `/upload` with `auth_request` | The upload key is public in the JS bundle (security #1) | M | `auth_request` to a backend endpoint that validates the JWT; the frontend must send the bearer token on upload ([file-api.md](file-api.md)) |
| 4 | App security headers (Referrer-Policy, X-Frame-Options, CSP report-only) | None set for the app today | S–M | Recipe 5.3; new `snippets/security-headers.conf` |
| 5 | Certbot deploy hook instead of the 6 h reload loop | Immediate pickup, one less background loop | M | Needs a way for the certbot container to signal nginx (shared volume flag watched by nginx, or Docker socket, which is a security trade-off); keep the loop until then |
| 6 | `www` handling | `https://www.<DOMAIN>` serves the app without redirect when `--with-www` is used | S | Separate 443 `server { server_name www.${DOMAIN}; return 301 https://${DOMAIN}$request_uri; }` using the same cert |
| 7 | Safer `init-ssl.sh --force` | Deleting before reissuing can leave no certificate | S | Issue with `--force-renewal` / `--cert-name` into the same lineage instead of `delete` first |
| 8 | Compression for API/JSON | Unverified whether responses are compressed (stock `nginx.conf` ships `gzip` commented out; Next.js may compress itself) | S | Check with `curl -sI -H 'Accept-Encoding: gzip'`; add `gzip on; gzip_types application/json ...` in the template |
| 9 | Structured access logs | Easier grep/aggregation of 4xx/5xx and latency | S | `log_format` with `$request_time`, `$upstream_response_time` (needs http-level config, i.e. a template-level directive) |
| 10 | IPv6 listener | VPSs often have IPv6; `ipv6=off` and no `listen [::]` | S | `listen [::]:443 ssl;` / `[::]:80`, AAAA record; open ports in ufw |
| 11 | Delete the legacy files | Confusing duplicates | S | After TODO step 1 passes: remove `nginx/default.conf`, `docker-compose.legacy.yaml` and their mentions |

## 9. Exercises

1. **Read the effective config.** Run `nginx -T` in the dev container and find,
   for `/files/`, every header that will be added and where it comes from.
   *Hints:* follow each `include`; compare with `curl -sI` on a `.jpg` and on a
   `.txt` object.
2. **Break and fix the URI rule.** In the dev template, replace the `rewrite`
   in `/files/` with `proxy_pass $upstream_minio/;` and request an uploaded
   photo. What does MinIO receive?
   *Hints:* MinIO's XML error body names the resource; revert afterwards.
3. **Observe dynamic resolution.** Watch `dcd logs -f nginx` while running
   `dcd up -d --force-recreate --no-deps backend` and calling
   `/api/FbiWanted` in a loop.
   *Hints:* how long do 502s last? Compare with the legacy `upstream` style
   (what would change without the `resolver`?).
4. **Prod template dry run.** Render and `nginx -t` the prod template with a
   fake domain and a self-signed cert (section 4), then add the `www`
   redirect server from roadmap item 6.
   *Hints:* the cert must exist at the path the new server block references.
5. **Trace a WebSocket.** Open the app, find the `/hubs/surveillance` request
   in devtools and the matching nginx access-log line.
   *Hints:* the status code in the log and the duration differ from a normal
   request; why is `proxy_read_timeout` relevant here?
