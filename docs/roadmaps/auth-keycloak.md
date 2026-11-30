# Auth with Keycloak (`keycloak/` + auth code in backend and frontend)

Keycloak is the identity provider: it stores users, passwords and roles, and
signs the JWTs that every API call and the SignalR connection carry. This guide
covers Keycloak itself (realm, client, service account, import, hostnames) and
the token's full path through the system. The backend's C# auth code is
summarised in [backend.md](backend.md#auth-in-the-backend); here it is followed
end to end.

## 1. What it does and where it sits

- Holds the application realm (`KEYCLOAK_REALM`, default `dotnet`) with two
  realm roles, `USER` and `ADMIN`, and one confidential client
  (`KEYCLOAK_CLIENT_ID`, default `dotnet`).
- Issues access tokens through the **password grant**, called server-side by
  the backend (`POST /api/Auth/login`). The browser never talks to Keycloak.
- Publishes its signing keys (JWKS); the backend uses them to validate every
  token locally.
- Exposes the Admin REST API, which the backend calls as the client's
  **service account** to create and list users.
- Stores everything in its own Postgres database (`KEYCLOAK_DB_NAME`), next to
  the app database in the same `db` container.

| Talks to | Direction | How |
|---|---|---|
| backend | in | `POST /realms/<realm>/protocol/openid-connect/token` (password grant for login, client credentials for admin calls), Admin REST API `/admin/realms/<realm>/...`, JWKS download, all on `http://keycloak:8080` |
| PostgreSQL | out | JDBC `jdbc:postgresql://db:5432/${KEYCLOAK_DB_NAME}`, user `DB_USER` |
| nginx (prod only) | in | `/realms/` (except `/realms/master`, 404) and `/resources/`; not used by the app's own flow |
| You (admin console) | in | dev: http://localhost:18080/admin/; prod: SSH tunnel to `127.0.0.1:18080` |

```mermaid
sequenceDiagram
    participant B as Browser
    participant BE as backend
    participant KC as Keycloak
    B->>BE: POST /api/Auth/login {username, password}
    BE->>KC: POST /token grant_type=password + client secret
    KC-->>BE: access_token (JWT), refresh_token
    BE-->>B: ApiResponse{data: tokens}
    Note over B: localStorage["token"]
    B->>BE: GET /api/... Authorization: Bearer JWT
    BE->>KC: JWKS (once, cached)
    BE-->>B: 200 / 401 / 403
    B->>BE: WS /hubs/surveillance?access_token=JWT
```

For a TS developer: Keycloak plays the role of Auth0 (or a self-hosted
NextAuth provider with its own user store). A **realm** is a tenant, a
**client** is an app registration, **realm roles** are global roles in that
tenant. Unlike a typical Auth0 SPA setup, this project does **not** use the
browser redirect flow (authorization code + PKCE): the login form posts the
password to the backend, which exchanges it for tokens.

## 2. File map

| Path | What it is |
|---|---|
| `keycloak/realm-export.json` | The realm definition imported on first start: realm settings, roles, client, service-account role mappings. Uses `${KEYCLOAK_REALM}`, `${KEYCLOAK_CLIENT_ID}`, `${KEYCLOAK_CLIENT_SECRET}` placeholders. No users. |
| `docker-compose.yaml` → `keycloak` | Image `quay.io/keycloak/keycloak:26.8.2`, DB settings, bootstrap admin, `KC_HTTP_ENABLED`, `KC_PROXY_HEADERS=xforwarded`, `KC_HEALTH_ENABLED`, the realm file mounted at `/opt/keycloak/data/import/`, healthcheck on management port 9000. |
| `docker-compose.dev.yml` → `keycloak` | `start-dev --import-realm`, `KC_HOSTNAME_STRICT=false`, port `127.0.0.1:${DEV_KEYCLOAK_PORT:-18080}`. |
| `docker-compose.prod.yml` → `keycloak` | `start --import-realm`, `KC_HOSTNAME=https://${DOMAIN}`, `KC_HOSTNAME_BACKCHANNEL_DYNAMIC=true`, `KC_HOSTNAME_ADMIN=http://localhost:${KC_ADMIN_TUNNEL_PORT}`, `mem_limit`. |
| `postgres-init/script.sh` | Creates the `KEYCLOAK_DB_NAME` database (only on an empty Postgres volume). See [database-postgres.md](database-postgres.md). |
| `nginx/templates/prod/default.conf.template` | `location ^~ /realms/master { return 404; }`, `/realms/` and `/resources/` proxied to `$upstream_keycloak`. The dev template has no Keycloak route. |
| `fbi-backend/Program.cs` | `AddJwtBearer`: `Authority`, `TokenValidationParameters`, `OnMessageReceived`, `OnTokenValidated`. |
| `fbi-backend/services/AuthService.cs` | `LoginAsync` (password grant), `CreateUserInKeycloakAsync`, `GetAllUsers` (Admin REST API through `ClientCredentialsFlow`). |
| `fbi-backend/controllers/AuthController.cs` | `POST /api/Auth/login` (anonymous), `POST /api/Auth/register` and `GET /api/Auth/users` (ADMIN). |
| `fbi-backend/utils/Roles.cs` | `enum Role { ADMIN, DEV, USER, SUPER_ADMIN, GUEST }`. Only `ADMIN` and `USER` exist in the realm. |
| `fbi-backend/Hubs/SurveilanceHub.cs` | Reads `sub` and roles from the connection's token, fills `ConnectionMapping`, adds the connection to groups `Users` / `Admins`. |
| `fbi-backend/validators/LoginValidator.cs` | `CreateLoginValidator` (username 2–10 chars, password 2–20). |
| `fbi-frontend/app/auth/login/page.tsx` | Login form; stores `access_token` in `localStorage["token"]` and `refresh_token` in `localStorage["refresh_token"]`. |
| `fbi-frontend/src/lib/api-client.ts` | `authFetch` / `authFetchFile` add `Authorization: Bearer`; `fetchWithGeneric` clears the token and redirects to `/auth/login` on 401. |
| `fbi-frontend/src/lib/use-role.ts` | `readRole` / `useRole` / `useUsername`: decode the JWT with `jwt-decode` (no signature check). |
| `fbi-frontend/src/components/AdminGuard.tsx` | Client-side gate for `/stats` and `/reports`. |
| `fbi-frontend/src/components/AuthGuard.tsx` | Redirects to login when no token; builds the SignalR connection with `accessTokenFactory`. |
| `fbi-frontend/src/components/layout/AppShell.tsx` | `NAV` items with `adminOnly`; `handleLogout` removes both tokens. |

Where each concept lives:

| Concept | File | Symbol |
|---|---|---|
| Realm roles | `keycloak/realm-export.json` | `roles.realm` |
| Client type and enabled flows | `keycloak/realm-export.json` | `clients[0]`: `publicClient`, `directAccessGrantsEnabled`, `serviceAccountsEnabled`, `standardFlowEnabled` |
| Service-account permissions | `keycloak/realm-export.json` | `users[0].clientRoles["realm-management"]` |
| Token lifetimes | `keycloak/realm-export.json` | `accessTokenLifespan`, `ssoSessionIdleTimeout`, `ssoSessionMaxLifespan` |
| Bootstrap master admin | `docker-compose.yaml` | `KC_BOOTSTRAP_ADMIN_USERNAME` / `_PASSWORD` |
| Public hostname, issuer | `docker-compose.prod.yml` | `KC_HOSTNAME`, `KC_HOSTNAME_BACKCHANNEL_DYNAMIC` |
| Login | `services/AuthService.cs` | `LoginAsync` |
| Token validation | `Program.cs` | `AddJwtBearer` → `TokenValidationParameters` |
| Keycloak roles → .NET roles | `Program.cs` | `OnTokenValidated` |
| Token on the WebSocket | `Program.cs` | `OnMessageReceived` (path `/hubs/surveillance` only) |
| Groups per role | `Hubs/SurveilanceHub.cs` | `OnConnectedAsync` (`IsInRole("USER")`, `IsInRole("ADMIN")`) |
| Admin REST client | `services/AuthService.cs` | `_authFlow` (`ClientCredentialsFlow`), `UsersApi`, `RolesApi`, `RoleMapperApi` |
| Frontend role | `src/lib/use-role.ts` | `readRole`, `useRole` |
| Frontend admin gate | `src/components/AdminGuard.tsx`, `AppShell.tsx` | `AdminGuard`, `NAV[].adminOnly` |

## 3. Concepts to know

### OIDC vocabulary mapped to this project

| Term | Here | TS/Node analogy |
|---|---|---|
| Realm | `dotnet` (from `KEYCLOAK_REALM`). The `master` realm holds only Keycloak's own admins. | Auth0 tenant |
| Client | `dotnet`, confidential (has a secret) | Auth0 "Regular Web Application" / NextAuth provider config |
| Realm role | `USER`, `ADMIN` | Global role / permission claim |
| Client role | `realm-management` roles (`view-users`, `manage-users`, `view-realm`) | Management API scopes (`read:users`, `create:users`) |
| Service account | user `service-account-dotnet`, gets tokens via `client_credentials` | Auth0 Machine-to-Machine app |
| Password grant ("Direct access grants") | `LoginAsync` posts `grant_type=password` | `signInWithPassword` against the IdP's token endpoint |
| Access token | JWT, RS256-signed, 1 h | What `jwt-decode` decodes in `use-role.ts` |
| Refresh token | Returned and stored, never used | — |
| JWKS | `/realms/<realm>/protocol/openid-connect/certs` | `jwks-rsa` in an Express middleware |

Official docs: [Keycloak Server Administration Guide](https://www.keycloak.org/docs/latest/server_admin/)
(sections "Core concepts and terms", "Assigning permissions using roles and
groups", "Managing OpenID Connect and SAML Clients").

### Why the password grant, and what it costs

The client has `directAccessGrantsEnabled: true` and `standardFlowEnabled:
false`, so the only interactive login is the password grant. Consequences:

- The backend sees users' passwords (it forwards them). Fine for a demo; the
  OAuth 2.0 Security BCP discourages it.
- Keycloak's login page, MFA, "forgot password", social login and required
  actions cannot be used: a user with a required action (temporary password,
  verify email, configure OTP) gets "Account is not fully set up" and cannot
  log in through the app.
- Brute-force protection still applies (`bruteForceProtected: true`), so many
  wrong passwords lock the user temporarily.

The alternative is the authorization code flow with PKCE, where the browser is
redirected to Keycloak's login page (what NextAuth's Keycloak provider or
`keycloak-js` do). That needs `standardFlowEnabled`, redirect URIs, `/realms/`
reachable from the browser (prod nginx already proxies it; dev doesn't) and a
different frontend login. It is roadmap item 7.

### What's in the token

Decode a token (see recipe 5.7) and you'll see, among others:

| Claim | Example | Used by |
|---|---|---|
| `sub` | Keycloak user UUID | `ClaimTypes.NameIdentifier` in controllers; `ConnectionMapping` key; stored as `UserId` in `LocationWantedPersons`, `SaveWantedPersons`, `Users` |
| `preferred_username` | `agent1` | Backend (stored as `Username` on reports); frontend `useUsername` |
| `realm_access.roles` | `["USER", "default-roles-dotnet", "offline_access", "uma_authorization"]` (the default-* names are Keycloak's defaults; exact list unverified) | `OnTokenValidated`; frontend `readRole` |
| `exp`, `iat` | Unix seconds | `ValidateLifetime = true`, `ClockSkew = TimeSpan.Zero` |
| `iss` | prod: `https://<domain>/realms/dotnet`; dev: depends on the host used to request the token (`http://keycloak:8080/...` when the backend asks) | Not validated (`ValidateIssuer = false`) |
| `aud` / `azp` | `azp = dotnet`; `aud` usually `account` without an audience mapper (unverified for this realm) | Not validated (`ValidateAudience = false`) |

`Program.cs` sets `options.Audience = ClientId`, but because `ValidateAudience`
is `false` it has no effect.

### Role mapping, step by step

1. ASP.NET's JWT handler turns every top-level claim into a `Claim`.
   `realm_access` is a JSON object, so it becomes one claim whose value is a
   JSON string.
2. `OnTokenValidated` parses it and adds one `ClaimTypes.Role` claim per entry
   in `roles`. All of them, including `default-roles-dotnet`.
3. `[Authorize(Roles = "USER,ADMIN")]` = "has at least one of". Comparison is
   **exact and case-sensitive** (`admin` ≠ `ADMIN`; that's why `/secure-data`
   always returns 403).
4. In the hub, `Context.User.IsInRole("ADMIN")` uses the same claims.

Client roles (`resource_access.<client>.roles`) are **not** mapped. If you
model permissions as client roles, extend `OnTokenValidated`.

### Hostnames: why dev and prod differ

| | Dev (`start-dev`) | Prod (`start`) |
|---|---|---|
| Hostname | none, `KC_HOSTNAME_STRICT=false`: URLs come from the request (`localhost:18080` from your browser, `keycloak:8080` from the backend) | `KC_HOSTNAME=https://${DOMAIN}`: issuer and frontend URLs are always the public domain |
| Backchannel | same as request | `KC_HOSTNAME_BACKCHANNEL_DYNAMIC=true`: the backend can use `http://keycloak:8080` for token and JWKS |
| Admin console | http://localhost:18080/admin/ | `KC_HOSTNAME_ADMIN=http://localhost:${KC_ADMIN_TUNNEL_PORT}`, through an SSH tunnel ([Admin consoles](../prod/admin-consoles.md#keycloak)) |
| HTTPS | `sslRequired: external` lets private IPs (Docker network, localhost) use HTTP | TLS terminates in nginx; `KC_PROXY_HEADERS=xforwarded` makes Keycloak trust nginx's `X-Forwarded-*` |
| Caches, build | dev defaults | production mode; see the official guides |

Consequence: a dev token has a different `iss` depending on who requested it.
That's the reason given in `Program.cs` for `ValidateIssuer = false`; in prod
the issuer is fixed, so it can be validated (recipe 5.6).

Official docs: [Configuring the hostname](https://www.keycloak.org/server/hostname),
[Configuring a reverse proxy](https://www.keycloak.org/server/reverseproxy),
[Running Keycloak in a container](https://www.keycloak.org/server/containers).

### Realm import: once, with placeholders

- `--import-realm` imports every file in `/opt/keycloak/data/import/` at
  startup **only if the realm doesn't exist yet**. After the first start,
  edits to `realm-export.json` or to `KEYCLOAK_*` in `.env` are ignored.
- `${KEYCLOAK_REALM}` etc. are replaced from the container's environment at
  import time. That's why compose passes those three variables to the
  `keycloak` container even though Keycloak itself doesn't use them.
- The master-realm admin from `KC_BOOTSTRAP_ADMIN_*` is also created only on
  the very first start, and is meant to be temporary
  ([Keycloak in production](../prod/keycloak.md#first-login-and-permanent-admin)).
- All runtime state (users, sessions, credentials, the actual client secret)
  lives in the Keycloak database, so `scripts/backup.sh` dumps it and also
  writes a JSON realm export with `kc.sh export`.

Official docs: [Importing and exporting realms](https://www.keycloak.org/server/importExport).

### Admin REST API from the backend

`AuthService` uses the `Schick.Keycloak.RestApiClient` package
(namespace `FS.Keycloak.RestApiClient`):

- `_authFlow = new ClientCredentialsFlow { KeycloakUrl, Realm, ClientId, ClientSecret }`
  makes `AuthenticationHttpClientFactory.Create(_authFlow)` fetch a service
  account token automatically.
- `CreateUserInKeycloakAsync`: `RolesApi.GetRolesAsync` (needs `view-realm`) →
  `UsersApi.PostUsersWithHttpInfoAsync` with a password credential (needs
  `manage-users`) → user id from the `Location` header →
  `RoleMapperApi.PostUsersRoleMappingsRealmByUserIdAsync`.
- `GetAllUsers`: `GetUsersAsync` + `GetUsersCountAsync` + one
  `GetUsersRoleMappingsByUserIdAsync` per user (needs `view-users`), cached in
  `IMemoryCache` for 300 minutes.
- `GetAdminToken()` (master admin credentials) is dead code.

Like calling Auth0's Management API with an M2M token. The three
`realm-management` roles are the least that covers these calls; removing
`view-realm` breaks `register` (role lookup).

Official docs: Keycloak "Admin REST API" reference
(keycloak.org/documentation, section "Admin REST API").

### Frontend: the token is the session

- No cookie, no server session: `localStorage["token"]` is the whole session.
  `AuthGuard` only checks that it exists (not that it's unexpired). The first
  `authFetch` that returns 401 clears it and redirects to `/auth/login`.
- `readRole` returns `"ADMIN"` if `realm_access.roles` contains `ADMIN`,
  otherwise `"USER"`, even for a token with neither role. It decodes without
  verifying the signature, which is fine for UI decisions only; the API is the
  real gate.
- `useRole` uses `useSyncExternalStore` with the `storage` event, and a server
  snapshot of `null`, so pre-rendered HTML never shows admin-only UI.
- Logout (`AppShell.handleLogout`) removes the tokens locally. It doesn't call
  Keycloak's logout endpoint, so the Keycloak session (and the stored refresh
  token) stays valid until it expires.

## 4. Run and debug it yourself

### Start only what auth needs

```bash
scripts/dev-up.sh db keycloak       # Postgres + Keycloak only
scripts/dev-logs.sh keycloak
```

The first start creates the schema and imports the realm (up to a few
minutes; the healthcheck's `start_period` is 180 s). Look for a log line
saying the realm was imported (exact wording depends on the Keycloak version,
unverified) and no `ERROR` lines.

Console: http://localhost:18080/admin/ with `KEYCLOAK_ADMIN` /
`KEYCLOAK_ADMIN_PASSWORD` from `.env`, then switch to the `dotnet` realm.

### `kcadm.sh` (Keycloak's admin CLI)

It's inside the image. Define a shortcut once per shell:

```bash
KC="docker compose -f docker-compose.yaml -f docker-compose.dev.yml --env-file .env exec keycloak /opt/keycloak/bin/kcadm.sh"
$KC config credentials --server http://localhost:8080 --realm master --user admin --password dev_admin_password

$KC get realms/dotnet --fields realm,accessTokenLifespan,bruteForceProtected
$KC get roles -r dotnet --fields name
$KC get clients -r dotnet -q clientId=dotnet --fields id,clientId,directAccessGrantsEnabled,serviceAccountsEnabled
$KC get users -r dotnet --fields id,username,enabled
$KC get-roles -r dotnet --uusername agent1          # a user's realm roles
```

In prod, run the same thing on the VPS with the prod compose files
(`docker compose -f docker-compose.yaml -f docker-compose.prod.yml --env-file .env.prod --env-file .env.release exec keycloak ...`,
or the `dc` helper used in the prod docs) and your permanent master admin.

Creating users with `kcadm.sh` is already written up in
[Keycloak (local) → With the CLI](../dev/keycloak.md#with-the-cli-kcadmsh).

### Get a token and call the API

```bash
# through the backend (what the frontend does)
TOKEN=$(curl -s http://localhost:8088/api/Auth/login -H 'Content-Type: application/json' \
  -d '{"username":"agent1","password":"Agent1-dev-pass"}' | sed -E 's/.*"access_token":"([^"]+)".*/\1/')
curl -s http://localhost:8088/api/FbiWanted?PageSize=1 -H "Authorization: Bearer $TOKEN" | head -c 300

# straight from Keycloak, from inside the Docker network (the backend image has curl)
docker compose -f docker-compose.yaml -f docker-compose.dev.yml --env-file .env exec backend \
  curl -s http://keycloak:8080/realms/dotnet/protocol/openid-connect/token \
  -d grant_type=password -d client_id=dotnet -d client_secret=dev_client_secret_change_me \
  -d username=agent1 -d password=Agent1-dev-pass

# service-account token (what AuthService uses for admin calls)
...same command with -d grant_type=client_credentials and without username/password
```

### Debugging in the backend

- Breakpoints: the `OnTokenValidated` lambda (roles), `OnMessageReceived`
  (WebSocket token), `AuthService.LoginAsync` (raw token-endpoint error, also logged as `Login esuat pentru ...`),
  `SurveilanceHub.OnConnectedAsync`.
- Without a debugger: the backend logs the parsed `realm_access` and roles on
  every authenticated request, and `=== CLAIMS IN TOKEN ===` with every claim
  when a SignalR client connects (security-checklist item 4 wants these gone;
  use them while they exist).
- A failed signature/expiry check never reaches your code: the JWT handler
  returns 401 itself. Its reason is in the `WWW-Authenticate` response header
  (for example `error="invalid_token", error_description="The token expired at ..."`).

### Verify

| Check | Command / place | Expected |
|---|---|---|
| Keycloak healthy | `docker compose ... ps keycloak` | `healthy` |
| Discovery works | `curl -s http://localhost:18080/realms/dotnet/.well-known/openid-configuration` | JSON with `issuer`, `jwks_uri` |
| Prod: master realm hidden | `curl -sI https://<domain>/realms/master/` | `404` |
| Prod: app realm public | `curl -s https://<domain>/realms/dotnet/.well-known/openid-configuration` | JSON, `issuer` = `https://<domain>/realms/dotnet` |
| Login | `POST /api/Auth/login` | `type: "Success"`, `data.access_token` |
| Roles | decode token (5.7) | `realm_access.roles` contains `USER` or `ADMIN` |

## 5. Recipes

### 5.1 Add a new role

Example: `ANALYST`, allowed to see `/stats` but not manage users.

1. **Keycloak (existing realms):** console → realm `dotnet` → Realm roles →
   Create role → `ANALYST`. Or `$KC create roles -r dotnet -s name=ANALYST`.
   Do it in every environment (dev, prod): the import won't do it for you.
2. **Realm file (new installs):** add `{ "name": "ANALYST", "description": "..." }`
   to `roles.realm` in `keycloak/realm-export.json`.
3. **Backend enum:** add `ANALYST` to `enum Role` in `fbi-backend/utils/Roles.cs`.
   The member name must equal the Keycloak role name exactly. Without it,
   `GetAllUsers` hides the role (it filters with `Enum.TryParse`).
4. **Backend endpoints:** change the attribute, e.g. on `FbiWanted.GenerateStats`:
   `[Authorize(Roles = $"{nameof(Role.ADMIN)},{nameof(Role.ANALYST)}")]`.
5. **SignalR (if needed):** `SurveilanceHub.OnConnectedAsync` hardcodes
   `"USER"` and `"ADMIN"`; add a group for the new role if it should receive
   group messages.
6. **Frontend:** `src/lib/use-role.ts` collapses everything into
   `"ADMIN" | "USER"`. Either return the full roles array (`useRoles()`) and
   check membership, or extend `readRole`'s priority logic. Then update
   `AdminGuard` (or add an `allow` prop) and `NAV[].adminOnly` in
   `src/components/layout/AppShell.tsx`.
7. **Assign** it to a user (console → Users → Role mapping, or
   `$KC add-roles -r dotnet --uusername bob --rolename ANALYST`), log in again
   (roles are baked into the token at login), decode the token to check.
8. `POST /api/Auth/register` accepts any existing realm role name in `role`,
   so the new role works there with no code change.

### 5.2 Create a user (console, CLI, API)

All three ways are in [Keycloak (local) → Create test users](../dev/keycloak.md#create-test-users);
for the first prod admin see [First application admin](../prod/keycloak.md#first-application-admin).
What to watch:

| Way | Watch out for |
|---|---|
| Console | Turn **Temporary** off on the password, or login fails with "Account is not fully set up" |
| `kcadm.sh` | `set-password` without `--temporary` sets a permanent password |
| `POST /api/Auth/register` (ADMIN token) | Username must be ≤ 10 chars to log in later (`CreateLoginValidator`); first/last name are always "Ion Popescu"; the users list is cached for 300 min |

There is no user-management page in the frontend; use Swagger
(http://localhost:17002/swagger) for `register` and `users`.

### 5.3 Rotate the client secret

The procedure is in [Keycloak in production → Rotating the client secret](../prod/keycloak.md#rotating-the-client-secret).
In short, the secret lives in two places that must match: the client's
Credentials tab in Keycloak (runtime truth) and `KEYCLOAK_CLIENT_SECRET` in
`.env` / `.env.prod` (used by the backend, and by the import on a fresh
volume). In dev, after changing the console side, update `.env` and run
`scripts/dev-up.sh backend`. Login returns `invalid_client` /
`unauthorized_client` until both match. With kcadm:

```bash
CID=$($KC get clients -r dotnet -q clientId=dotnet --fields id --format csv --noquotes)
$KC create clients/$CID/client-secret -r dotnet     # regenerates
$KC get clients/$CID/client-secret -r dotnet        # prints the new value
```

### 5.4 Change the token lifetime

1. Decide first: the frontend has **no refresh logic**, so a shorter access
   token means users are sent to the login page more often
   (security-checklist item 7).
2. Existing realm: console → Realm settings → Tokens → **Access Token
   Lifespan**; sessions are under Realm settings → Sessions. Or:
   `$KC update realms/dotnet -s accessTokenLifespan=900`.
3. New installs: change `accessTokenLifespan` (seconds) in
   `keycloak/realm-export.json`. Keep `ssoSessionIdleTimeout` ≥ the access
   token lifespan if you add refresh later, or refresh tokens expire first.
4. Log in again and check `exp - iat` in the decoded token. The backend has
   `ClockSkew = TimeSpan.Zero`, so expiry is exact.

### 5.5 Export realm changes back to the repository

You changed something in the console (a mapper, a role, a policy) and want new
installs to get it.

1. Export without users:
   ```bash
   mkdir -p tmp-export && chmod 777 tmp-export
   docker compose -f docker-compose.yaml -f docker-compose.dev.yml --env-file .env run --rm --no-deps \
     -v "$(pwd)/tmp-export:/backup" --entrypoint /opt/keycloak/bin/kc.sh keycloak \
     export --realm dotnet --file /backup/realm-dotnet.json --users skip --cache=local
   ```
   (Same technique as `scripts/backup.sh`, which uses `--users same_file`.)
   The console's Realm settings → Action → **Partial export** works too
   ([Keycloak (local)](../dev/keycloak.md#exporting-realm-changes-back-to-the-repository)).
2. The export is thousands of lines of defaults. **Don't** replace
   `realm-export.json` with it. Copy only the keys you changed into the
   committed file.
3. Put the placeholders back: `"realm": "${KEYCLOAK_REALM}"`,
   `"clientId": "${KEYCLOAK_CLIENT_ID}"`, `"secret": "${KEYCLOAK_CLIENT_SECRET}"`,
   `service-account-${KEYCLOAK_CLIENT_ID}`. Never commit a real secret.
4. Test on a fresh Keycloak: `scripts/dev-reset.sh` (deletes all dev data) or
   delete only the realm in the console and `scripts/dev-up.sh keycloak`
   ([Reset Keycloak](../dev/keycloak.md#reset-keycloak)).
5. Delete `tmp-export/`. Remember: existing environments don't pick the change
   up; apply it there by hand too.

### 5.6 Enable issuer and audience validation

Fixes security-checklist item 2
([Pending items](../prod/security-checklist.md#pending-application-changes-needed)).

1. **Audience mapper** so tokens carry `aud: dotnet`: console → Clients →
   `dotnet` → Client scopes → `dotnet-dedicated` → Configure a new mapper →
   **Audience** → Included Client Audience = `dotnet`, Add to access token on.
   Add the same mapper to the client in `realm-export.json`
   (`"protocolMappers": [{ "name": "audience-dotnet", "protocol": "openid-connect",
   "protocolMapper": "oidc-audience-mapper", "config": { "included.client.audience":
   "${KEYCLOAK_CLIENT_ID}", "access.token.claim": "true" } }]`; the config key
   names are as Keycloak exports them, check against your own export from 5.5).
2. **Issuer**: add a config value, e.g. `Keycloak:ValidIssuers`, passed from
   compose (`Keycloak__ValidIssuers`). Prod: `https://${DOMAIN}/realms/${KEYCLOAK_REALM}`.
   Dev: `http://keycloak:8080/realms/dotnet` (tokens requested by the backend)
   and optionally `http://localhost:18080/realms/dotnet`.
3. `Program.cs` → `TokenValidationParameters`: `ValidateIssuer = true`,
   `ValidIssuers = [...]`, `ValidateAudience = true`, `ValidAudience = ClientId`.
4. Add the new variable to `docker-compose.yaml` (backend `environment:`) and
   [Environment variables](../dev/environment.md).
5. Test: a token from the login works; a token from another client of the
   realm (e.g. created with `$KC create clients ...` and `client_credentials`)
   gets 401 with `invalid_audience` in `WWW-Authenticate`.

### 5.7 Debug a token

1. Get it: browser devtools → Application → Local Storage → `token`, or from
   the Network tab's `Authorization` header.
2. Decode locally (don't paste prod tokens into websites):
   ```bash
   node -e "const p=process.argv[1].split('.')[1];console.log(JSON.stringify(JSON.parse(Buffer.from(p,'base64url')),null,2))" "$TOKEN"
   ```
3. Check, in this order:

   | Field | 401 if... | 403 if... |
   |---|---|---|
   | `exp` | in the past (`date -d @<exp>`) | |
   | signature | token from another Keycloak/realm (e.g. after `dev-reset`, keys changed) | |
   | `realm_access.roles` | | missing `USER`/`ADMIN`, or wrong case |

4. Still unclear: read the `WWW-Authenticate` header of the 401 response, and
   the backend log lines printed by `OnTokenValidated`.
5. For SignalR, check the WebSocket URL in devtools (Network → WS): it must
   contain `access_token=`. Note that an expired token does not make the
   connection fail (see section 6).

## 6. Pitfalls and couplings

- **Realm changes don't propagate.** The import runs only when the realm is
  missing. `KEYCLOAK_REALM`, `KEYCLOAK_CLIENT_ID`, `KEYCLOAK_CLIENT_SECRET` in
  `.env` can drift from what Keycloak holds; the backend then gets 404 on the
  token URL (realm renamed) or `invalid_client` (secret changed).
- **Keycloak database exists only if the Postgres volume was empty** when
  `postgres-init/script.sh` ran. Renaming `KEYCLOAK_DB_NAME` later leaves
  Keycloak unable to start ([database-postgres.md](database-postgres.md)).
- **Role names are strings in four places:** the realm, `Role` enum,
  `SurveilanceHub` (`"USER"`, `"ADMIN"` literals), frontend `use-role.ts`
  (`"ADMIN"` literal). Case-sensitive.
- **Roles are fixed at login.** Assigning a role doesn't affect existing
  tokens; the user must log in again (up to 1 h of stale permissions after
  removing a role, too).
- **The SignalR hub doesn't require authentication.** `SurveilanceHub` has no
  `[Authorize]` and `MapHub` has no `.RequireAuthorization()`. A client
  without a token, or with an expired one, connects successfully as anonymous:
  it isn't added to `Users`/`Admins` or to `ConnectionMapping`, but it receives
  every `Clients.All` event (`ReceiveLocation` with coordinates, reporter
  username and photo URL; `ReportProcessed`). In prod `/hubs/` is public via
  nginx. Side effect for real users: after the token expires, a reconnect
  succeeds silently and nearby alerts stop.
- **`AuthGuard` doesn't check `exp`.** With an expired token in storage the
  page renders, SignalR connects anonymously (above), and only the first API
  call (401) sends the user to login.
- **Logout is local only.** Keycloak's session and the refresh token in
  `localStorage["refresh_token"]` (never used by the app) stay valid until
  `ssoSessionIdleTimeout` / `ssoSessionMaxLifespan`.
- **`readRole` defaults to `"USER"`**, so a user with no app role sees the
  normal UI and gets 403 from every API call.
- **Register isn't atomic.** `CreateUserInKeycloakAsync` creates the user,
  then assigns the role. If the second call fails, the user exists without a
  role (can log in, gets 403). There is no validator for `RegisterRequest`;
  `role` may be any realm role, including Keycloak's built-ins.
- **Login errors are generic on purpose.** `MapLoginError` turns the
  token-endpoint error into "Credențiale invalide." (`invalid_grant`),
  "Contul este dezactivat.", "Contul nu este complet configurat..." or, for
  configuration problems (`invalid_client`, missing realm, Keycloak down),
  "Autentificarea nu este disponibilă momentan...". The raw Keycloak body is
  only in the backend log (`Login esuat pentru <user>: <status> <body>`).
  Every error is still a 400 to the frontend.
- **Username length.** Keycloak allows long usernames, `CreateLoginValidator`
  only 10 characters.
- **Admin console port in prod.** The local tunnel port must equal
  `KC_ADMIN_TUNNEL_PORT`, because `KC_HOSTNAME_ADMIN` redirects there.
- **`/realms/` is public in prod**, for OIDC discovery and the account
  console. That means Keycloak's own login page for the realm is reachable
  from the internet, independently of the app's login form; brute-force
  detection is the only rate limit on both (nginx has none for these paths).
- **Backups contain secrets.** `backups/*/keycloak/realm-*.json` and
  `keycloak.dump` include password hashes and the client secret.

Already fixed (from git history):

| Problem | Fix |
|---|---|
| Realm, client and roles had to be created by hand in the console; demo credentials in `README.md` | `23755fa`: `keycloak/realm-export.json` with env placeholders, imported with `--import-realm` |
| Keycloak ran `start-dev` with `KC_HOSTNAME_STRICT=false`, image `latest`, port 8080 public (legacy compose) | `e244451`: dev/prod overlays, pinned `26.8.2`, prod `start` with `KC_HOSTNAME`, console only via SSH tunnel, `/realms/master` blocked in nginx |
| Keycloak DB name hardcoded as `keycloak` in `postgres-init/script.sh` | `e244451`: name from `KEYCLOAK_DB_NAME` |
| A USER opening `/stats` or `/reports` got a 403 error card / blank page | `c15ada9`: `AdminGuard` with `useRole` |
| `/` was treated as public by `AuthGuard`: no nearby-alert toasts there, duplicate sockets | `9e7e3e8`: only `/auth/*` is public; the manager stops its connection on unmount |

## 7. Troubleshooting

| Symptom | Likely causes | How to check | Fix |
|---|---|---|---|
| Keycloak never healthy | Keycloak DB missing; wrong DB credentials; slow first start | `scripts/dev-logs.sh keycloak` (`database "keycloak" does not exist`, connection errors) | Create the DB ([database-postgres.md](database-postgres.md)) or `scripts/dev-reset.sh`; wait out `start_period` |
| Login 400 "Autentificarea nu este disponibilă", log `invalid_client` / `unauthorized_client` | Secret mismatch between `.env` and Keycloak | Backend log `Login esuat`; console → Clients → `dotnet` → Credentials | Recipe 5.3 |
| Login 400 "Credențiale invalide." (log: `invalid_grant` "Invalid user credentials") | Wrong password, user missing in this realm, or temporarily locked by brute-force detection | Console → Users → the user (lock notice; exact UI wording unverified) | Fix the password; unlock the user; check you're in realm `dotnet` |
| Login 400 "Contul nu este complet configurat" (log: "Account is not fully set up") | Required action (temporary password, verify email) | Console → Users → Required user actions | Clear required actions, set a non-temporary password |
| Login 400 validation message | Username > 10 or password > 20 chars | Response `message` | Shorter credentials, or relax `CreateLoginValidator` |
| Login 400 "Autentificarea nu este disponibilă", log mentions a missing realm or `identity provider indisponibil` | `KEYCLOAK_REALM` renamed after import; Keycloak down | `curl http://localhost:18080/realms/<realm>/.well-known/openid-configuration` | Align the realm name; start Keycloak |
| Every API call 401 | Token expired (1 h); signature keys changed (`dev-reset` recreated the realm); `Keycloak__Authority` wrong | `WWW-Authenticate` header; decode `exp`; backend startup prints `Authority` | Log in again; fix `Keycloak__Authority` (`http://keycloak:8080/realms/<realm>`) |
| Every API call 403 | No `USER`/`ADMIN`, wrong case, role added after login | Decode `realm_access.roles` | Assign role, log in again |
| Admin pages show "Not authorized" for an admin | Token from before the role was assigned | Decode token | Log out and in |
| `register` 400 `Rolul X nu este setat` | `role` doesn't exist in the realm | `$KC get roles -r dotnet` | Create the role or fix the request |
| `register` / `users` 400 or 500 with `403 Forbidden` from Keycloak | Service account lacks `realm-management` roles (realm created by hand, or roles removed) | Console → Clients → `dotnet` → Service account roles | Assign `view-users`, `manage-users`, `view-realm` |
| New user missing from `GET /Auth/users` | 300-minute cache | Backend log `citim useri din RAM` | Restart backend or wait |
| No nearby alerts, no errors | SignalR connected anonymously (expired or missing token) | Backend log `Nu am putut extrage UserId-ul din token!` | Log in again; roadmap item 1 |
| Prod: console redirects to the wrong port | Local tunnel port ≠ `KC_ADMIN_TUNNEL_PORT` | The redirect URL | Use the same port ([Admin consoles](../prod/admin-consoles.md#keycloak)) |
| Prod: `/realms/...` 502 | Keycloak container restarting / OOM (`KEYCLOAK_MEMORY_LIMIT`) | `docker compose ... ps keycloak`, `docker stats` | Raise the limit; check logs |
| Changed `KEYCLOAK_ADMIN_PASSWORD`, can't log in to console | Bootstrap admin is created only once | — | Use the old password or your permanent admin; see [Keycloak in production](../prod/keycloak.md#first-login-and-permanent-admin) |

## 8. Improvement roadmap

Effort: S = hours, M = a day or two, L = several days.

| # | Item | Why | Effort | Where to start |
|---|---|---|---|---|
| 1 | Require auth on the SignalR hub | Anonymous clients receive all sightings; expired tokens fail silently | S | `[Authorize]` on `SurveilanceHub` (or `.RequireAuthorization()` on `MapHub`); frontend: reconnect after re-login, handle `onclose` |
| 2 | Validate issuer and audience | Tokens from any client of the realm are accepted (security #2) | S–M | Recipe 5.6 |
| 3 | Refresh tokens | 1 h hard logout; lets you shorten `accessTokenLifespan` (security #7) | M | Backend `POST /Auth/refresh` (`grant_type=refresh_token` in `AuthService`); frontend: refresh in `authFetch` on 401 or before `exp`, and in `accessTokenFactory` |
| 4 | Real logout | Sessions survive logout | S | Backend endpoint calling `/realms/<realm>/protocol/openid-connect/logout` with the refresh token; call it from `handleLogout` |
| 5 | Check `exp` in the frontend | Expired tokens render protected pages | S | `AuthGuard.checkAuth`: decode with `jwt-decode`, treat `exp*1000 < Date.now()` as logged out |
| 6 | Make `register` robust | Partial users, no input validation, fake names | S | `RegisterRequestValidator` (role ∈ `USER`,`ADMIN`); delete the user if role mapping fails; drop `FirstName`/`LastName` |
| 7 | Move to authorization code + PKCE | Backend stops handling passwords; Keycloak login page, MFA, password reset | L | Enable `standardFlowEnabled`, redirect URIs, a public client or BFF; frontend with an OIDC library; dev nginx `/realms/` route |
| 8 | Manage the realm as code beyond first import | Prod and dev drift silently | M | Keep `realm-export.json` as source of truth and apply changes with `kcadm.sh` scripts, or adopt the community `keycloak-config-cli` (unverified fit) |
| 9 | Remove token logging | Claims in logs (security #4) | S | `OnTokenValidated`, `SurveilanceHub.OnConnectedAsync` |
| 10 | Map client roles too | Fine-grained permissions without polluting realm roles | S | `OnTokenValidated`: also read `resource_access.<clientId>.roles` |
| 11 | Login events and admin events | Audit who logged in / changed users | S | Console → Realm settings → Events; persist to the Keycloak DB |

## 9. Exercises

1. **Read a token like the backend does.** Log in as a USER, decode the token,
   and predict the exact list of `ClaimTypes.Role` claims `OnTokenValidated`
   will add. Verify with a breakpoint or the backend log.
   *Hints:* `realm_access.roles` contains more than `USER`; where do the
   extra ones come from (Realm settings → User registration → Default roles)?
2. **Prove the role is baked in.** Log in as `agent1` (USER), then add `ADMIN`
   in the console and open `/stats` without logging out. Then log out and in.
   *Hints:* compare `realm_access.roles` in both tokens; what would refresh
   tokens change here?
3. **Break and fix the secret.** Change `KEYCLOAK_CLIENT_SECRET` in `.env`,
   `scripts/dev-up.sh backend`, try to log in, read the error, then fix it in
   the console without touching `.env` again.
   *Hints:* recipe 5.3; which Keycloak endpoint returned the error?
4. **Close the hub.** Implement roadmap item 1, then try connecting without a
   token from the browser console using `@microsoft/signalr` or a raw
   `new WebSocket("ws://localhost:8088/hubs/surveillance")`.
   *Hints:* what HTTP status does the WebSocket upgrade get before and after?
   What should `AuthGuard` do when the hub refuses a connection?
5. **Validate the audience.** Do recipe 5.6 in dev, then create a second
   client `other` with `client_credentials`, get its token and call
   `GET /api/FbiWanted`.
   *Hints:* the service-account token has no `USER` role, so before your change
   you'd get 403 (authenticated!), after it 401. Why does that difference
   matter?
