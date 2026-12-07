# Component roadmaps

One guide per component, for maintaining and extending the project on your
own. The existing guides answer "how do I run / deploy it"
([Development](../dev/README.md), [Production](../prod/README.md),
[Architecture](../architecture.md)). These guides answer **"how does it work,
and how do I change it safely"**.

They assume a TypeScript developer: Next.js/React are known, while C#/.NET,
Python, Keycloak, RabbitMQ and ops get analogies with TypeScript/Node.

## Index

| Guide | Component | Stack | Read it when you... |
|---|---|---|---|
| [frontend.md](frontend.md) | `fbi-frontend/` | Next.js 16, React 19, Tailwind 4 | add a page, call a new endpoint, react to a live event |
| [backend-nestjs.md](backend-nestjs.md) | `fbi-backend-nestjs/` (active) | NestJS 11, TypeScript, TypeORM, `amqplib`, `ws`, Jest | add an endpoint, change DB schema, debug SignalR or RabbitMQ |
| [backend.md](backend.md) | `fbi-backend/` (legacy) | .NET 9, EF Core, MassTransit, SignalR | inspect or fall back to the frozen legacy .NET API |
| [file-api.md](file-api.md) | `fbi-media-service/` + `minio` (Silo) | .NET minimal API, S3 SDK | change uploads, buckets, public file URLs |
| [face-recognition.md](face-recognition.md) | `face-recog-microservice/` | Python, FastAPI, DeepFace, pika | tune matching, rebuild the index, follow schema changes |
| [auth-keycloak.md](auth-keycloak.md) | `keycloak/` + backend auth code | Keycloak 26, JWT | add a role or a user, rotate a secret, debug 401/403 |
| [messaging-rabbitmq.md](messaging-rabbitmq.md) | `rabbitmq` | RabbitMQ 3.13, MassTransit, pika | add a queue or a message, debug a stuck analysis |
| [database-postgres.md](database-postgres.md) | `db` | PostgreSQL 17 | change the schema, query data, back up / restore |
| [nginx-and-tls.md](nginx-and-tls.md) | `nginx/` + `certbot` | nginx 1.30, Let's Encrypt | add a route, debug a 502, renew a certificate |
| [deploy-and-ops.md](deploy-and-ops.md) | compose files + `scripts/` | Docker Compose, bash | release, roll back, recover, monitor |

What to build next, at product level (milestones, feature specs, priorities,
first sessions): [product-roadmap.md](product-roadmap.md).

## Dependency map

Arrows read "depends on / calls". Solid arrows are runtime calls, dashed
arrows are build-time or data couplings that the compiler won't catch.

```mermaid
flowchart LR
    subgraph edge["Edge"]
        nginx["nginx + certbot<br/>nginx-and-tls.md"]
    end
    subgraph apps["Own services"]
        fe["frontend<br/>frontend.md"]
        be["backend<br/>backend-nestjs.md"]
        fa["file-api<br/>file-api.md"]
        ai["python-ai<br/>face-recognition.md"]
    end
    subgraph infra["Infrastructure"]
        kc["Keycloak<br/>auth-keycloak.md"]
        mq[("RabbitMQ<br/>messaging-rabbitmq.md")]
        db[("PostgreSQL<br/>database-postgres.md")]
        s3[("Silo / MinIO<br/>file-api.md")]
    end
    ops["compose + scripts<br/>deploy-and-ops.md"]

    nginx --> fe & be & fa & s3
    nginx -- "/realms/ (prod only)" --> kc
    fe -. "browser calls via nginx" .-> be
    fe -. "browser upload via nginx" .-> fa
    be --> db & kc & mq
    fa --> s3
    ai --> mq & db
    ai -- "downloads photos (/files/)" --> nginx
    kc --> db
    ai -. "raw SQL on EF tables" .-> be
    fe -. "NEXT_PUBLIC_* baked at build" .-> ops
    ops -. "builds, starts, backs up" .-> apps & infra
```

The couplings that bite most often:

| If you change... | ...also update | Why it breaks silently |
|---|---|---|
| An entity/column used by Python, or `ReportStatus` | `face-recog-microservice/main.py` (and the other backend while `.NET` and `NestJS` coexist) | Python writes those tables with raw SQL; reports stay `Pending` |
| A queue name | `.env` (`RABBITMQ_QUEUE_*`), backend + python-ai env | Messages go to a queue nobody consumes |
| A SignalR event name or payload | the matching `connection.on(...)` in the frontend | No error on either side; the UI just doesn't update |
| `PUBLIC_URL`, `API_KEY_SHARED`, `DOMAIN` | rebuild the frontend image | `NEXT_PUBLIC_*` are compiled into the JS bundle |
| A Keycloak role name | `fbi-backend-nestjs/src/common/enums/role.enum.ts`, the frontend role checks (and legacy `fbi-backend/utils/Roles.cs` if kept in sync) | Role checks are exact, case-sensitive string matches |
| `KEYCLOAK_CLIENT_SECRET` in `.env` | the client secret in Keycloak | The realm is imported only once, on first start |

## Recommended learning path

The order follows the main user flow (report a sighting, get an analysis),
from what you already know towards what you know least. Each step builds on the
previous one.

1. **[deploy-and-ops.md](deploy-and-ops.md), "Run" part only (½ day).** Start
   the dev stack, learn `dev-up` / `dev-logs` / `healthcheck`. You need a running
   system to try everything else. Skip release and VPS for now.
2. **[frontend.md](frontend.md) (½ day).** Familiar ground. Learn where the API
   calls, the token and the SignalR connection live: that is the "client side"
   of every other component.
3. **[auth-keycloak.md](auth-keycloak.md) (½ day).** Every request carries a
   token; you can't debug the backend without knowing where it comes from and
   how roles get into it.
4. **[backend-nestjs.md](backend-nestjs.md) (1–2 days).** The center of the system: the active NestJS / TypeScript API (see [backend.md](backend.md) only if you need to inspect the legacy `.NET 9` implementation).
5. **[database-postgres.md](database-postgres.md) (½ day).** Now that you know
   the EF entities, see the actual tables, who writes them, and how backups work.
6. **[messaging-rabbitmq.md](messaging-rabbitmq.md) (½ day).** The async half of
   the sighting flow: the two queues and the two message formats.
7. **[face-recognition.md](face-recognition.md) (1–2 days).** Python plus ML
   concepts, and the most fragile coupling (raw SQL). Easier once you know the
   schema and the queues.
8. **[file-api.md](file-api.md) (2 h).** Small service; read it when you touch
   uploads.
9. **[nginx-and-tls.md](nginx-and-tls.md) (½ day).** Routing ties all URLs
   together; TLS matters only in prod.
10. **[deploy-and-ops.md](deploy-and-ops.md), rest (1 day).** Release, rollback,
    backup/restore, monitoring. Practise a restore before you need one.

A good first end-to-end exercise after step 7: follow one sighting from the
browser upload to the `ReportProcessed` toast, opening each service's log and
the RabbitMQ console along the way
([Testing face recognition](../dev/testing-face-recognition.md) lists the
steps).

## How the guides are organised

Every guide has the same sections:

1. What it does and where it sits (with a small diagram)
2. File map (files, folders, and where each concept lives)
3. Concepts to know (with TypeScript analogies and official docs)
4. Run and debug it yourself
5. Recipes for typical tasks
6. Pitfalls and couplings
7. Troubleshooting (symptom → cause → check → fix)
8. Improvement roadmap (by value/effort)
9. Exercises

Anything that couldn't be confirmed from the code is marked **unverified**.
Line numbers are deliberately avoided; search for the symbol names instead.
