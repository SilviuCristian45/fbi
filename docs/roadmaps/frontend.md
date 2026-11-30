# Frontend (`fbi-frontend/`)

The browser UI ("Martor"): wanted list, person pages, sighting reports with
a map and a photo, live alerts, and two admin pages (reports, statistics).
Next.js 16 App Router, React 19, Tailwind 4. You know the stack; this guide
covers **this app's conventions** and the places where it touches other
services (token, SignalR, uploads, build-time env).

## 1. What it does and where it sits

- Every page is a **client component** (`"use client"`). There are no server
  components that fetch data, no route handlers except `/health`, no
  middleware and no server actions. Next.js is used as a router + bundler; all
  data comes from the browser calling the backend through nginx.
- Auth is a JWT in `localStorage["token"]`, obtained from `POST /api/Auth/login`
  (the backend does the Keycloak password grant). There is no Keycloak redirect
  flow in the browser.
- One SignalR connection per tab, opened by `AuthGuard` for every page except
  `/auth/*`, shared through `SignalRContext`.
- Photo uploads go **directly** to the file API (`POST /upload` with
  `X-Api-Key`), then the returned URL is sent to the backend.

| Talks to | Direction | How |
|---|---|---|
| Backend REST | out | `fetch` to `NEXT_PUBLIC_API_URL` (`<PUBLIC_URL>/api`), `Authorization: Bearer <token>` via `authFetch` |
| Backend SignalR | in | WebSocket to `NEXT_PUBLIC_WEBSOCKETS_URL` (`<PUBLIC_URL>/hubs/surveillance?access_token=...`) |
| File API | out | `POST NEXT_PUBLIC_FILE_API` (`<PUBLIC_URL>/upload`), multipart, header `X-Api-Key: NEXT_PUBLIC_FILE_API_KEY` |
| MinIO via nginx `/files/` | in | `<img src>` of uploaded photos |
| `www.fbi.gov` | in | `<img src>` of wanted-person photos (hotlinked, needs `no-referrer`) |
| OpenStreetMap tiles | in | Leaflet `TileLayer` (`{s}.tile.openstreetmap.org`) |
| Nominatim | out | reverse geocoding in `MapModal` (`nominatim.openstreetmap.org/reverse`) |

```mermaid
flowchart LR
    ui[Browser: Next.js app] -- "REST /api (Bearer)" --> nginx
    ui -- "WS /hubs/surveillance" --> nginx
    ui -- "POST /upload (X-Api-Key)" --> nginx
    ui -- "img /files/..." --> nginx
    nginx --> be[backend] & fa[file-api] & s3[(minio)]
    nginx -- "/ (HTML, JS)" --> next[frontend container: next start]
    ui -- tiles, geocoding --> osm([OpenStreetMap])
    ui -- photos --> fbi([fbi.gov])
```

The frontend container only serves HTML/JS (`next start` on port 3000); it
never calls the backend itself.

## 2. File map

| Path | What it is |
|---|---|
| `app/layout.tsx` | Root layout: fonts, `metadata.referrer = "no-referrer"`, theme init script, wraps everything in `AuthGuard` → `AppShell`. Read this first. |
| `app/page.tsx` | Wanted list (search, paging, favourites, "report a sighting"). |
| `app/wanted/[id]/page.tsx` | Person page: photos, facts, PDF dossier download, `SightingsList`. |
| `app/saved/page.tsx` | Saved (favourite) persons. |
| `app/my-location/page.tsx` | Pick/save the user's home location (used for 10 km alerts). |
| `app/reports/page.tsx` | Admin: field reports + analysis results; refreshes on `ReportProcessed`. |
| `app/stats/page.tsx` | Admin: recharts dashboards from `GET /FbiWanted/stats`. |
| `app/auth/login/page.tsx` | Sign-in form (public). |
| `app/health/route.ts` | `GET /health` for the Docker healthcheck. |
| `app/globals.css` | Tailwind 4 entry, design tokens (CSS variables), dark theme, Leaflet styling, map pins. |
| `src/components/AuthGuard.tsx` | Token gate + `SignalRManager` (builds the hub connection, global toasts). |
| `src/components/AdminGuard.tsx` | Client-side role gate for admin pages. |
| `src/components/layout/` | `AppShell` (header, nav, `PageContainer`), `ConnectionStatus`, `ThemeToggle`, `Logo`, `Footer`. |
| `src/components/ui/` | Design-system primitives: `Button`, `Card`, `Badge`, `Input`/`Field`, `Modal`, `Tabs`, `Table`, `Pagination`, `Skeleton`, `EmptyState`, `PageHeader`, `Toast`. |
| `src/components/MapModal.tsx` + `MapInner.tsx` | "Report a sighting" modal; `MapInner` is the client-only Leaflet map (click to set a pin). |
| `src/components/RouteModal.tsx` + `RouteMapInner.tsx` | Route of all sightings as a polyline. |
| `src/components/SightingsList.tsx` | Sightings feed for one person; listens to `ReceiveLocation`. |
| `src/components/ReportDetailsModal.tsx` | Admin analysis modal (evidence photo vs. matches). |
| `src/components/reports/ReportStatus.tsx` | `reportStatus()` thresholds, `ReportStatusBadge`, `ConfidenceBar`. |
| `src/components/wanted/` | `WantedCard`, `PersonPhoto` (img with local fallback). |
| `src/context/SignalRContext.tsx` | `SignalRProvider`, `useSignalR()` → `{ connection, setConnection }`. |
| `src/lib/api-client.ts` | `fetchWithGeneric`, `authFetch`, `authFetchFile`, `uploadFile` and typed API helpers. |
| `src/lib/use-role.ts` | `useRole()`, `useUsername()`, `readRole()` (decode JWT from localStorage). |
| `src/lib/use-report-sighting.tsx` | Hook: report flow (modal → upload → `report-location`). |
| `src/lib/theme.ts`, `use-token-colors.ts` | Theme state on `<html data-theme>`; resolved token colors for recharts. |
| `src/lib/map-icons.ts` | CSS-only Leaflet `divIcon`s (`pinIcon`, `dotIcon`). |
| `src/lib/alert-sound.ts` | `playAlertTone()` (Web Audio, no file). |
| `src/lib/cn.ts`, `format.ts` | Class joiner, date/number formatting. |
| `src/types/` | API types: `ApiResponse<T>` (`api.ts`), wanted persons, reports, auth. |
| `public/sounds/notif.wav` | Sound for a new sighting on the person page. |
| `Dockerfile` | 3 stages (deps → build with `NEXT_PUBLIC_*` build args → `next start`). |
| `example-env.txt` | Template for `.env.local` (points to native backend ports; see section 4). |
| `.ui-audit/` | Screenshots and design directions from the redesign; not part of the app (eslint ignores it). |

Where each concept lives:

| Concept | File | Symbol |
|---|---|---|
| Token storage | `app/auth/login/page.tsx` | `handleLogin` → `localStorage.setItem("token", ...)` |
| Logout | `src/components/layout/AppShell.tsx` | `handleLogout` |
| Auth header + 401 redirect | `src/lib/api-client.ts` | `authFetch`, `fetchWithGeneric` |
| Page gate (logged in) | `src/components/AuthGuard.tsx` | `AuthGuard`, `isPublicPage` |
| Page gate (admin) | `src/components/AdminGuard.tsx` | `AdminGuard` |
| Role / username from JWT | `src/lib/use-role.ts` | `readRole`, `useRole`, `useUsername` |
| Admin-only nav items | `src/components/layout/AppShell.tsx` | `NAV` (`adminOnly`) |
| SignalR connection | `src/components/AuthGuard.tsx` | `SignalRManager` |
| Global live toasts | `src/components/AuthGuard.tsx` | `conn.on("ReceiveActivity")`, `conn.on("ReceiveUrgentAlert")` |
| Page-level live events | `SightingsList.tsx`, `app/reports/page.tsx` | `connection.on("ReceiveLocation" / "ReportProcessed")` |
| Live indicator | `src/components/layout/ConnectionStatus.tsx` | `ConnectionStatus` |
| Upload photo | `src/lib/api-client.ts` | `uploadFile` |
| Report a sighting | `src/lib/use-report-sighting.tsx` | `useReportSighting().open / .modal` |
| Map (click to pick) | `src/components/MapInner.tsx` | `ClickHandler` (`useMapEvents`) |
| Report status thresholds | `src/components/reports/ReportStatus.tsx` | `reportStatus` (> 80 suspect, > 50 possible) |
| Design tokens | `app/globals.css` | `:root`, `[data-theme="dark"]`, `@theme inline` |
| Theme toggle | `src/lib/theme.ts` | `themeInitScript`, `useTheme` |
| Chart colors | `src/lib/use-token-colors.ts` | `useTokenColors` |
| Build-time env | `Dockerfile`, `docker-compose.build.yml` | `ARG NEXT_PUBLIC_*`, `frontend.build.args` |

## 3. Concepts to know

### Everything is client-side

| Usual Next.js habit | In this app |
|---|---|
| Server components fetch data | No. Every page starts with `"use client"` and fetches in `useEffect`. |
| `middleware.ts` protects routes | No middleware. `AuthGuard` (in the root layout) redirects in the browser. |
| Cookies / NextAuth session | JWT in `localStorage["token"]` (+ `refresh_token`, stored but never used). |
| `process.env.X` at runtime | Only `NEXT_PUBLIC_*`, **inlined at build time** (see below). |
| `next/image` | Plain `<img>` (`PersonPhoto`), because images are remote (fbi.gov, MinIO) and not configured in `next.config.ts`. |

Consequence: the server-rendered HTML contains only the "Checking your
session…" placeholder for protected pages (`AuthGuard` starts with
`isLoading = true`), and SEO does not matter here.

### Auth in the browser

```
login page ──POST /api/Auth/login──> { data: { access_token, refresh_token, ... } }
   └─ localStorage.token = access_token ─> router.push("/")
AuthGuard (every render of a non-/auth path)
   ├─ no token  -> router.push("/auth/login")
   └─ token     -> <SignalRProvider><SignalRManager token>…  (no expiry check)
authFetch -> Authorization: Bearer <token>
   └─ 401 -> remove token, window.location = /auth/login
```

- **Expiry**: tokens live 1 h (realm setting, security-checklist item 7).
  Nothing refreshes them; the first API call after expiry gets a 401 and sends
  the user to the login page. `AuthGuard` only checks that a token exists.
- **Roles**: `readRole()` decodes `realm_access.roles` with `jwt-decode`
  (no signature check, it's only for UI): `"ADMIN"` if present, else `"USER"`.
  The API enforces roles again; client checks are cosmetic.
- **`useRole` uses `useSyncExternalStore`** ([react.dev](https://react.dev/reference/react/useSyncExternalStore))
  with a server snapshot of `null`, so pre-rendered HTML never shows
  role-specific UI and there is no hydration mismatch. It subscribes to the
  `storage` event (changes from other tabs); same-tab changes are picked up on
  the next render because `getSnapshot` re-reads `localStorage`.

Full token flow, realm and roles: [auth-keycloak.md](auth-keycloak.md).

### The API envelope and `authFetch`

Backend responses are `ApiResponse<T>` (`src/types/api.ts`):
`{ data: T, message: string[], type: "Success" | "Warn" | "Error" }`
(see [backend.md → the response envelope](backend.md#the-layering-and-the-response-envelope)).

| Function | Use for | Notes |
|---|---|---|
| `fetchWithGeneric<T>(url, options)` | Anonymous calls (login) | Prefixes relative URLs with `NEXT_PUBLIC_API_URL`; 401 → redirect; non-2xx → `throw new Error(json.message.join(", "))`. |
| `authFetch<T>(url, options)` | Every JSON API call | Adds `Content-Type: application/json` and the bearer token, then calls `fetchWithGeneric`. Returns the whole envelope: read `.data`. |
| `authFetchFile(url, options)` | Binary downloads (PDF dossier) | Returns the raw `Response`; ignores `options.headers`. |
| `uploadFile(file)` | Photo upload | Plain `fetch` to the file API, returns `data.url`. Not authenticated with the JWT. |

`normalizeUrl` accepts `"/FbiWanted/1"`, `"FbiWanted/1"` or a full URL.

### SignalR in the browser

- `SignalRManager` (inside `AuthGuard`) creates **one** `HubConnection` with
  `accessTokenFactory: () => token`, `skipNegotiation: true`,
  `transport: WebSockets` and `withAutomaticReconnect()`, and publishes it via
  `setConnection`. Docs: [ASP.NET Core SignalR JavaScript client](https://learn.microsoft.com/aspnet/core/signalr/javascript-client).
- Global handlers live in the manager (`ReceiveActivity` → 10 km toast;
  `ReceiveUrgentAlert` → toast + `playAlertTone()`; the backend never sends
  `ReceiveUrgentAlert`). Note: `ReceiveActivity` shows a toast **without**
  sound, despite what some older notes say.
- Page handlers read `const { connection } = useSignalR()` and register in an
  effect with `connection.on(name, handler)` / cleanup `connection.off(name, handler)`.
  `connection` is `null` until the socket is connected, so the effect must
  depend on `connection`.
- The manager stays mounted across protected pages (the root layout doesn't
  remount), so navigation keeps the same socket. It is stopped on logout
  (navigation to `/auth/*` unmounts it) or token change.

Events the UI consumes:

| Event | Where | Payload used |
|---|---|---|
| `ReceiveActivity` | `AuthGuard.tsx` | string message |
| `ReceiveUrgentAlert` | `AuthGuard.tsx` | string (never sent by the backend) |
| `ReceiveLocation` | `SightingsList.tsx` | `Sighting` (filtered by `wantedPersonId`) |
| `ReportProcessed` | `app/reports/page.tsx` | `{ reportId, status }` → toast + reload |

### `NEXT_PUBLIC_*` are baked at build time

Next.js replaces `process.env.NEXT_PUBLIC_X` with the literal string during
`next build` (Next.js docs: "Environment Variables", section "Bundling
Environment Variables for the Browser"). In this repo:

| Variable | Set from (Docker) | Used in |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `${PUBLIC_URL}/api` | `api-client.ts` `BASE_URL` |
| `NEXT_PUBLIC_WEBSOCKETS_URL` | `${PUBLIC_URL}/hubs/surveillance` | `AuthGuard.tsx` (fallback `http://localhost:7002/hubs/surveillance`) |
| `NEXT_PUBLIC_FILE_API` | `${PUBLIC_URL}/upload` | `uploadFile` |
| `NEXT_PUBLIC_FILE_API_KEY` | `${API_KEY_SHARED}` | `uploadFile` (public in the bundle!) |

Chain: root `.env` / `.env.prod` → `docker-compose.build.yml`
(`frontend.build.args`) → `Dockerfile` `ARG` + `ENV` → `npm run build`.
`.dockerignore` excludes `.env*`, so a local `.env.local` never leaks into the
image. Changing any of these requires **rebuilding the image** (dev:
`scripts/dev-up.sh frontend`; prod: `release-build.sh` + `release-push.sh`,
where `PUBLIC_URL=https://$DOMAIN`). See
[Rebuilding a single service](../dev/local-setup.md#rebuilding-a-single-service)
and [Update and rollback](../prod/update-and-rollback.md#what-a-change-needs).

### Maps (react-leaflet)

- Leaflet touches `window` at import time, so map components are imported with
  `next/dynamic(() => import("./MapInner"), { ssr: false })` from a wrapper
  (`MapModal`, `RouteModal`, `app/my-location/page.tsx`). Never import
  `MapInner`/`RouteMapInner` statically from a page.
- Marker icons are CSS (`pinIcon(tone)`, `dotIcon` in `map-icons.ts`, styled by
  `.map-pin` / `.map-dot` in `globals.css`): no marker PNGs, no CDN.
- Tiles get a per-theme CSS filter (`.leaflet-tile` rules); dark mode inverts
  them.
- **Referrer policy**: `layout.tsx` sets `referrer: "no-referrer"` globally
  because fbi.gov blocks hotlinked images with a foreign `Referer`. OSM tiles
  *require* a Referer, so each `TileLayer` sets
  `referrerPolicy="strict-origin-when-cross-origin"`. Copy that prop to any new
  tile layer.
- Docs: [React Leaflet](https://react-leaflet.js.org/), [Leaflet](https://leafletjs.com/reference.html).

### Design tokens and theme

- `app/globals.css` defines semantic CSS variables (`--bg`, `--fg`, `--muted`,
  `--primary`, `--alert`, `--pending`, `--ok`, ...) on `:root` and overrides
  them under `[data-theme="dark"]`. `@theme inline` maps them to Tailwind
  colors, so you write `bg-surface text-muted border-border text-alert`.
  Never hard-code hex colors in components.
- Dark mode is a custom variant on `data-theme` (`@custom-variant dark`), not
  the OS media query. `themeInitScript` (inline in `<head>`) sets
  `data-theme` before paint from `localStorage["theme"]` or
  `prefers-color-scheme`; `suppressHydrationWarning` on `<html>` covers it.
- Libraries that need literal colors (recharts SVG attributes) use
  `useTokenColors()`, which reads the computed variables and recomputes on
  theme change.
- Docs: [Tailwind CSS theme variables](https://tailwindcss.com/docs/theme).

### UI primitives

- `cn(...)` joins class names (no `tailwind-merge`: later classes don't
  override earlier ones by specificity, so avoid conflicting utilities).
- `Button` (`variant`, `size`, `loading`) and `buttonClasses()` for links
  styled as buttons.
- `Modal` is a custom dialog (not `<dialog>`, which would hide toasts in the
  top layer): Esc, backdrop click, focus trap, scroll lock, stacked modals.
- `PageContainer` (in `AppShell.tsx`) is the `<main id="main">` wrapper every
  page uses; `PageHeader`, `EmptyState`, `Skeleton`/`LoadingStatus` cover the
  common page states.
- Toasts: `react-hot-toast`; `AppToaster` is mounted only inside the
  authenticated branch of `AuthGuard`, and `AlertToast` is the styled live-alert
  toast (`toast.custom((t) => <AlertToast t={t} title="...">...</AlertToast>)`).

## 4. Run and debug it yourself

### In Docker (default)

```bash
scripts/dev-up.sh frontend      # rebuild image (bakes NEXT_PUBLIC_*) + restart
scripts/dev-logs.sh frontend
curl http://localhost:13000/health   # direct (DEV_FRONTEND_PORT), bypasses nginx
```

Use the app through nginx: http://localhost:8088. Opening `:13000` directly
loads the UI, but its API URLs still point at `PUBLIC_URL` (8088).

### Without Docker (hot reload, the normal way to develop)

Follow [Local setup → Frontend](../dev/local-setup.md#frontend-fbi-frontend):
create `fbi-frontend/.env.local` pointing at `http://localhost:8088/...`
(backend, file API and nginx stay in Docker), then:

```bash
cd fbi-frontend
npm ci
npm run dev        # http://localhost:3000
npm run lint
npm run build      # catches type errors that dev mode tolerates
```

`example-env.txt` points at native ports (`7002`, `7005`) and an old key; the
`.env.local` in the local-setup doc is the one that works with the dev stack.
Changes to `.env.local` need a restart of `npm run dev`.

### Debugging

- **Browser devtools** is the main tool:
  - Network → Fetch/XHR: `Authorization` header, envelope `message` on errors.
  - Network → WS: the `surveillance?access_token=...` socket; the Messages tab
    shows SignalR frames (JSON separated by `\x1e`), e.g. `{"type":1,"target":"ReceiveLocation","arguments":[...]}`.
  - Application → Local Storage: `token`, `refresh_token`, `theme`. Delete
    `token` to test the redirect; paste it into a JWT decoder to check
    `realm_access.roles` and `exp`.
  - Console: `🟢 SignalR Connected (Stable)`, `SignalR Start Error: ...`,
    `Activitate primită: ...` (a `ReceiveActivity` arrived).
- **React DevTools**: inspect `SignalRProvider` to see whether `connection` is set.
- **VS Code**: a "JavaScript Debug Terminal" running `npm run dev` lets you
  set breakpoints in the TSX sources; or attach the browser debugger to
  `localhost:3000` (Next.js docs: "Debugging"). There is no committed
  `.vscode/launch.json`.
- **Docker logs** show little beyond the `next start` banner; the logic runs
  in the browser, so its errors are in the browser console.

### Check that it works

1. Log in at http://localhost:8088 (users: [Dev Keycloak](../dev/keycloak.md)).
2. Header shows "Live alerts on" (green dot) → SignalR connected.
3. Open a person, report a sighting with a photo → success toast; the new item
   appears in "Sightings" (via `ReceiveLocation`).
4. As ADMIN, `/reports` shows the report as Pending, then updated after
   `ReportProcessed`. Full walkthrough:
   [Testing face recognition](../dev/testing-face-recognition.md#through-the-ui).

## 5. Recipes

### 5.1 New page protected by role

Example: `/users` for admins.

1. `app/users/page.tsx` with `"use client"`. Logged-in protection is automatic
   (`AuthGuard` covers every path not starting with `/auth`).
2. For admins, wrap the content like `app/reports/page.tsx` does:
   ```tsx
   export default function UsersPage() {
     return <AdminGuard><UsersPageContent /></AdminGuard>;
   }
   ```
   Put the hooks and fetches in `UsersPageContent`, so a USER never triggers
   the admin API calls.
3. Layout: `<PageContainer>` + `<PageHeader overline="Admin" title="..." />`.
4. Nav: add `{ href: "/users", label: "Users", icon: ..., adminOnly: true }`
   to `NAV` in `AppShell.tsx` (`lucide-react` icon).
5. The backend endpoint must carry `[Authorize(Roles = nameof(Role.ADMIN))]`;
   the client guard is not security.
6. A public page must live under `/auth/` or you must extend `isPublicPage` in
   `AuthGuard.tsx` and the `/auth` check in `AppShell`.

### 5.2 New API call with `authFetch`

Example: the admin users list (`GET /api/Auth/users`).

1. Type in `src/types/` (match the C# DTO; property names are camelCase in JSON).
2. Helper in `src/lib/api-client.ts`:
   ```ts
   export function getUsers(page = 1, size = 10) {
     const params = new URLSearchParams({ PageNumber: String(page), PageSize: String(size) });
     return authFetch<PaginatedUsers>(`/Auth/users?${params}`);
   }
   ```
   Query parameter names are PascalCase (`PageNumber`, `PageSize`, `Search`)
   because they bind to C# properties (binding is case-insensitive, but keep
   the existing style).
3. Call it in an effect, keep `loading` / `error` state, render
   `Skeleton` / `EmptyState variant="error"` like `app/reports/page.tsx`.
4. Read `result.data`. Also check `result.type` / `data.isSuccess` where the
   backend can return 200 on failure (see section 6).
5. For POST: `authFetch(url, { method: "POST", body: JSON.stringify(dto) })`.
   Don't pass `FormData` to `authFetch`: it forces `Content-Type: application/json`.
6. New backend endpoint? See [backend.md → New endpoint](backend.md#51-new-endpoint).

### 5.3 New UI component

1. File in `src/components/ui/MyThing.tsx`; no `"use client"` unless it uses
   hooks or event handlers.
2. Accept `className` and spread native props, join with `cn(base, variant, className)`
   (see `Card.tsx`, `Badge.tsx`).
3. Colors only from tokens (`bg-surface`, `text-muted`, `border-border`,
   `bg-alert-soft`, ...). Variants as a `Record<Variant, string>` map
   (`Button.tsx`, `Badge.tsx`).
4. New token? Add it to `:root` **and** `[data-theme="dark"]` and map it in
   `@theme inline` in `globals.css`. If charts need it, add it to `TOKENS` in
   `use-token-colors.ts`.
5. Accessibility conventions already in use: `aria-hidden` on decorative icons,
   visible focus via the global `:focus-visible`, `role="status"` for loading,
   `motion-safe:` for animations.

### 5.4 Listen to a SignalR event

Example: `UserRegistered` sent by the backend to the `Admins` group.

1. In the page/component:
   ```tsx
   const { connection } = useSignalR();
   useEffect(() => {
     if (!connection) return;
     const onRegistered = (p: { username: string }) => toast.success(`New user ${p.username}`);
     connection.on("UserRegistered", onRegistered);
     return () => connection.off("UserRegistered", onRegistered);
   }, [connection]);
   ```
2. Always pass the same handler reference to `off` (otherwise you remove other
   listeners or none).
3. If the handler calls a function that reads state (paging, filters), keep it
   fresh: add the state to the deps or use a ref. `app/reports/page.tsx`
   currently gets this wrong (section 6).
4. App-wide event (toast on any page)? Register it in `SignalRManager` in
   `AuthGuard.tsx`, with `conn.off(name)` before `conn.on` and in the cleanup.
5. Event name and payload must match the backend `SendAsync("Name", payload)`
   exactly; payload properties arrive camelCase. Server side:
   [backend.md → New SignalR event](backend.md#55-new-signalr-event).

### 5.5 New `NEXT_PUBLIC_*` variable

Example: `NEXT_PUBLIC_MAP_TILE_URL`.

1. Use it in code as `process.env.NEXT_PUBLIC_MAP_TILE_URL` (literal property
   access; dynamic access like `process.env[name]` is not inlined).
2. `fbi-frontend/Dockerfile` (builder stage): `ARG NEXT_PUBLIC_MAP_TILE_URL`
   and `ENV NEXT_PUBLIC_MAP_TILE_URL=$NEXT_PUBLIC_MAP_TILE_URL`.
3. `docker-compose.build.yml` → `frontend.build.args`: add it, derived from a
   root variable (`${MAP_TILE_URL:-https://...}`) or from `PUBLIC_URL`.
4. Root `.env.example` and `.env.prod.example` if it's a new root variable;
   document it in [Environment variables](../dev/environment.md).
5. `example-env.txt` and the `.env.local` snippet in
   [Local setup](../dev/local-setup.md#frontend-fbi-frontend).
6. Rebuild: `scripts/dev-up.sh frontend`. Prod: `release-build.sh` reads it
   from the PC's `.env.prod`. Never put secrets here: the value is readable in
   the JS bundle.

### 5.6 New map feature

Example: show all recent sightings on the my-location map.

1. Create a client-only inner component `src/components/SightingsMapInner.tsx`
   (`MapContainer`, `TileLayer` with the same `url`, `attribution` and
   `referrerPolicy="strict-origin-when-cross-origin"` as `MapInner`).
2. Import it with `dynamic(() => import(...), { ssr: false, loading: () => <Skeleton .../> })`
   from the page or a modal wrapper.
3. Give the container an explicit height (`h-72`, or `fill` in a `Modal`);
   Leaflet renders nothing in a 0-height box.
4. Markers: `pinIcon("alert" | "pending" | "muted" | "primary")` or `dotIcon`;
   new tones = a `data-tone` rule in `globals.css`.
5. Use `useMapEvents` inside a child of `MapContainer` for clicks (see
   `ClickHandler`).
6. Reverse geocoding: reuse the debounced Nominatim call pattern in
   `MapModal` (Nominatim has a usage policy with rate limits; don't call it per
   keystroke).

### 5.7 Show the analysis result to the reporter

The backend sends `ReportProcessed` to everyone; only `/reports` listens.

1. In `useReportSighting.handleSubmit`, keep the report id (the backend
   currently returns only `OperationStatus`; it would need to return the id:
   backend change).
2. Listen to `ReportProcessed` in a component that lives across pages
   (`SignalRManager`) and toast when `reportId` matches.
3. Better long-term: target the reporter only (backend
   `Clients.Client(...)`), see [backend.md](backend.md#55-new-signalr-event).

## 6. Pitfalls and couplings

- **`NEXT_PUBLIC_*` need a rebuild.** Changing `PUBLIC_URL`, `DOMAIN` or
  `API_KEY_SHARED` and restarting the container does nothing. Prod images are
  built on the PC with `PUBLIC_URL=https://$DOMAIN`; an image built for one
  domain calls that domain forever.
- **Upload key equality and exposure.** `NEXT_PUBLIC_FILE_API_KEY` must equal
  the file API's `ApiKey` (both come from `API_KEY_SHARED` in Docker; copy it
  by hand into `.env.local`). It is public in the bundle:
  [security checklist #1](../prod/security-checklist.md#1-upload-api-key-is-public-next_public_file_api_key--pending),
  and [file-api.md](file-api.md).
- **Client guards are cosmetic.** `AdminGuard`, `NAV.adminOnly` and
  `useRole` read an unverified JWT. Every protection must exist in the backend.
- **Role names are strings** (`"ADMIN"`): renaming the Keycloak role or the
  backend `Role` enum breaks `readRole`.
- **API contract is by hand.** Types in `src/types/` mirror C# DTOs with no
  generator. A renamed C# property silently becomes `undefined` in the UI.
  `wanted-person.ts` even declares `WantedPersonDetail` twice (merged by
  TypeScript; harmless but confusing).
- **Backend 200-on-failure.** `report-location` can return HTTP 200 with
  `data.isSuccess = false` (TODO.md known bug); `useReportSighting` ignores
  `data` and shows the success toast anyway.
- **WebSockets only.** `skipNegotiation: true` + `HttpTransportType.WebSockets`
  disables the long-polling fallback, even though nginx is configured for it. A
  proxy that blocks WebSockets means no live updates at all.
- **Stale token in SignalR.** `accessTokenFactory` returns the token captured
  at mount. The initial `start()` is not retried on failure
  (`withAutomaticReconnect` only covers drops after a successful start); the
  indicator shows "Live alerts off" until a reload.
- **Referrer policy.** Removing `referrer: "no-referrer"` breaks fbi.gov
  photos; a new `TileLayer` without its own `referrerPolicy` gets 403 tiles.
- **Leaflet and SSR.** A static import of a Leaflet component crashes the
  build/SSR with `window is not defined`.
- **`authFetch` always sends JSON headers**, and `authFetchFile` drops
  `options.headers`. Use plain `fetch` (or extend the helpers) for other content
  types.
- **Mixed language.** Comments and console logs are often Romanian; UI copy is
  English. Keep UI text English.
- **Dockerfile copies all `node_modules`** into the runtime stage (no
  `output: "standalone"`), so the image is larger than needed.

### Known bugs (not fixed)

| Bug | Where | Effect |
|---|---|---|
| Stale page in the `ReportProcessed` handler | `app/reports/page.tsx`, effect with deps `[connection]` calling `loadData` | The handler keeps the `loadData` closure from mount (page 1, size 10). After an analysis finishes while the admin is on page 3 or uses page size 50, the table is replaced with page 1 / 10 rows while the pagination still says page 3. |
| Non-JSON error bodies become JSON parse errors | `src/lib/api-client.ts` `fetchWithGeneric` calls `response.json()` before checking `response.ok` | A 403 from `[Authorize]` (empty body), a 413/502 HTML page from nginx, etc. throw `SyntaxError: Unexpected end of JSON input` / `Unexpected token '<'` instead of a useful message; the login page and stats page display that text to the user. |

Already fixed (from git history), so you recognise them if they come back:

| Problem | Fix |
|---|---|
| fbi.gov photos never loaded (hotlink protection, 403) | `74a70bf`: `metadata.referrer = "no-referrer"` |
| OSM tiles answered 403 "Access blocked" after that | `349379d`: `referrerPolicy` on each `TileLayer` |
| `/` was treated as public: no 10 km toasts on the main page, a second socket after `/saved → / → /saved` | `9e7e3e8`: only `/auth/*` is public; the manager stops its connection on unmount and re-registers handlers with `off` first |
| A USER opening `/stats` or `/reports` got 403 errors / a blank page | `c15ada9`: `AdminGuard` |
| Urgent alert was always silent (`/sounds/alarm.mp3` didn't exist) | `a4c70b1`: `playAlertTone()` (Web Audio) |
| Hooks after an early return in `ReportDetailsModal`, 19 eslint errors | `5dde35e` |
| Reports without a photo were sent as `"no image"` | `5b822d9`: `fileUrl: null` (plus backend change) |
| `GET /api/Users` 400 for users without a saved location | `5333859` (backend): `data: null`, my-location leaves the map unset |

## 7. Troubleshooting

| Symptom | Likely causes | How to check | Fix |
|---|---|---|---|
| Stuck on "Checking your session…" | JS error before the effect runs; redirect loop | Console errors | Fix the error; clear `localStorage` |
| Always sent back to `/auth/login` | Token expired (1 h) or rejected (401) | Network: which call returned 401; decode `exp` | Log in again ([backend.md troubleshooting](backend.md#7-troubleshooting) for wrong `Keycloak:Authority`) |
| Login shows "Credențiale invalide." or "Autentificarea nu este disponibilă..." | Wrong credentials; client secret mismatch / Keycloak down; username > 10 chars | Backend log `Login esuat pentru ...` (raw Keycloak error) | [Troubleshooting → Login fails with 400](../dev/troubleshooting.md#login-fails-with-400) |
| Calls go to `localhost:7002` / wrong domain in prod | Image built with the wrong `PUBLIC_URL` or without build args | Devtools Network; `grep -r "localhost" .next/static` inside the image | Rebuild the image (`release-build.sh` with the right `.env.prod`) |
| "Live alerts off" | WS blocked or 401; token expired at mount | Network → WS status; console `SignalR Start Error` | Check nginx `/hubs/` ([nginx-and-tls.md](nginx-and-tls.md)); log in again |
| Live updates missing on one page only | Handler registered before `connection` existed, wrong event name, missing `off` | `connection.on` effect deps; compare names with backend | Depend on `connection`; align names |
| Duplicate toasts per event | Handler registered twice without `off` | Count `.on(` for that event | Register in one place; clean up in the effect |
| Upload fails 401/403 | `NEXT_PUBLIC_FILE_API_KEY` ≠ `API_KEY_SHARED` | Request header `X-Api-Key` vs `.env` | Rebuild frontend ([Troubleshooting](../dev/troubleshooting.md#upload-returns-401403)) |
| Upload fails 413 | Photo > `UPLOAD_MAX_SIZE` | Response status | [Upload fails with 413](../dev/troubleshooting.md#upload-fails-with-413) |
| Sighting photo broken | Wrong `FILES_PUBLIC_URL`, old URL after domain change | Open the `fileUrl` directly | [Photo URL doesn't load](../dev/troubleshooting.md#photo-url-doesnt-load-in-the-browser), [file-api.md](file-api.md) |
| Wanted photos broken | `no-referrer` removed, fbi.gov down | Image request `Referer` header | Restore `metadata.referrer` |
| Map grey / tiles 403 | `TileLayer` without `referrerPolicy`; container height 0 | Tile request status; element height | Add the prop; give the container a height |
| `window is not defined` in build | Leaflet imported statically | Stack trace | `dynamic(..., { ssr: false })` |
| Admin pages say "Not authorized" for an admin | Token issued before the role was assigned | Decode `realm_access.roles` | Log out and in again |
| `npm run build` fails in Docker on Windows | Host `node_modules` copied into the image | Build log (native modules) | [Frontend build fails on Windows](../dev/troubleshooting.md#frontend-build-fails-on-windows-with-native-module-errors) |
| Charts unreadable after theme switch | Hard-coded colors | Component source | Use `useTokenColors()` |

## 8. Improvement roadmap

Ordered by value / effort. Effort: S = hours, M = a day or two, L = several days.

| # | Item | Why | Effort | Where to start |
|---|---|---|---|---|
| 1 | Fix the stale `ReportProcessed` handler | Wrong page shown after each analysis | S | `app/reports/page.tsx`: keep `pageNumber`/`pageSize` in a ref, or add them to the effect deps |
| 2 | Robust `fetchWithGeneric` | Parse errors instead of messages; 403 not handled | S | Check `response.ok` and `content-type` before `json()`; map 403 to "Not authorized" |
| 3 | Token refresh (security #7) | Users are kicked out every hour | M | Needs backend `POST /Auth/refresh` ([backend.md roadmap 17](backend.md#8-improvement-roadmap)); then in `fetchWithGeneric` retry once on 401 with the new token; update `accessTokenFactory` to read `localStorage` each time |
| 4 | Check `exp` in `AuthGuard` | Expired token = broken SignalR until the first 401 | S | Decode with `jwt-decode` and redirect when `exp * 1000 < Date.now()` |
| 5 | Uploads behind auth (security #1) | Public upload key | M–L | Coordinated with backend/file API: see [file-api.md roadmap](file-api.md#8-improvement-roadmap); then `uploadFile` uses the JWT and drops `NEXT_PUBLIC_FILE_API_KEY` |
| 6 | Check `data.isSuccess` / `type` after mutations | Success toast on server failure | S | `use-report-sighting.tsx`, `saveFavourite` callers |
| 7 | Generate API types | Hand-written types drift from C# DTOs | M | Swagger is on in dev (`/swagger/v1/swagger.json`, unverified path); use an OpenAPI → TS generator, replace `src/types/*` |
| 8 | Data-fetching library | Each page re-implements loading/error/paging; stale closures | M | TanStack Query or SWR; invalidate queries from SignalR handlers |
| 9 | Long-polling fallback | No live updates behind WS-blocking proxies | S | Remove `skipNegotiation` and the transport restriction in `SignalRManager` |
| 10 | Smaller image | Faster release push to the VPS | S | `output: "standalone"` in `next.config.ts`, copy `.next/standalone` + `.next/static` + `public`, `CMD ["node", "server.js"]` |
| 11 | Tests | None exist | M | Vitest + Testing Library for `reportStatus`, `readRole`, `normalizeUrl`; Playwright for login → report flow against the dev stack |
| 12 | Clean-ups | Less confusion | S | Duplicate `WantedPersonDetail`, unused `refresh_token`, `accessToken` fallback in `getStoredToken`, the `loading` flag in `my-location` that is reset before the fetch resolves, Romanian logs, `example-env.txt` values |

## 9. Exercises

1. **Fix the reports page bug.** Reproduce it (admin on page 2 with 10 items
   per page, report a sighting with a photo from another tab), then fix it.
   *Hints:* which `loadData` does `handleReportProcessed` close over? A
   `useRef` that you update on every render is one way; adding deps to the
   effect is another (what happens to the listener then?).
2. **Admin users page.** Build `/users` listing `GET /api/Auth/users` with
   pagination (recipes 5.1 + 5.2).
   *Hints:* the response is `ApiResponse<PaginatedResponse<UserResponse>>`;
   look at the C# types in `fbi-backend/models` and `utils/PaginatedResponse.cs`;
   reuse `Table` and `Pagination`.
3. **Live toast for your own report.** When the analysis of a report you sent
   finishes, show a toast on whatever page you are on.
   *Hints:* recipe 5.7; start with the frontend-only version (remember the ids
   you reported in memory, compare in `SignalRManager`), then think about what
   the backend should return.
4. **Expired-token UX.** Make an expired token redirect to the login page
   before any request fails, and show "Your session expired" there.
   *Hints:* `jwt-decode` is already a dependency; pass a query parameter to
   `/auth/login`; test by editing `exp`… which you can't without breaking the
   signature, so how do you test it?
5. **New token, both themes.** Add a `--info` color (light and dark), a
   `Badge` tone using it, and use it for "Possible match" in `reportStatus`.
   *Hints:* three places in `globals.css`; `BadgeTone` union + `tones` map;
   check contrast in both themes.
