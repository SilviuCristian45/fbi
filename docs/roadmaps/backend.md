# Backend — .NET (`fbi-backend/`, legacy)

> **Legacy / frozen backend:** **`fbi-backend-nestjs/`** (see
> [backend-nestjs.md](backend-nestjs.md)) is now the active and default backend
> for all new development (both dev and `release-build.sh`). `fbi-backend/` is
> kept frozen temporarily for reference/fallback via `scripts/dev-up.sh --dotnet`
> / `scripts\dev-up.ps1 -DotNet` (`docker-compose.dotnet.yml`).

The main API: REST endpoints, real-time events, the FBI import, PDF dossiers,
and the bridge between the browser, Keycloak, Postgres and the AI worker.

## 1. What it does and where it sits

- Serves the REST API under `/api/...` (controllers) and the SignalR hub at
  `/hubs/surveillance`, both behind nginx.
- Logs users in by forwarding their password to Keycloak (server-side password
  grant) and validates the returned JWT on every request.
- Owns the database schema (EF Core migrations, applied at startup).
- Imports wanted persons from `api.fbi.gov` every 24 h (hosted background service).
- Sends an `AnalyzeFaceCommand` to RabbitMQ for every sighting with a photo, and
  turns the AI's "analysis finished" message into a SignalR event.

| Talks to | Direction | How |
|---|---|---|
| Browser (frontend) | in | HTTP `/api/*` via nginx, JWT in `Authorization: Bearer` |
| Browser (frontend) | out | SignalR (WebSocket) events: `ReceiveLocation`, `ReceiveActivity`, `ReportProcessed` |
| PostgreSQL | out | EF Core (Npgsql), connection string `ConnectionStrings:DefaultConnection` |
| Keycloak | out | token endpoint (login), admin REST API (users), JWKS (token signature keys) |
| RabbitMQ | out | MassTransit `Send` to `RabbitMq:Queue` (`face-analysis-queue`) |
| RabbitMQ | in | MassTransit consumer on `RabbitMq:ReceiveQueue` (`analysis-finished-queue`) |
| `api.fbi.gov` | out | `HttpClient` in `FbiScraperService` |
| python-ai | out (unused) | `POST /fast-search` via `FaceRecognitionService`; the call is commented out |

```mermaid
flowchart LR
    browser([Browser]) -- "REST /api (JWT)" --> be[backend]
    be -- "SignalR events" --> browser
    be -- EF Core --> db[(Postgres)]
    be -- "password grant, admin API" --> kc[Keycloak]
    be -- AnalyzeFaceCommand --> q1[[face-analysis-queue]]
    q2[[analysis-finished-queue]] -- AnalysisFinishedEvent --> be
    be -- "every 24 h" --> fbi([api.fbi.gov])
    q1 --> ai[python-ai]
    ai --> q2
    ai -- raw SQL --> db
```

## 2. File map

| Path | What it is |
|---|---|
| `Program.cs` | Composition root: DI registrations, auth, MassTransit, CORS, Swagger, middleware order, startup migration. Read this first. |
| `appsettings.json` | Defaults for a non-Docker run (realm `myrealm`, DB `myshopdb`). Compose overrides every value with `Section__Key` env vars. |
| `Properties/launchSettings.json` | `dotnet run` profiles: `http` (port 7002, `Development`) and `https`. |
| `Dockerfile` | Two-stage build (SDK → `aspnet:9.0` runtime, plus `curl` for the healthcheck). |
| `FbiApi.csproj` / `fbi-backend.sln` | Project and NuGet packages (like `package.json`); the `.sln` is for Rider/VS. |
| `controllers/` | HTTP endpoints: `AuthController`, `FbiWanted`, `UsersController`. |
| `services/` | Business logic, one interface + implementation per service. |
| `Data/AppDbContext.cs` | EF Core context: one `DbSet<T>` per table. |
| `models/Entities/` | EF entities (= tables). |
| `models/` (rest) | Request/response DTOs, `ServiceResult`, `ReportStatus`, FBI API records. |
| `Mappers/` | Hand-written extension methods entity → DTO (`ToSummaryDto`, `ToDetailDto`, `toReportDto`). |
| `validators/` | FluentValidation validators (`CreateLoginValidator`, `UploadImageValidator`). |
| `Hubs/SurveilanceHub.cs` | SignalR hub (note the spelling, "Surveilance"). |
| `Consumers/AnalysisFinishedConsumer.cs` | MassTransit consumer for the AI's result message. |
| `Contracts/` | Message contracts: `AnalyzeFaceCommand` (in `AnalyzeFaceMessage.cs`), `AnalysisFinishedEvent`. |
| `Migrations/` | EF migrations + `AppDbContextModelSnapshot.cs` (generated; edit only the `Up`/`Down` bodies if needed). |
| `utils/` | `ApiResponse<T>`, `PaginatedResponse<T>`, `Role` enum, `ConnectionMapping`, `GlobalExceptionMiddleware`, Swagger filter. Also leftovers from an older project (`OrderStatus`, `PaymentType`, `Constants`). |
| `readme`, `test.html` | Old personal notes / test page, not used. |

Where each concept lives:

| Concept | File | Symbol |
|---|---|---|
| DI registrations | `Program.cs` | `builder.Services.Add...` calls |
| JWT validation + role mapping | `Program.cs` | `AddJwtBearer` → `OnTokenValidated` |
| Token for SignalR (query string) | `Program.cs` | `OnMessageReceived` |
| Validation error shape | `Program.cs` | `InvalidModelStateResponseFactory` |
| Unhandled exceptions → JSON 500 | `utils/GlobalExceptionMiddleware.cs` | `GlobalExceptionMiddleware` |
| Response envelope | `utils/ApiResponse.cs` | `ApiResponse<T>.Success/Error/Warn` |
| Service result type | `models/ServiceResult.cs` | `ServiceResult<T>`, `ServiceError` (implicit conversions) |
| Paging | `models/PaginatedQueryDto.cs`, `utils/PaginatedResponse.cs` | `PaginatedQueryDto`, `PaginatedResponse<T>` |
| Login | `services/AuthService.cs` | `LoginAsync` |
| Create user / list users | `services/AuthService.cs` | `CreateUserInKeycloakAsync`, `GetAllUsers` |
| Report a sighting | `services/WantedPersonsService.cs` | `reportLocation` |
| 10 km proximity alert | `services/WantedPersonsService.cs` | loop in `reportLocation`, `CalculateDistance` |
| Send to RabbitMQ | `services/WantedPersonsService.cs` | `_sendEndpointProvider.GetSendEndpoint(...)` |
| Receive from RabbitMQ | `Consumers/AnalysisFinishedConsumer.cs` | `Consume` |
| userId → SignalR connections | `utils/ConnectionMapping.cs`, `Hubs/SurveilanceHub.cs` | `ConnectionMapping`, `OnConnectedAsync` |
| Admin stats | `services/WantedPersonsService.cs` | `GenerateStats` |
| Admin reports list | `services/WantedPersonsService.cs` | `GetAllReportsAsync` |
| FBI import | `services/FbiscraperService.cs` | `FbiScraperService.ExecuteAsync`, `FetchAndSaveFbiData` |
| FBI JSON shape | `models/FbiApiModels.cs` | `FbiResponse`, `FbiItem` |
| PDF dossier | `services/PdfGenerator.cs` | `PdfGenerator.GenerateDossier` |
| User location | `services/UsersService.cs` | `getUserLocation`, `setUserLocation` |

Endpoints (all under `/api`, roles from `[Authorize(Roles = ...)]`):

| Method + route | Roles | Controller action |
|---|---|---|
| `POST /Auth/login` | anonymous | `AuthController.Login` |
| `POST /Auth/register` | ADMIN | `AuthController.Register` |
| `GET /Auth/users` | ADMIN | `AuthController.GetAllUsers` |
| `GET /FbiWanted?PageNumber&PageSize&Search` | USER, ADMIN | `FbiWanted.GetAll` |
| `GET /FbiWanted/{id}` | USER, ADMIN | `FbiWanted.GetById` |
| `POST /FbiWanted/{personId}/{save}` | USER, ADMIN | `FbiWanted.OperationStatus` (save/unsave favourite) |
| `GET /FbiWanted/saved` | USER, ADMIN | `FbiWanted.getSavedWantedPersons` |
| `POST /FbiWanted/report-location` | USER, ADMIN | `FbiWanted.reportLocation` |
| `GET /FbiWanted/{id}/sightings` | USER, ADMIN | `FbiWanted.GetSightings` |
| `GET /FbiWanted/{id}/dossier` | USER, ADMIN | `FbiWanted.DownloadDossier` (PDF, not wrapped in `ApiResponse`) |
| `GET /FbiWanted/stats` | ADMIN | `FbiWanted.GenerateStats` |
| `GET /FbiWanted/reports` | ADMIN | `FbiWanted.getAllReports` |
| `GET /Users` / `POST /Users` | USER, ADMIN | `UsersController` (get / set my location) |

Outside `/api`: `GET /health` (Docker healthcheck), `GET /` and two demo
endpoints `/public-data`, `/secure-data` (the latter requires role `admin` in
lowercase, so it always returns 403; dead code).

## 3. Concepts to know

### C# for a TypeScript developer

| C# | TypeScript analogy |
|---|---|
| `Task<T>`, `async`/`await` | `Promise<T>`, `async`/`await`. Same mental model. A `Task` that is never awaited swallows its exception, like a floating promise. |
| `record Foo(int Id, string Name)` | A readonly type with value equality. Used for DTOs. |
| `string?` (nullable reference types, `<Nullable>enable`) | `string \| null` with `strictNullChecks`. The compiler only warns, it doesn't block the build. |
| `List<T>`, `IEnumerable<T>` | `T[]`, `Iterable<T>` |
| LINQ (`.Where().Select().ToList()`) | Array methods. On an EF `IQueryable` it builds SQL instead (see EF Core below). |
| Extension methods (`this WantedPerson person`) | Functions that look like methods; `Mappers/` uses them. |
| Attributes `[HttpGet("{id}")]`, `[Authorize]` | Decorators in NestJS (`@Get(':id')`, `@UseGuards`). |
| `namespace FbiApi.Services;` + `using` | Module path + `import`. No relative paths; everything in the project is visible. |
| `nameof(Role.ADMIN)` | A compile-time string `"ADMIN"`; renaming the enum member renames the string. |
| Implicit operators (`ServiceResult<T>` from `T`) | No direct analogy; `return dto;` silently becomes `ServiceResult<T>.Ok(dto)`. |

Official docs: [Asynchronous programming](https://learn.microsoft.com/dotnet/csharp/asynchronous-programming/),
[Nullable reference types](https://learn.microsoft.com/dotnet/csharp/nullable-references).

### ASP.NET Core: hosting, DI, middleware

- **`WebApplication.CreateBuilder` → `builder.Build()` → `app.Run()`** is like
  creating a Nest app: register services first, then the request pipeline.
- **Dependency injection** is built in, like a NestJS container. Services are
  registered in `Program.cs` and injected through constructors:
  - `AddScoped` = one instance per HTTP request (Nest `Scope.REQUEST`). All
    services here and `AppDbContext` are scoped.
  - `AddSingleton` = one instance for the process (Nest default scope).
    `ConnectionMapping` and the Supabase client are singletons.
  - A singleton must not hold a scoped service. That's why `FbiScraperService`
    (a hosted service, effectively a singleton) creates a scope by hand:
    `_serviceProvider.CreateScope()` → `GetRequiredService<AppDbContext>()`.
- **Middleware** works like Express middleware: `app.UseX()` calls run in order
  around each request. `GlobalExceptionMiddleware` is a classic
  `try { await next() } catch`.
- **Configuration**: `IConfiguration["Keycloak:ClientId"]` reads
  `appsettings.json`, overridden by env vars where `__` replaces `:`
  (`Keycloak__ClientId`). Like a config module with nested keys and env overrides.
- **Controllers** with `[ApiController]` get automatic model binding and
  automatic 400s when validation fails; those 400s are reshaped into
  `ApiResponse` by `InvalidModelStateResponseFactory`.

Official docs: [Dependency injection](https://learn.microsoft.com/aspnet/core/fundamentals/dependency-injection),
[Middleware](https://learn.microsoft.com/aspnet/core/fundamentals/middleware/),
[Configuration](https://learn.microsoft.com/aspnet/core/fundamentals/configuration/),
[Web APIs with controllers](https://learn.microsoft.com/aspnet/core/web-api/),
[Background tasks with hosted services](https://learn.microsoft.com/aspnet/core/fundamentals/host/hosted-services).

### The layering and the response envelope

```
Controller  ──>  IXxxService (ServiceResult<T>)  ──>  AppDbContext
   │ wraps result in ApiResponse<T>.Success(...) / .Error(...)
   ▼
{ "data": ..., "message": ["..."], "type": "Success" | "Warn" | "Error" }
```

- Services return `ServiceResult<T>`: `Success`, `Data`, `ErrorMessage`. Thanks
  to implicit operators, `return dto;` means `Ok(dto)` and
  `return new ServiceError("...")` means `Fail("...")`.
- Controllers turn that into HTTP status + `ApiResponse<T>`. The frontend's
  matching type is `fbi-frontend/src/types/api.ts`.
- `ResponseType` is serialized as a string (`[JsonConverter(typeof(JsonStringEnumConverter))]`).
- Exception: `AuthController.Login` returns the `ApiResponse` from the service
  directly; `DownloadDossier` returns a raw PDF.

### EF Core (vs. Prisma / TypeORM)

| EF Core | Prisma / TypeORM |
|---|---|
| `AppDbContext` | `PrismaClient` / `DataSource` + `EntityManager` |
| Entity class in `models/Entities/` | Prisma model / TypeORM `@Entity` |
| `DbSet<WantedPerson> WantedPersons` | `prisma.wantedPerson` / repository |
| Migration (`dotnet ef migrations add X`) | `prisma migrate dev --name x` / TypeORM migration |
| `AppDbContextModelSnapshot.cs` | Prisma's view of the current schema (generated, committed) |
| `.Include(p => p.Images)` | `include: { images: true }` / `relations: ['images']` |
| `IQueryable` (nothing runs until `ToListAsync`/`CountAsync`/`FirstOrDefaultAsync`) | A query builder; SQL runs on `await` |
| Change tracking + `SaveChangesAsync()` | TypeORM unit of work: modify loaded objects, then one save writes everything |
| `.AsNoTracking()` | Read-only query, faster, objects are not tracked |
| `ExecuteDeleteAsync()` | `deleteMany` (runs immediately, no `SaveChanges` needed) |

Conventions used here: table name = `DbSet` property name (`"WantedPersons"`),
column name = property name, both **quoted and PascalCase** in Postgres
(`"LocationWantedPersons"."Status"`). `Id` is the primary key; `XxxId` +
navigation property is a foreign key. Enums are stored as integers
(`ReportStatus`: `Pending = 0`, `Completed = 1`, `Failed = 2`).

`Npgsql.EnableLegacyTimestampBehavior` is switched on in `Program.cs`, so
`DateTime` columns are `timestamp without time zone`. The code writes
`DateTime.UtcNow`; treat stored values as UTC.

Official docs: [EF Core overview](https://learn.microsoft.com/ef/core/),
[Migrations overview](https://learn.microsoft.com/ef/core/managing-schemas/migrations/),
[Npgsql EF Core provider](https://www.npgsql.org/efcore/).
Project-specific: [EF Core migrations](../dev/migrations.md).

### SignalR

A WebSocket abstraction with named events, close to Socket.IO:

- Server → client: `IHubContext<SurveilanceHub>` can be injected anywhere
  (services, consumers) and used as `Clients.All / Group("Admins") /
  Client(connectionId).SendAsync("EventName", payload)`. Like `io.emit`,
  `io.to(room).emit`, `io.to(socketId).emit`.
- Groups = Socket.IO rooms. On connect, `SurveilanceHub.OnConnectedAsync` adds
  the connection to `Users` and/or `Admins` based on the JWT roles.
- `ConnectionMapping` (singleton, in memory) maps Keycloak `sub` → connection IDs,
  used to target the 10 km alert at specific users.
- Browsers can't set headers on WebSockets, so the token comes as
  `?access_token=` and `OnMessageReceived` copies it into the auth pipeline for
  `/hubs/surveillance` only.

Events currently sent:

| Event | Sent from | To | Payload |
|---|---|---|---|
| `ReceiveLocation` | `reportLocation` | all | `{ id, lat, lng, details, reportedBy, timestamp, wantedPersonId, fileUrl }` |
| `ReceiveActivity` | `reportLocation` (10 km), `SavePersonToFavourite` | specific connections / group `Admins` | Romanian text message |
| `ReportProcessed` | `AnalysisFinishedConsumer` | all | `{ reportId, status: "COMPLETED" }` |

The frontend also listens for `ReceiveUrgentAlert` (`AuthGuard.tsx`), which the
backend never sends.

Official docs: [Introduction to SignalR](https://learn.microsoft.com/aspnet/core/signalr/introduction).

### MassTransit (on top of RabbitMQ)

A messaging library, closer to NestJS microservices transport than to raw
`amqplib`:

- **Send** a command to a named queue: `GetSendEndpoint(new Uri("queue:name"))`
  → `endpoint.Send(new AnalyzeFaceCommand { ... })`. MassTransit wraps the
  object in its JSON **envelope** (`{ messageId, messageType, message: {...} }`);
  that's why Python reads `json["message"]`.
- **Consume**: a class implementing `IConsumer<T>`, registered with
  `x.AddConsumer<T>()` and bound to a queue with `cfg.ReceiveEndpoint(name, e =>
  e.ConfigureConsumer<T>(context))`.
- `e.UseRawJsonSerializer()` on the receive endpoint accepts plain JSON
  (`{"reportId": 1, "success": true}`) without the envelope, because Python
  publishes plain JSON with pika.

Details, failure modes and queue inspection: [messaging-rabbitmq.md](messaging-rabbitmq.md).
Official docs: MassTransit documentation, sections "Consumers" and
"RabbitMQ transport" (masstransit.io).

### Auth in the backend

Summarised here; the full token flow is in [auth-keycloak.md](auth-keycloak.md).

- `AddJwtBearer` downloads the realm's signing keys from `Keycloak:Authority`
  and checks signature + expiry. Issuer and audience checks are **off**
  (security-checklist item 2).
- `OnTokenValidated` copies `realm_access.roles` from the token into standard
  role claims, so `[Authorize(Roles = "ADMIN")]` works.
- `User.FindFirstValue(ClaimTypes.NameIdentifier)` = Keycloak `sub` (user id);
  `preferred_username` = username. Controllers read both.
- Admin operations (create/list users) use the `Schick.Keycloak.RestApiClient`
  package with `ClientCredentialsFlow`: the backend acts as the client's
  service account.

### Libraries you'll meet

- **FluentValidation** ([docs](https://docs.fluentvalidation.net/)): like zod
  schemas as classes. `AddValidatorsFromAssemblyContaining<Program>()` finds
  every `AbstractValidator<T>`; `AddFluentValidationAutoValidation()` runs them
  before the action. DataAnnotations (`[Range]`, `[MaxLength]` on
  `ReportLocationRequest`) are also validated; both end up in the same 400 shape.
- **QuestPDF** ([questpdf.com](https://www.questpdf.com/)): fluent PDF layout
  in C#, like a JSX-ish layout tree. Community license set in `Program.cs`.
- **AutoMapper**: registered (`AddAutoMapper`) but there are no profiles; all
  mapping is the hand-written code in `Mappers/`.
- **Stripe, Supabase, MailKit**: wired in but unused. The Supabase client is
  still created and initialized at startup; `ImageService` (Supabase upload) is
  registered but never called.

## 4. Run and debug it yourself

### In Docker (default)

```bash
scripts/dev-up.sh backend          # rebuild + restart only the backend
scripts/dev-logs.sh backend        # follow logs
curl http://localhost:17002/health # direct port, bypasses nginx
```

Swagger: http://localhost:17002/swagger (dev only). Click **Authorize** and
paste an access token (without the `Bearer ` prefix; the scheme is HTTP
bearer). To get a token, call `POST /api/Auth/login` in Swagger itself and copy
`data.access_token`.

### Without Docker (to use a debugger)

Follow [Local setup → Backend](../dev/local-setup.md#backend-fbi-backend): stop
the backend container, start the infrastructure, set the `Section__Key`
variables (especially `RabbitMq__ReceiveQueue=analysis-finished-queue`
without the `queue:` prefix), and read the RabbitMQ port note there
(the backend always connects to 5672).

Tools: .NET 9 SDK, `dotnet tool install --global dotnet-ef --version 9.*`.

### Attach a debugger

- **Rider / Visual Studio**: open `fbi-backend/fbi-backend.sln`, pick the
  `http` launch profile (from `launchSettings.json`), put the env vars in the
  run configuration, press Debug.
- **VS Code**: install the C# Dev Kit extension, open `fbi-backend/`, use
  "Run and Debug" → C# → `FbiApi` (launch profile `http`). There is no
  committed `.vscode/launch.json`; let the extension generate one and add the
  env vars under `env`.
- **Debugging inside the container** is not set up (the runtime image has no
  debugger). Run natively instead.

Useful breakpoints: `WantedPersonsService.reportLocation`,
`AnalysisFinishedConsumer.Consume`, the `OnTokenValidated` lambda in
`Program.cs`, `SurveilanceHub.OnConnectedAsync`.

### Logs

- Everything goes to stdout: `ILogger` (`_logger.LogError`) and many
  `Console.WriteLine` calls (Romanian messages).
- Notable lines: `Migrarea bazei de date a reușit!` (migrations OK),
  `A apărut o eroare la migrare` (startup failure), `Salvat pagina N` /
  `Nu mai sunt date. Sincronizare completă.` (FBI import),
  `⚡ [SignalR] Notifying clients about Report #N` (AI result received),
  `=== CLAIMS IN TOKEN ===` (a SignalR client connected).
- Prod: `docker compose ... logs backend`; see [Logs and monitoring](../prod/logging-monitoring.md).

### Check that it works

```bash
scripts/healthcheck.sh --dev                     # includes RabbitMQ consumer counts
psql -h localhost -p 15433 -U fbi -d fbi -c 'SELECT "MigrationId" FROM "__EFMigrationsHistory" ORDER BY 1 DESC LIMIT 3;'
psql -h localhost -p 15433 -U fbi -d fbi -c 'SELECT count(*) FROM "WantedPersons";'
```

(`fbi` / `fbi` are the `.env.example` defaults for `DB_USER` / `DB_NAME`.)
The RabbitMQ console (http://localhost:15673) should show one consumer on
`analysis-finished-queue` (the backend) and one on `face-analysis-queue`
(python-ai).

## 5. Recipes

### 5.1 New endpoint

Example: `GET /api/FbiWanted/{id}/aliases`.

1. **DTO** in `models/` (a `record`), if the response isn't an existing type.
2. **Service interface**: add the method to `services/IWantedPersonsService.cs`,
   returning `Task<ServiceResult<T>>`.
3. **Implementation** in `services/WantedPersonsService.cs`. Use `AsNoTracking()`
   for reads, `return dto;` for success, `return new ServiceError("...")` for
   failure.
4. **Controller action** in `controllers/FbiWanted.cs`:
   - `[HttpGet("{id}/aliases")]` and `[Authorize(Roles = $"{nameof(Role.USER)},{nameof(Role.ADMIN)}")]`.
   - Map `result.Success == false` to `BadRequest`/`NotFound` with
     `ApiResponse<T>.Error(result.ErrorMessage)`, else `Ok(ApiResponse<T>.Success(result.Data))`.
5. If it's a new service class: register it in `Program.cs` with
   `builder.Services.AddScoped<IMyService, MyService>();`.
6. `dotnet build`, `scripts/dev-up.sh backend`, try it in Swagger.
7. Frontend: add the TS type and the `authFetch` call ([frontend.md](frontend.md)).
8. If nginx must route a new top-level path (not under `/api/`), see
   [nginx-and-tls.md](nginx-and-tls.md). Under `/api/` nothing changes.

### 5.2 New entity + migration

Example: a `Comment` on a sighting.

1. `models/Entities/Comment.cs`: `Id`, fields, `LocationWantedPersonId` +
   `LocationWantedPerson` navigation.
2. Optional reverse navigation: `public List<Comment> Comments { get; set; } = new();`
   on `LocationWantedPerson`.
3. `Data/AppDbContext.cs`: `public DbSet<Comment> Comments { get; set; }`.
4. `cd fbi-backend && dotnet ef migrations add AddComments`.
5. Review the generated `Migrations/<timestamp>_AddComments.cs` (table name,
   nullability, cascade delete). Optional: `dotnet ef migrations script --idempotent`.
6. `scripts/dev-up.sh backend`: `Database.Migrate()` applies it at startup.
7. Check with `psql`: `\d "Comments"`.
8. Commit the migration, its `.Designer.cs` and the updated snapshot together.

More, including undoing a migration: [EF Core migrations](../dev/migrations.md).

### 5.3 New column on an existing table

1. Add the property to the entity. Make it nullable (`string?`, `int?`) or give
   it a default, so existing rows and the previous backend version still work
   after a rollback.
2. `dotnet ef migrations add AddXToY`, review, rebuild.
3. If it's a **report** or **match** column, check `face-recog-microservice/main.py`
   (`save_results_to_postgres`, `fetch_images_from_postgres`): its `INSERT`s
   must still succeed (a new `NOT NULL` column without a default breaks the
   Python `INSERT INTO "PersonMatchResults"`).
4. Expose it: DTO + mapper in `Mappers/` + frontend type.
5. Prod: deploy with `release-push.sh --backup` ([Update and rollback](../prod/update-and-rollback.md)).

### 5.4 New validator

1. Request DTO in `models/` (record with `{ get; init; }` properties or a
   positional record).
2. `validators/MyRequestValidator.cs`:
   ```csharp
   public class MyRequestValidator : AbstractValidator<MyRequest> {
       public MyRequestValidator() {
           RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
       }
   }
   ```
3. Nothing to register: assembly scanning picks it up.
4. Bind it with `[FromBody] MyRequest request` in the action. Invalid input
   returns 400 `{ type: "Error", message: ["..."] }` before your code runs.
5. Messages are shown as-is in the UI; write them in English (the existing ones
   are Romanian).

### 5.5 New SignalR event

Example: tell admins when a new user is registered.

1. Inject `IHubContext<SurveilanceHub>` into the service (constructor parameter
   + field; DI does the rest).
2. Send: `await _hubContext.Clients.Group("Admins").SendAsync("UserRegistered", new { username });`.
   Anonymous objects are serialized with camelCase property names.
3. Frontend: `connection.on("UserRegistered", handler)` with cleanup
   `connection.off(...)` (see how `SightingsList.tsx` and `app/reports/page.tsx`
   do it), or globally in `src/components/AuthGuard.tsx`.
4. Event names are plain strings on both sides: grep for the name before
   renaming.
5. To target one user, use `_connectionMapping.GetConnections(userId)` and
   `Clients.Client(connectionId)` as `reportLocation` does, or
   `Clients.User(userId)` (unverified: requires `Context.UserIdentifier` to be
   populated from `sub`, which the hub code doesn't rely on).

### 5.6 New MassTransit consumer

Example: Python publishes `face-index-updated` after a sync.

1. Contract in `Contracts/IndexUpdatedEvent.cs`:
   `public record IndexUpdatedEvent { public int Count { get; init; } }`.
2. Consumer in `Consumers/IndexUpdatedConsumer.cs` implementing
   `IConsumer<IndexUpdatedEvent>`; inject what you need (`IHubContext`, a
   scoped service, `AppDbContext`).
3. `Program.cs`, inside `AddMassTransit`:
   - `x.AddConsumer<IndexUpdatedConsumer>();`
   - inside `UsingRabbitMq`: `cfg.ReceiveEndpoint(rabbitMqConfig["IndexQueue"], e => { e.UseRawJsonSerializer(); e.ConfigureConsumer<IndexUpdatedConsumer>(context); });`
4. Config: `RabbitMq__IndexQueue` in `docker-compose.yaml` (backend
   `environment:`), the variable in `.env.example` / `.env.prod.example`, and
   in [Environment variables](../dev/environment.md).
5. Use `UseRawJsonSerializer()` only if the producer sends plain JSON (pika).
   If the producer is MassTransit, leave the default envelope serializer.
6. Verify in the RabbitMQ console that the queue exists and has 1 consumer.

### 5.7 Map a new field from the FBI API

1. `models/FbiApiModels.cs`: add the property to `FbiItem` with
   `[property: JsonPropertyName("snake_case_name")]`.
2. `models/Entities/WantedPerson.cs`: add the column (nullable). Many fields
   already exist on the entity but are never filled (`Remarks`,
   `ScarsAndMarks`, `HeightMin`, ...): check before adding.
3. `services/FbiscraperService.cs` → `FetchAndSaveFbiData`: set it in the
   "new person" branch and, if it can change, in the `else` (existing person)
   branch too.
4. Migration, rebuild. Existing rows fill on the next run: set
   `SCRAPER_RUN_AT_STARTUP=always` once, or wait 24 h.

### 5.8 Change the PDF dossier

1. Data: `DownloadDossier` in `WantedPersonsService.cs` builds `PdfGenerator.PdfData`.
2. Layout: `services/PdfGenerator.cs` → `GenerateDossier` (header / content /
   footer blocks).
3. To embed the real photo, download it as `byte[]` first (inject
   `IHttpClientFactory`) and use QuestPDF's `Image(bytes)`; today it's a grey
   "MUGSHOT" placeholder. FBI image hosts need a `User-Agent` (see the scraper).
4. Test by downloading `GET /api/FbiWanted/{id}/dossier` in Swagger.

## 6. Pitfalls and couplings

- **Python writes EF tables with raw SQL.** Renaming `PersonMatchResults`,
  `LocationWantedPersons`, `WantedImages`, `WantedPersons` or their used
  columns, or changing `ReportStatus` numbers, breaks python-ai at runtime only.
  See [Migrations → Coupling](../dev/migrations.md#coupling-with-the-python-service).
- **Queue names** live in env vars on both sides (`RABBITMQ_QUEUE_ANALYSIS`,
  `RABBITMQ_QUEUE_FINISHED` → backend `RabbitMq__Queue`/`ReceiveQueue`, python
  `RABBIT_QUEUE`/`RABBIT_QUEUE_PUBLISH`). `appsettings.json` still has the
  `queue:` prefix in `ReceiveQueue`, which `ReceiveEndpoint` takes literally:
  a native run without the override listens on a queue nobody publishes to.
- **Role names are strings.** `Role` enum member names must equal the Keycloak
  realm role names exactly (`USER`, `ADMIN`). `GetAllUsers` also hides any role
  not in the enum.
- **`ServiceResult` implicit conversion hides failures.** `reportLocation`'s
  `catch` returns `new OperationStatus(false)`, which converts to a *successful*
  `ServiceResult`: the client gets HTTP 200 with `data.isSuccess = false`.
  Same in `GetSightings` (empty list on error).
- **Login username limit.** `CreateLoginValidator` enforces 2–10 characters
  for the username and 2–20 for the password: longer Keycloak usernames can't
  log in through the API.
- **`ConnectionMapping` is in memory and per process.** Running two backend
  replicas would break targeted alerts. `Remove(userId)` drops *all* of a
  user's connections when any one tab disconnects, so a user with two tabs stops
  getting `ReceiveActivity` after closing one.
- **The hub has no `[Authorize]`** (and `MapHub` no `.RequireAuthorization()`):
  anonymous clients can connect, and a client with an expired token reconnects
  silently as anonymous (no groups, no targeted alerts).
- **`ReportProcessed` and `ReceiveLocation` go to every client**, regardless of
  role (anonymous ones included). `AnalysisFinishedConsumer` ignores `Success` and always says `COMPLETED`.
- **A failed analysis never reaches the backend.** If python-ai can't download
  the photo, it acks the message without publishing: the report stays
  `Pending` forever and no event fires. `ReportStatus.Failed` is never written.
- **Middleware order:** `app.MapControllers()` appears before
  `UseAuthentication()` in `Program.cs`. That works because .NET 6+ minimal
  hosting runs endpoints at the end of the pipeline, but keep new `Use...`
  calls before `app.Run()` and think in "pipeline order", not "file order".
- **Migrations run at startup and failures kill the container.** A bad
  migration in prod = backend down until you roll back *and* restore the DB
  (`rollback.sh` does not revert the schema).
- **`DownloadDossier`** loads the person with `FindAsync` (no `Include`). The
  sightings appear only because the following tracked query fills the
  navigation (EF relationship fix-up), and `Images` is never loaded, so the
  image URL is always null. A null `Description` may break the PDF text call
  (unverified).
- **No unique constraints**: `WantedPersons.ExternalId` and
  (`SaveWantedPersons.UserId`, `WantedPersonId`) are not unique. Saving a
  favourite twice inserts two rows.
- **Scraper updates are partial**: for existing persons it only refreshes
  `ModifiedDate`, `Status` and the two classifications; new images, aliases or
  description changes are not imported. One non-2xx page stops the whole run
  (`break`), logged as `Eroare la apelul FBI`.
- **`GetAllUsers` paging**: it passes `PageNumber` as Keycloak's `first`
  (an offset), and caches results for 300 minutes, so new users may not appear
  in the list for hours.
- **Register** sets `FirstName = "Ion"`, `LastName = "Popescu"` for every user
  and puts `ADMIN` in `RealmRoles` (ignored by Keycloak on create; the actual
  role is `request.Role`, assigned afterwards).
- **Errors leak details**: `GlobalExceptionMiddleware` returns
  `exception.Message` to the client in every environment, and login errors
  include Keycloak's raw error body.

Already fixed (from git history), so you recognise them if they come back:

| Problem | Fix |
|---|---|
| `GET /api/Users` threw a `NullReferenceException` (400) for users who never saved a location | `5333859`: returns 200 with `data: null` |
| Reports without a photo were stored as `"no image"` and stayed `Pending` (sent to the AI) | `5b822d9`: `FileUrl = ""`, no command sent, excluded from `/reports`; migration `ClearNoImageFileUrl` cleaned old rows |
| Scraper ran at every startup / the AI indexed victims and missing persons | `2b2f1a1`: `Scraper:RunAtStartup` (`auto`/`always`/`never`), new `PosterClassification` column |
| Swagger exposed in prod, failed migrations left a half-started container | `71aeb3c`: Swagger only in `Development`, migration exception rethrown, `/health` added |

## 7. Troubleshooting

| Symptom | Likely causes | How to check | Fix |
|---|---|---|---|
| Container restarts, never healthy | Migration failed; DB/Keycloak/RabbitMQ unreachable or wrong credentials | `scripts/dev-logs.sh backend`: `eroare la migrare`, `Npgsql` exceptions, RabbitMQ connection errors | Fix the migration or credentials; for a broken dev DB: `scripts/dev-reset.sh` |
| `POST /Auth/login` → 400 "Autentificarea nu este disponibilă..." | `KEYCLOAK_CLIENT_SECRET` ≠ secret in Keycloak | Backend log `Login esuat ... invalid_client`; Keycloak console → client `dotnet` → Credentials | Align the two ([Troubleshooting](../dev/troubleshooting.md#login-fails-with-400)) |
| Login → 400 with a validation message | Username > 10 chars or password > 20 | Response `message` | Use a shorter username, or relax `CreateLoginValidator` |
| Every call → 401 | No/expired token (1 h lifetime); wrong `Keycloak:Authority` so keys can't be fetched | Browser devtools `Authorization` header; backend log at first request | Log in again; check `Keycloak__Authority` points at `http://keycloak:8080/realms/<realm>` |
| Every call → 403 | User lacks `USER`/`ADMIN` realm role, or role name case differs | Decode the token (`realm_access.roles`) | Assign the role in Keycloak ([auth-keycloak.md](auth-keycloak.md)) |
| 400 with `type: "Error"` but the code looks fine | A DataAnnotation/FluentValidation rule failed | Response `message` array | Fix the input or the rule |
| 500 `{ type: "Error", message: [...] }` | Unhandled exception | Log line `A apărut o eroare neașteptată.` with stack trace | Fix the exception |
| Wanted list empty | Scraper still running, failed, or skipped (`auto` with existing rows) | Logs: `Descarc pagina`, `Eroare la apelul FBI`, `A crăpat Scraper-ul FBI!` | Wait; check outbound internet; `SCRAPER_RUN_AT_STARTUP=always` |
| Reports stay `Pending` | No consumer on a queue; python-ai failed; queue name mismatch | RabbitMQ console (consumers, ready messages); `scripts/healthcheck.sh --dev`; python-ai logs | See [face-recognition.md](face-recognition.md) and [messaging-rabbitmq.md](messaging-rabbitmq.md) |
| Report saved but no `AnalyzeFaceCommand` sent | `FileUrl` empty or `"no image"` (by design) | `SELECT "FileUrl" FROM "LocationWantedPersons" ORDER BY "Id" DESC LIMIT 5;` | Upload a photo first |
| No live updates in the UI | SignalR connection failed (nginx `/hubs/` upgrade); event name mismatch | Devtools → Network → WS; backend log `=== CLAIMS IN TOKEN ===` | Fix the route; compare event names |
| Broadcasts arrive but no nearby alerts / admin activity | Token missing or expired: the hub accepts anonymous connections, so no user id and no groups | Backend log `Nu am putut extrage UserId-ul din token!` | Log in again; see [auth-keycloak.md](auth-keycloak.md) |
| Nearby alert not received | No `Users` row (location never saved); farther than 10 km; user not connected or one of two tabs closed | `SELECT * FROM "Users";`; log `Distance to admin ...` | Save location on the my-location page; reload the page |
| New user missing from the admin users list | 300-minute cache in `GetAllUsers` | Log `citim useri din RAM` | Restart the backend or wait |
| `dotnet ef` fails with a connection error | Command needs the DB (`database update`, `migrations list`) | Error text | Set `ConnectionStrings__DefaultConnection` to `localhost:15433` ([Migrations](../dev/migrations.md#tooling)) |

## 8. Improvement roadmap

Ordered by value / effort. Effort: S = hours, M = a day or two, L = several days.

| # | Item | Why | Effort | Where to start |
|---|---|---|---|---|
| 1 | Integration test project | No tests anywhere; every refactor below is risky without them | M | New `fbi-backend.Tests` (xUnit) using `WebApplicationFactory<Program>` and a Postgres Testcontainer; start with login-free endpoints by faking the auth scheme. Docs: [Integration tests in ASP.NET Core](https://learn.microsoft.com/aspnet/core/test/integration-tests) |
| 2 | Validate JWT issuer and audience (security #2) | Tokens from any client of the realm are accepted | S–M | `Program.cs` `TokenValidationParameters`; add an audience mapper in `keycloak/realm-export.json`. See [auth-keycloak.md](auth-keycloak.md) |
| 3 | Restrict CORS (security #3) | Any origin with credentials | S | `AddCors` in `Program.cs`; read allowed origins from config (`PUBLIC_URL`) |
| 4 | Remove token/claim logging (security #4) | Tokens and claims end up in logs | S | `OnTokenValidated`, `SurveilanceHub.OnConnectedAsync`, `InvalidModelStateResponseFactory` |
| 5 | Mark failed analyses | Reports stuck in `Pending` forever | M | Python: set `Status = 2` and publish `success: false`; backend consumer: forward `Success` in `ReportProcessed`; frontend: show failure |
| 6 | Fix `ServiceResult` misuse in `reportLocation` / `GetSightings` | Errors returned as HTTP 200 | S | Return `new ServiceError(e.Message)` in the `catch` blocks |
| 7 | Move uploads behind the backend (security #1) | Public upload key in the JS bundle | M–L | New authenticated endpoint that streams to the file API, or nginx `auth_request`; see [file-api.md](file-api.md) |
| 8 | Remove dead code and unused integrations | Less to read, faster startup, no fake Supabase init | S | Stripe/Supabase/MailKit in `Program.cs` + csproj, `ImageService`, `UploadImageValidator`, `OrderStatus`, `PaymentType`, `Constants`, `/public-data`, `/secure-data`, the commented-out scraper and `fast-search` blocks, `readme`, `test.html` |
| 9 | Unique indexes | Duplicate favourites and FBI persons possible | S | `HasIndex(...).IsUnique()` in an `OnModelCreating` override in `AppDbContext`; clean duplicates in the migration first |
| 10 | `ConnectionMapping` per-connection removal | Multi-tab users lose alerts | S | `Remove(userId, connectionId)`; call it with `Context.ConnectionId` in `OnDisconnectedAsync` |
| 11 | Hide exception details in prod | Internal messages leak | S | `GlobalExceptionMiddleware`: inject `IWebHostEnvironment`, return the generic message unless `IsDevelopment()` |
| 12 | Fix `GetAllUsers` paging and cache | Wrong pages, stale list | S | `first: (PageNumber - 1) * PageSize`; shorter cache or invalidate in `RegisterAsync` |
| 13 | Efficient proximity query | Loads every `Users` row on each report | M | Bounding-box `Where` on lat/lng before Haversine, or PostGIS (bigger change) |
| 14 | Case-insensitive search with `ILIKE` | `ToLower().Contains` can't use indexes | S | `EF.Functions.ILike(p.Title, $"%{search}%")` |
| 15 | Scraper: full upsert | Changes on the FBI side are not imported | M | `FetchAndSaveFbiData` `else` branch: update fields, sync images/aliases/subjects; retry a failed page instead of `break` |
| 16 | Replace `Console.WriteLine` with `ILogger` | Log levels, filtering, structured logs | S–M | Grep `Console.WriteLine` in `fbi-backend/` |
| 17 | Refresh tokens (security #7) | 1 h tokens, no silent renewal | M | Login already returns `refresh_token` (`LoginResponse.RefreshToken`); add `POST /Auth/refresh` (`grant_type=refresh_token` in `AuthService`) and use it in the frontend |
| 18 | Clean `appsettings.json` (security #5) | Committed dev secrets, misleading defaults | S | Empty placeholders; fix `ReceiveQueue` |

## 9. Exercises

1. **Add a field end to end.** Add `IsAnonymous` (bool, default `false`) to a
   sighting: entity →
   migration → `ReportLocationRequest` → `reportLocation` → `LocationReportDto`
   → frontend form and sightings list.
   *Hints:* 5.2/5.3; `LocationReportDto` is a positional record, so the
   `Select(...)` in `GetSightings` must change too; check that python-ai's
   `UPDATE` still works.
2. **Trace a request through the pipeline.** Put breakpoints in
   `GlobalExceptionMiddleware.InvokeAsync`, `OnTokenValidated` and
   `FbiWanted.GetById`, then call the endpoint with an expired token, without
   a role, and with an id that doesn't exist.
   *Hints:* which breakpoints are hit in each case? Where does the 401 come
   from, if not from your code?
3. **Follow one sighting.** Report a sighting with a photo and, without reading
   the code first, find from the logs and the RabbitMQ console: the report id,
   the message on each queue, and the SignalR event.
   *Hints:* RabbitMQ console → Queues → "Get messages" only works while the
   consumer is stopped (`docker compose stop python-ai`); look at the envelope.
4. **Write the first test.** Create the test project from roadmap item 1 and
   test `GET /health` and an unauthenticated `GET /api/FbiWanted` (expect 401).
   *Hints:* `Program` must be visible to the test project (`public partial class Program {}`
   at the end of `Program.cs`); the Supabase init runs in tests too.
5. **Fix the multi-tab bug.** Reproduce it (two tabs, close one, report a
   sighting near you), then implement roadmap item 10.
   *Hints:* you need a `Users` row within 10 km; watch the
   `Admin ... is connected with N connections` log line.
