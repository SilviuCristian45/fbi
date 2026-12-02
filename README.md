# Martor

A web app for browsing the public FBI wanted list, reporting sightings on a map with a photo, and running face recognition in the background with real-time alerts.

*Martor* (Romanian for *witness*) is a personal portfolio project built for learning and demonstration — it is **not** affiliated with the Federal Bureau of Investigation. All wanted-person records come from the public FBI Wanted API.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Docker Compose](https://img.shields.io/badge/docker--compose-ready-2496ED.svg)

## Walkthrough

![Martor walkthrough — signing in, searching the wanted list, reporting a sighting with a photo on the map, real-time SignalR alerts, DeepFace match results, and admin statistics](docs/assets/martor-demo.gif)

*Signing in, searching the catalog, reporting a sighting on the map with a photo, receiving live proximity alerts, inspecting the DeepFace match report, and checking the admin dashboard. [Watch the full 720p MP4 version](docs/assets/martor-demo.mp4).*

## What it does

- **Public wanted catalog** — A background job pulls wanted persons daily from the FBI API, complete with photos, aliases, rewards, and case details. Users can search, paginate, bookmark people to watch, and export PDF dossiers.
- **Map-based sighting reports** — Drop a pin on an OpenStreetMap map (with automatic reverse geocoding), add a short note, and attach a photo. Each person's page keeps a live sighting feed and a route map across all reported points.
- **Asynchronous face recognition** — Uploaded photos go to S3-compatible storage and are queued on RabbitMQ. A Python worker embeds the face with DeepFace (Facenet), matches it by cosine distance against an index of known fugitives, and stores the top candidates in PostgreSQL.
- **Real-time updates & proximity alerts** — Over SignalR, open browsers see new sightings as they arrive, watch pending face analyses flip to completed without refreshing, and get a live toast alert whenever a sighting is reported within 10 km of their saved home location.
- **Role-based access & admin views** — Keycloak handles authentication (`USER` and `ADMIN` roles). Admins also get the field-reports table with side-by-side AI match breakdowns and a statistics dashboard.

## How it fits together

Running TensorFlow inside a web API request would tie up threads and make uploads feel sluggish, so the photo pipeline is split across a file upload service, RabbitMQ, and a dedicated Python worker:

```mermaid
flowchart LR
    browser([Browser]) -- HTTPS --> nginx[nginx]
    nginx --> frontend[Next.js frontend]
    nginx -- "/api, /hubs" --> backend[.NET API + SignalR]
    nginx -- "/upload" --> fileapi[.NET file API]
    nginx -- "/files" --> s3[(S3 storage<br/>Silo / MinIO)]
    fileapi --> s3
    backend --> db[(PostgreSQL)]
    backend --> kc[Keycloak]
    backend -- AnalyzeFaceCommand --> mq[(RabbitMQ)]
    mq --> ai[Python AI<br/>DeepFace]
    ai -- match results --> db
    ai -- analysis finished --> mq
    mq --> backend
```

A walkthrough of the entire sighting → face recognition → SignalR flow, along with every container, port, and nginx route, lives in [docs/architecture.md](docs/architecture.md).

## Stack

| Layer | What's used |
|---|---|
| Backend API | .NET 9 (`fbi-backend/`, default: ASP.NET Core, EF Core, MassTransit, SignalR, FluentValidation, QuestPDF) **or** drop-in **NestJS 11 / TypeScript** (`fbi-backend-nestjs/`: TypeORM, `amqplib`, SignalR-compatible WebSocket gateway, `pdfkit`, Jest) |
| Frontend | Next.js 16 (App Router), React 19, Tailwind CSS 4, react-leaflet, Recharts |
| AI worker | Python 3.11, FastAPI, DeepFace (Facenet), TensorFlow, pika |
| File API | .NET 10 minimal API, AWS S3 SDK |
| Identity | Keycloak 26 (OIDC, `USER` & `ADMIN` roles) |
| Messaging | RabbitMQ 3.13 |
| Storage | PostgreSQL 17, S3-compatible object storage ([Silo](docs/prod/requirements.md#why-silo-and-not-miniominio), a MinIO-compatible fork) |
| Edge & Ops | nginx (Let's Encrypt TLS in prod), Docker Compose (base + dev/prod overlays), bash & PowerShell scripts |

## Running locally

You only need **Docker** (Docker Desktop on Windows/macOS) and **Git**.

```bash
git clone <repo-url> fbi && cd fbi
cp .env.example .env
scripts/dev-up.sh            # Windows PowerShell: .\scripts\dev-up.ps1
```

To run the drop-in **NestJS / TypeScript** backend instead of the .NET one (we are migrating incrementally to keep TypeScript across both frontend and backend while keeping `fbi-backend/` intact for now — see [fbi-backend-nestjs/README.md](fbi-backend-nestjs/README.md)):

```bash
scripts/dev-up.sh --nestjs   # Windows PowerShell: .\scripts\dev-up.ps1 -NestJS
```

The first build takes a few minutes — the Python image bakes in TensorFlow and the Facenet weights so nothing is downloaded at runtime.

Once the containers are healthy:

1. Create an account in Keycloak at `http://localhost:18080/admin/` under the `dotnet` realm ([step-by-step guide](docs/dev/keycloak.md)).
2. Open the app at **http://localhost:8088** and sign in.
3. Build the face index once the initial FBI import finishes (usually a couple of minutes after first boot):

```bash
scripts/sync-faces.sh --dev --full
```

The catalog lists every imported wanted person, while the face index focuses on fugitives (the first 100 by default, configurable via `SYNC_MAX_PERSONS` and `SYNC_INCLUDE_CLASSIFICATIONS` — see [local setup notes](docs/dev/local-setup.md#required-after-the-first-start-fbi-import-then-the-face-index)).

## Documentation

The repo keeps its deeper guides in `docs/`:

| Guide | What's inside |
|---|---|
| [Architecture](docs/architecture.md) | Diagrams, service/port map, the full sighting → AI → SignalR sequence, nginx routing, and the Python ↔ EF Core table contract |
| [Development](docs/dev/README.md) | Local Docker & per-service setup, env vars, Keycloak setup, EF migrations, manual AI testing, troubleshooting |
| [Production](docs/prod/README.md) | VPS sizing, DNS, TLS, building/pushing images from a workstation, SSH tunnels for admin consoles, backups, rollback, security checklist |
| [Component roadmaps](docs/roadmaps/README.md) | Per-component maintainer guides (file maps, recipes, pitfalls, and improvement ideas) |

If you prefer browsing them as rendered HTML with working Mermaid diagrams, run `scripts/build-docs.sh` (or `.ps1`) and open `docs/html/index.html`.

## Project structure

```text
fbi-backend/               .NET 9 main API (default; REST, SignalR hub, EF Core migrations, FBI scraper)
fbi-backend-nestjs/        NestJS 11 / TypeScript drop-in replacement API (TypeORM, amqplib, WS SignalR gateway, Jest)
fbi-frontend/              Next.js 16 web UI (Martor)
face-recog-microservice/   Python face-recognition worker (RabbitMQ consumer + FastAPI)
fbi-media-service/         .NET 10 media upload service (S3)
nginx/                     nginx image, snippets, and dev/prod config templates
keycloak/                  realm export imported on first start
postgres-init/             creates the Keycloak database on a fresh volume
scripts/                   dev & prod helper scripts (up, deploy, SSL, backup, restore, face sync)
docs/                      architecture, dev/prod guides, roadmaps, and demo assets
docker-compose.yaml        shared base compose file (paired with dev, prod, or docker-compose.nestjs.yml overlays)
```

## License

MIT — see [LICENSE](LICENSE).

---

Built by Silviu Dinca.
