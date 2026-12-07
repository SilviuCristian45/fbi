# Database migrations (TypeORM & EF Core)

**`fbi-backend-nestjs/` (NestJS / TypeORM)** is now the active backend for all
new development; **`fbi-backend/` (.NET / EF Core)** is kept frozen as a legacy
fallback. Both target the exact same PostgreSQL database and PascalCase schema:

- **`NestJS` (`fbi-backend-nestjs/`, active):** TypeORM migrations live in
  `fbi-backend-nestjs/src/database/migrations/` (starting with
  `1700000000000-InitialFbiSchema.ts`, which uses `CREATE TABLE IF NOT EXISTS`
  so it runs safely against an existing EF-created database as well as a fresh
  one).
- **`.NET` (`fbi-backend/`, legacy):** historical EF Core migrations live in
  `fbi-backend/Migrations/`.

## NestJS (TypeORM) migrations — active

`fbi-backend-nestjs` runs pending TypeORM migrations automatically at startup
(`migrationsRun: true` in `src/app.module.ts`) against the exact PascalCase
tables used by `python-ai`.

To run migrations manually against the dev database (using
`fbi-backend-nestjs/.env`):

```bash
cd fbi-backend-nestjs
npm run migration:run
```

Then rebuild the NestJS backend to apply it in the dev stack:
`scripts/dev-up.sh --nestjs backend` (PowerShell: `.\scripts\dev-up.ps1 -NestJS backend`).

> **PascalCase convention:** keep table and column names in PascalCase (matching
> the existing schema) so `face-recog-microservice/main.py` and existing
> databases stay compatible. If you still need fallback compatibility with
> `fbi-backend/`, mirror schema changes in EF Core as well.

## Legacy `.NET` (EF Core) migrations

`fbi-backend/` is frozen for reference/fallback. Its `Program.cs` calls `context.Database.Migrate()` at startup, in every
environment. Pending migrations are applied automatically when the legacy backend
container starts: after `scripts/dev-up.sh` or `scripts/prod-deploy.sh` (run
by `scripts/release-push.sh` from the PC).

If a migration fails, the exception is logged ("A apărut o eroare la
migrare: ...") and **rethrown**: the process exits, the container restarts
(prod restart policy), and the healthcheck never turns green. `dev-up` and
`prod-deploy` report the failure and print the backend logs, and `prod-deploy`
names the migration as the cause.

`dotnet ef database update` is not needed for normal work.

### EF Core tooling

```bash
dotnet tool install --global dotnet-ef --version 9.*
```

Design-time commands build the project and run `Program.cs` up to
`builder.Build()`. `migrations add` / `remove` don't need a database
connection. Commands that do (`database update`, `migrations list`) need the
connection string pointed at the dev database:

```bash
# bash
export ConnectionStrings__DefaultConnection="Host=localhost;Port=15433;Database=fbi;Username=fbi;Password=dev_db_password"
# PowerShell
$env:ConnectionStrings__DefaultConnection = "Host=localhost;Port=15433;Database=fbi;Username=fbi;Password=dev_db_password"
```

### EF Core common commands

```bash
cd fbi-backend
dotnet ef migrations add AddSomething      # create a migration from model changes
dotnet ef migrations remove                # remove the last, NOT yet applied migration
dotnet ef migrations list                  # needs the DB connection
dotnet ef migrations script --idempotent -o migrate.sql   # review the SQL
dotnet ef database update                  # optional: apply now instead of at startup
```

If you already applied a migration and want to undo it in dev, either roll the
database back (`dotnet ef database update <PreviousMigration>`, then
`migrations remove`) or reset the dev data with `scripts/dev-reset.sh`.

## Coupling with the Python service

`face-recog-microservice/main.py` writes EF-managed tables with raw SQL:

- `INSERT INTO "PersonMatchResults" ("LocationWantedPersonId", "ImageUrl", "Confidence")`
- `UPDATE "LocationWantedPersons" SET "Status" = 1 WHERE "Id" = ...` (1 =
  `ReportStatus.Completed`)
- `SELECT wi."OriginalUrl", wi."LargeUrl" FROM "WantedImages" wi JOIN "WantedPersons" wp ...`

When a migration renames or retypes any of these tables or columns, or when you
change `ReportStatus` values (`Pending = 0`, `Completed = 1`, `Failed = 2`),
update `main.py` in the same change. Then run the
[face recognition test](testing-face-recognition.md): the build won't catch the
mismatch, and reports just stay `Pending`.

## Production

- Migrations run during `prod-deploy` (from `release-push`), when the new
  backend container starts.
- **Take a backup before deploying a migration**: `release-push.sh --backup`
  (or `scripts/backup.sh` on the VPS). `scripts/rollback.sh` brings back the old
  images but not the old schema.
  There are no automated down-migrations. Rolling back a schema change means
  restoring the database backup ([Update and rollback](../prod/update-and-rollback.md)).
- Prefer additive migrations (new columns nullable or with defaults), so the
  previous backend version keeps working if you roll back the code only.
