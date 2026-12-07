# Backend — NestJS (`fbi-backend-nestjs/`)

The **active main API** of the project, built with **NestJS 11**, **TypeScript**, **TypeORM**, **`amqplib`**, **`ws`**, **`pdfkit`**, and **Jest** (replacing the legacy `.NET 9` backend `fbi-backend/`).

> **Active & default backend:** All new backend development happens in
> `fbi-backend-nestjs/`, which is the default `backend` build context in
> `docker-compose.build.yml` (used by `scripts/dev-up.sh`, `scripts\dev-up.ps1`,
> and `scripts/release-build.sh`). The legacy `.NET 9` backend (`fbi-backend/`,
> see [backend.md](backend.md)) is kept frozen temporarily as a fallback via
> `scripts/dev-up.sh --dotnet` / `scripts\dev-up.ps1 -DotNet`.

## Why we switched to NestJS

- **Single language across the web stack (TypeScript)** — `fbi-frontend` (Next.js) and the main API share one language, toolchain (`npm`, ESLint, Prettier, TS), and mental model, cutting C# ↔ TypeScript context-switching and opening the door to shared DTO/contract types.
- **Clean slate without unused legacy dependencies** — drops unused integrations wired into `fbi-backend/` (Stripe, Supabase initialized at startup, MailKit, AutoMapper without profiles).
- **Modular structure + unit tests from day one** — isolated domain modules with Jest tests (`*.spec.ts`) right out of the box (the `.NET` backend had no automated test suite).
- **Direct, transparent integrations** — raw `amqplib` on RabbitMQ (no MassTransit `queue:` prefix / raw-serializer surprises against `python-ai`) and a small, explicit SignalR JSON v1 WebSocket gateway.
- **Zero-risk incremental cutover** — drop-in compatible with PostgreSQL, Keycloak, `python-ai`, and `fbi-frontend`.

## 1. What it does and where it sits

Same role and external contract as `fbi-backend/` (port `7002`, behind nginx `/api/` and `/hubs/`):

| Talks to | Direction | How |
|---|---|---|
| Browser (frontend) | in | HTTP `/api/*` via nginx, JWT in `Authorization: Bearer` |
| Browser (frontend) | out | Native `ws` gateway (`SurveillanceGateway`) speaking SignalR JSON Hub Protocol v1 on `/hubs/surveillance` + `/hubs/surveillance/negotiate` |
| PostgreSQL | out | TypeORM (`pg`), `migrationsRun: true`, `synchronize: false`, exact EF Core PascalCase table/column names |
| Keycloak | out | Password grant token endpoint (login), Admin REST API (users), JWKS (`jwks-rsa` + `jsonwebtoken`) |
| RabbitMQ | out | `amqplib` publishing `{ message: { reportId, imageUrl } }` to `RABBITMQ_QUEUE_ANALYSIS` (`face-analysis-queue`) |
| RabbitMQ | in | `amqplib` consumer reading `{ reportId, success }` from `RABBITMQ_QUEUE_FINISHED` (`analysis-finished-queue`) |
| `api.fbi.gov` | out | Scheduled 24 h scraper (`FbiScraperService`, `@nestjs/schedule`) |
| `python-ai` | out (optional) | `FaceRecognitionService` (`POST /fast-search`) |

```mermaid
flowchart LR
    browser([Browser]) -- "REST /api (JWT)" --> be["backend-nestjs"]
    be -- "WS SignalR JSON v1" --> browser
    be -- TypeORM --> db[(Postgres)]
    be -- "JWKS, password grant, admin API" --> kc[Keycloak]
    be -- "amqplib envelope" --> q1[[face-analysis-queue]]
    q2[[analysis-finished-queue]] -- "raw JSON" --> be
    be -- "every 24 h" --> fbi([api.fbi.gov])
    q1 --> ai[python-ai]
    ai --> q2
    ai -- raw SQL --> db
```

## 2. File map

| Path | What it is |
|---|---|
| `src/main.ts` | Bootstrap: `trust proxy`, 50 MB body limit, CORS, `WsAdapter`, global `ValidationPipe` shaping errors into `ApiResponse`, `GlobalExceptionFilter`, Swagger at `/swagger` in dev. |
| `src/app.module.ts` | Root module: `ConfigModule`, `ScheduleModule`, `TypeOrmModule` (`migrationsRun: true`, `synchronize: false`), feature modules. |
| `src/app.controller.ts` | Healthcheck (`GET /health`) and root check. |
| `src/config/configuration.ts` | Dual config loader: reads standard NestJS env vars (`.env.example`) **and** falls back to `.NET` `Section__Key` env vars from `docker-compose.yaml`. Tested in `configuration.spec.ts`. |
| `src/auth/` | `AuthController`, `AuthService` (Keycloak login/register/users), `KeycloakJwtService` (JWKS verification + `realm_access.roles`), `JwtAuthGuard`, `RolesGuard`. |
| `src/wanted-persons/` | `WantedPersonsController`, `WantedPersonsService` (tested in `wanted-persons.service.spec.ts`), `WantedPersonsMapper`, `PdfDossierGenerator` (`pdfkit`), DTOs. |
| `src/users/` | `UsersController`, `UsersService` (get/set home coordinates for 10 km alerts). |
| `src/surveillance/` | `SurveillanceGateway` (tested in `surveillance.gateway.spec.ts`), `SurveillanceNegotiateController`, `ConnectionMappingService`. |
| `src/messaging/` | `RabbitMqService` (`amqplib` publisher + consumer with reconnect handling). |
| `src/scraper/` | `FbiScraperService` (24 h sync + `SCRAPER_RUN_AT_STARTUP`: `auto` \| `always` \| `never`). |
| `src/face-recognition/` | `FaceRecognitionService` (HTTP client wrapper for `python-ai`). |
| `src/database/` | `data-source.ts`, TypeORM `entities/` (PascalCase table & column names matching EF Core), `migrations/1700000000000-InitialFbiSchema.ts`, `transformers/numeric.transformer.ts`. |
| `src/common/` | `ApiResponse`, `PaginatedQueryDto` (tested), `PaginatedResponse`, `GlobalExceptionFilter`, `Role`, `ReportStatus`, `@CurrentUser`, `@Roles`. |
| `Dockerfile` | Multi-stage Node 22 build (`npm ci` + `nest build` → slim runtime). |
| `docker-compose.build.yml` (repo root) | Builds `fbi-backend-nestjs/` as the default `backend` image (`${IMAGE_PREFIX}/backend:<tag>`) for dev and prod releases. |

## 3. Key implementation details

### SignalR compatibility without ASP.NET Core

`fbi-frontend` uses `@microsoft/signalr` unchanged. To stay 100% drop-in compatible:

- `SurveillanceNegotiateController` handles `POST /hubs/surveillance/negotiate` so the SignalR client negotiates WebSockets cleanly.
- `SurveillanceGateway` (using `@nestjs/platform-ws` / `ws`) parses and emits SignalR JSON Hub Protocol v1 frames terminated by ASCII Record Separator (`\x1e`): handshake (`{"protocol":"json","version":1}`), 15 s keep-alive pings (`{"type":6}`), and invocation messages (`{"type":1,"target":"ReceiveLocation"|"ReceiveActivity"|"ReportProcessed","arguments":[...]}`).
- Auth reads `access_token` from the WebSocket query string and verifies it via `KeycloakJwtService`, mapping `sub` → sockets in `ConnectionMappingService`.

### RabbitMQ wire compatibility with `python-ai`

`face-recog-microservice/main.py` expects MassTransit's JSON envelope on `face-analysis-queue`:

```json
{ "message": { "reportId": 123, "imageUrl": "http://..." } }
```

`RabbitMqService` publishes that exact envelope via `amqplib` and consumes plain JSON `{ "reportId": 123, "success": true }` from `analysis-finished-queue`, then broadcasts `ReportProcessed` through `SurveillanceGateway`.

### Dual environment variables

Because `docker-compose.yaml` injects `.NET`-style keys (`ConnectionStrings__DefaultConnection`, `Keycloak__*`, `RabbitMq__*`, `Scraper__RunAtStartup`), `src/config/configuration.ts` parses both those and standard NestJS keys (`DB_*`, `KEYCLOAK_*`, `RABBITMQ_*`, `SCRAPER_RUN_AT_STARTUP`). No root `.env` changes are needed to flip between backends.

## 4. Run, test and debug

### Inside Docker Compose

```bash
# Git Bash / Linux
scripts/dev-up.sh                      # full stack with NestJS backend (default)
scripts/dev-up.sh backend              # rebuild + restart NestJS backend only
scripts/dev-logs.sh backend            # tail backend logs

# Legacy .NET fallback
scripts/dev-up.sh --dotnet backend
```

```powershell
# Windows PowerShell
.\scripts\dev-up.ps1
.\scripts\dev-up.ps1 backend

# Legacy .NET fallback
.\scripts\dev-up.ps1 -DotNet backend
```

### Natively (against Docker infra)

```bash
scripts/dev-up.sh db keycloak rabbitmq minio
cd fbi-backend-nestjs
cp .env.example .env
npm install
npm run start:dev      # http://localhost:7002, Swagger at /swagger
```

### Unit tests & build

```bash
cd fbi-backend-nestjs
npm test               # Jest unit tests
npm run test:cov       # coverage report
npm run build          # TypeScript -> dist/
```

## 5. Pitfalls and couplings

- **Legacy `.NET` fallback:** `fbi-backend/` is frozen, but if you still need to fall back to it during transition, mirror any table/column changes in EF Core (`fbi-backend/Migrations/`). Always keep `face-recog-microservice/main.py` in sync if a migration touches `"WantedPersons"`, `"WantedImages"`, `"LocationWantedPersons"`, or `"PersonMatchResults"`.
- **PascalCase identifiers:** Never change TypeORM entity `@Entity('WantedPersons')` or `@Column({ name: '...' })` casings to snake_case — doing so breaks compatibility with existing EF Core databases and `python-ai`'s raw SQL.
- **Production release scripts:** `docker-compose.build.yml` builds `fbi-backend-nestjs/` as `${IMAGE_PREFIX}/backend:<tag>`, so `scripts/release-build.sh` and `scripts/release-push.sh` package and deploy NestJS automatically.
