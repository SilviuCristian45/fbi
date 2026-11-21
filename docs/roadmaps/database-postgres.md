# Database (`db`, PostgreSQL 17)

One Postgres container holds two databases: the application database, whose
schema the backend owns through EF Core migrations, and Keycloak's database.
This guide is about the database itself: the actual tables, who writes them,
how it's created, backed up and inspected. How to write EF entities and
migrations is in [backend.md](backend.md#ef-core-vs-prisma--typeorm) and
[EF Core migrations](../dev/migrations.md).

## 1. What it does and where it sits

- Runs `postgres:17.12-alpine` as compose service `db`, data in the named
  volume `postgres_data`.
- `DB_NAME` (default `fbi`): wanted persons imported from the FBI API,
  sightings, AI match results, favourites, user locations.
- `KEYCLOAK_DB_NAME` (default `keycloak`): Keycloak's internal tables (users,
  credentials, sessions, realm config). Never touched by app code.
- A single superuser (`DB_USER`, default `fbi`) is used by everyone: backend,
  python-ai and Keycloak.

| Talks to | Direction | How |
|---|---|---|
| backend | in | EF Core / Npgsql, `Host=db;Port=5432;Database=${DB_NAME}` (`ConnectionStrings__DefaultConnection`); runs migrations at startup |
| python-ai | in | `psycopg2`, `DB_HOST=db`, `DB_PORT=5432`, raw SQL on 4 EF tables |
| Keycloak | in | JDBC `jdbc:postgresql://db:5432/${KEYCLOAK_DB_NAME}` |
| `scripts/backup.sh` / `restore.sh` | in | `docker compose exec db pg_dump / pg_restore / dropdb / createdb` |
| You | in | dev: `localhost:15433` (`DEV_DB_PORT`); prod: `docker compose exec db psql` on the VPS (no published port) |

```mermaid
flowchart LR
    be[backend] -- "EF Core (schema owner)" --> app[(DB_NAME = fbi)]
    ai[python-ai] -- "raw SQL: SELECT images,<br/>INSERT matches, UPDATE Status" --> app
    kc[Keycloak] --> kcdb[(KEYCLOAK_DB_NAME = keycloak)]
    init[postgres-init/script.sh] -. "CREATE DATABASE (empty volume only)" .-> kcdb
    bk[backup.sh] -. "pg_dump -Fc" .-> app & kcdb
    subgraph db["db container (postgres_data volume)"]
        app
        kcdb
    end
```

For a TS developer: think of a Prisma project where `prisma migrate deploy`
runs on every server start, plus a second service (python-ai) that writes the
same tables with hand-written SQL and no Prisma client, so schema changes
aren't type-checked on that side.

## 2. File map

| Path | What it is |
|---|---|
| `docker-compose.yaml` → `db` | Image, `POSTGRES_USER/PASSWORD/DB` from `DB_USER/DB_PASSWORD/DB_NAME`, `KEYCLOAK_DB_NAME` for the init script, volume `postgres_data`, `./postgres-init` mounted on `/docker-entrypoint-initdb.d`, healthcheck `pg_isready`. |
| `docker-compose.dev.yml` → `db` | Port `127.0.0.1:${DEV_DB_PORT:-15433}:5432`. |
| `docker-compose.prod.yml` → `db` | `restart: unless-stopped`, log rotation. No port. |
| `postgres-init/script.sh` | Creates `KEYCLOAK_DB_NAME` and grants privileges. Runs only on an empty data directory. |
| `fbi-backend/Data/AppDbContext.cs` | One `DbSet<T>` per table; no `OnModelCreating` (pure conventions). |
| `fbi-backend/models/Entities/` | Entity classes. `MatchResultToLocationReport.cs` contains class `PersonMatchResults`; `WantedAliases.cs` contains `WantedAlias`. |
| `fbi-backend/models/ReportStatus.cs` | `Pending = 0`, `Completed = 1`, `Failed = 2` (stored as `integer`). |
| `fbi-backend/Migrations/` | 13 migrations from `InitialCreate` to `ClearNoImageFileUrl`, plus `AppDbContextModelSnapshot.cs` (the current schema). |
| `fbi-backend/Program.cs` | `Npgsql.EnableLegacyTimestampBehavior`, `UseNpgsql(...)`, `context.Database.Migrate()` at startup. |
| `face-recog-microservice/main.py` | `fetch_images_from_postgres`, `fetch_person_counts`, `save_results_to_postgres`. |
| `scripts/backup.sh`, `scripts/restore.sh` | Dumps / restores both databases (plus bucket, realm JSON, face index). |
| `scripts/install-cron.sh` | Daily `backup.sh` via cron. |
| `scripts/dev-reset.sh` | Deletes all dev volumes, including `postgres_data`. |

Where each concept lives:

| Concept | File | Symbol |
|---|---|---|
| Table list | `Data/AppDbContext.cs` | `DbSet<...>` properties |
| Current columns, types, FKs, indexes | `Migrations/AppDbContextModelSnapshot.cs` | `BuildModel` |
| Timestamp mode | `Program.cs` | `AppContext.SetSwitch("Npgsql.EnableLegacyTimestampBehavior", true)` |
| Startup migration | `Program.cs` | `context.Database.Migrate()` |
| Data fix inside a migration | `Migrations/20261119091027_ClearNoImageFileUrl.cs` | `migrationBuilder.Sql(...)` |
| Python reads images | `main.py` | `fetch_images_from_postgres` |
| Python counts persons | `main.py` | `fetch_person_counts` |
| Python writes results | `main.py` | `save_results_to_postgres` |
| Scraper writes FBI data | `services/FbiscraperService.cs` | `FetchAndSaveFbiData` |
| Sighting insert | `services/WantedPersonsService.cs` | `reportLocation` |
| User location upsert | `services/UsersService.cs` | `setUserLocation` |
| Dump / restore | `scripts/backup.sh`, `scripts/restore.sh` | `dump_db`, `restore_db` |

## 3. Concepts to know

### The schema

Every name is **quoted PascalCase** (EF default with Npgsql): in `psql` you
must write `SELECT "Status" FROM "LocationWantedPersons"`. Unquoted
`locationwantedpersons` doesn't exist. Primary keys are `"Id" integer
GENERATED BY DEFAULT AS IDENTITY`. Every FK has a non-unique index and
`ON DELETE CASCADE`. All strings are `text` (no length limits).

```mermaid
erDiagram
    WantedPersons ||--o{ WantedImages : has
    WantedPersons ||--o{ WantedFiles : has
    WantedPersons ||--o{ WantedAliases : has
    WantedPersons ||--o{ WantedSubjects : has
    WantedPersons ||--o{ SaveWantedPersons : "saved by"
    WantedPersons ||--o{ LocationWantedPersons : "sighted in"
    LocationWantedPersons ||--o{ PersonMatchResults : "AI matches"
    WantedPersons {
        int Id PK
        text ExternalId "FBI uid, NOT NULL, not unique"
        text PathId "NOT NULL"
        text Title
        text PosterClassification
        text PersonClassification
        text Status
        timestamp ModifiedDate
    }
    WantedImages {
        int Id PK
        int WantedPersonId FK
        text OriginalUrl
        text LargeUrl
        text ThumbUrl
        text Caption
    }
    LocationWantedPersons {
        int Id PK
        int WantedPersonId FK
        numeric Latitude
        numeric Longitude
        text Description
        text UserId "Keycloak sub"
        text Username
        timestamp ReportedAt
        text FileUrl "'' = no photo"
        int Status "0 Pending, 1 Completed, 2 Failed"
    }
    PersonMatchResults {
        int Id PK
        int LocationWantedPersonId FK
        text ImageUrl "FBI image URL"
        float8 Confidence "percent 0-100"
    }
    SaveWantedPersons {
        int Id PK
        int WantedPersonId FK
        text UserId "Keycloak sub"
    }
    Users {
        int Id PK
        text UserId "Keycloak sub, not unique"
        numeric Latitude
        numeric Longitude
    }
```

Tables in detail:

| Table | Columns (besides `Id`) | Notes |
|---|---|---|
| `"WantedPersons"` | `ExternalId` (FBI `uid`), `PathId`, `Title`, `Description`, `Details`, `Caution`, `WarningMessage`, `Remarks`, `RewardText`, `RewardMin/Max`, `Sex`, `Race`, `Hair`, `Eyes`, `Complexion`, `Build`, `Nationality`, `PlaceOfBirth`, `Ncic`, `ScarsAndMarks`, `HeightMin/Max`, `WeightMin/Max`, `PublicationDate`, `ModifiedDate`, `Status`, `PosterClassification`, `PersonClassification` | Only `ExternalId` and `PathId` are `NOT NULL`. Several columns are never filled by the scraper ([backend.md 5.7](backend.md#57-map-a-new-field-from-the-fbi-api)). `Status` here is the FBI's text status, unrelated to `ReportStatus`. |
| `"WantedImages"` | `WantedPersonId`, `OriginalUrl`, `LargeUrl`, `ThumbUrl`, `Caption` | URLs point to fbi.gov. python-ai reads `OriginalUrl`/`LargeUrl`. |
| `"WantedFiles"` | `WantedPersonId`, `Url`, `Name` | PDF posters on fbi.gov. |
| `"WantedAliases"` | `WantedPersonId`, `Name` | |
| `"WantedSubjects"` | `WantedPersonId`, `Name` | python-ai excludes persons with a subject `ILIKE 'ViCAP%'`. |
| `"LocationWantedPersons"` | `WantedPersonId`, `Latitude`, `Longitude` (`numeric`), `Description`, `UserId`, `Username`, `ReportedAt`, `FileUrl`, `Status` | A sighting ("report"). `FileUrl` is the full public photo URL, including the domain; `''` when there's no photo. |
| `"PersonMatchResults"` | `LocationWantedPersonId`, `ImageUrl`, `Confidence` | Up to 5 rows per report, written by python-ai. `ImageUrl` is the FBI URL that was indexed (either `OriginalUrl` or `LargeUrl`, whichever was downloaded). `Confidence` = `(1 - cosine distance) * 100`, rounded to 2 decimals. |
| `"SaveWantedPersons"` | `WantedPersonId`, `UserId` | Favourites. No unique constraint. |
| `"Users"` | `UserId`, `Latitude`, `Longitude` | One row per app user who saved a location (not the Keycloak user list). No FK, no index. |
| `"__EFMigrationsHistory"` | `MigrationId`, `ProductVersion` | EF's bookkeeping, like Prisma's `_prisma_migrations`. |

**Cross-database references.** `UserId` columns hold Keycloak's `sub` (a
UUID string). The users themselves are in the other database, so there is no
FK: deleting a user in Keycloak leaves their reports, favourites and location
behind.

### Timestamps

`Npgsql.EnableLegacyTimestampBehavior` makes `DateTime` map to `timestamp
without time zone`. The backend writes `DateTime.UtcNow`, so values are UTC
but carry no zone. In SQL, compare with UTC:
`WHERE "ReportedAt" > (now() at time zone 'utc') - interval '1 day'`.
(The official image's default session time zone is UTC, so plain `now()`
usually works too, but don't rely on it.)

Official docs: [Date/Time Types](https://www.postgresql.org/docs/17/datatype-datetime.html).

### Who writes what

| Table | Writer | Operation | Code |
|---|---|---|---|
| `WantedPersons`, `WantedImages`, `WantedFiles`, `WantedAliases`, `WantedSubjects` | backend scraper | INSERT new persons with children; for existing ones (matched by `ExternalId`) UPDATE only `ModifiedDate`, `Status`, `PosterClassification`, `PersonClassification`. `SaveChangesAsync` once per page. | `FbiScraperService.FetchAndSaveFbiData` |
| `LocationWantedPersons` | backend | INSERT (`Status = 0`) | `WantedPersonsService.reportLocation` |
| `LocationWantedPersons` | **python-ai** | `UPDATE ... SET "Status" = 1 WHERE "Id" = %s` | `save_results_to_postgres` |
| `PersonMatchResults` | **python-ai** | multi-row `INSERT ("LocationWantedPersonId","ImageUrl","Confidence")` | `save_results_to_postgres` |
| `SaveWantedPersons` | backend | INSERT / `ExecuteDeleteAsync` | `WantedPersonsService` (save/unsave) |
| `Users` | backend | SELECT-then-INSERT/UPDATE | `UsersService.setUserLocation` |
| `__EFMigrationsHistory` | backend | at startup | `Database.Migrate()` |
| Python reads | python-ai | `SELECT wp."Id", wi."OriginalUrl", wi."LargeUrl" FROM "WantedImages" wi JOIN "WantedPersons" wp ...` filtered by `PosterClassification`, `PersonClassification <> 'Victim'`, no `ViCAP%` subject; `SELECT count(*) ... FROM "WantedPersons"` | `fetch_images_from_postgres`, `fetch_person_counts` |

python-ai opens a new `psycopg2` connection per call (no pool) and commits
the INSERT and the UPDATE in one transaction.

### Creation and initialisation

1. **Empty volume:** the official image's entrypoint runs `initdb`, creates
   `POSTGRES_USER` as **superuser** and `POSTGRES_DB`, then runs every script
   in `/docker-entrypoint-initdb.d/`, i.e. `postgres-init/script.sh`, which
   creates `KEYCLOAK_DB_NAME`.
2. **Non-empty volume:** step 1 is skipped entirely. Changing `DB_USER`,
   `DB_PASSWORD`, `DB_NAME` or `KEYCLOAK_DB_NAME` in `.env` afterwards does
   **not** change the database: the new values just stop matching.
3. **Keycloak** creates and migrates its own tables on start.
4. **Backend** runs `Database.Migrate()`: creates all EF tables on a fresh
   database, applies only missing migrations otherwise. On failure it rethrows
   and the container exits ([Migrations](../dev/migrations.md#how-migrations-are-applied)).
5. **Data:** on an empty `WantedPersons` table the scraper runs at startup
   (`SCRAPER_RUN_AT_STARTUP=auto`); the face index is built separately
   (`scripts/sync-faces.sh --full`).

Official docs: Docker Hub "postgres" image, section "Initialization scripts";
[Database Roles](https://www.postgresql.org/docs/17/user-manag.html).

### Backups: `pg_dump -Fc` vs. migrations

`prisma migrate` / EF migrations version the **schema**; `pg_dump` saves
**data + schema** at a point in time. `scripts/backup.sh` runs `pg_dump -Fc`
(custom format, compressed, restorable selectively with `pg_restore`) for each
database and `pg_dumpall --globals-only` for roles. `restore.sh` drops and
recreates each database and runs `pg_restore --no-owner --role=$POSTGRES_USER
--exit-on-error`. Full description: [Backup and restore](../prod/backup-restore.md#what-a-backup-contains).

After a restore, the backend's `Migrate()` upgrades an older dump to the
current schema on start. A dump **newer** than the running code (restored
after a `rollback.sh`) has migrations the code doesn't know; EF ignores
unknown history rows, but the code may not match the columns (unverified
beyond EF's documented behaviour; avoid this combination).

Official docs: [pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html),
[pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html).

### psql for a Prisma Studio user

| Want | psql |
|---|---|
| List databases / tables | `\l` / `\dt` |
| Describe a table | `\d "LocationWantedPersons"` |
| Switch database | `\c keycloak` |
| Expanded rows (wide tables) | `\x auto` |
| Timing | `\timing on` |
| Run a file | `\i file.sql` (inside the container) or `psql ... < file.sql` |
| Quit | `\q` |

GUI alternative: DBeaver / pgAdmin on `localhost:15433` in dev; in prod via
the client's SSH tunnel feature ([Admin consoles → Postgres](../prod/admin-consoles.md#postgres)).

Official docs: [psql](https://www.postgresql.org/docs/17/app-psql.html).

## 4. Run and debug it yourself

### Start, logs, connect

```bash
scripts/dev-up.sh db                 # only Postgres
scripts/dev-logs.sh db

# dev, with a local psql client
psql -h localhost -p 15433 -U fbi -d fbi          # password: DB_PASSWORD from .env

# dev, without installing anything
DC="docker compose -f docker-compose.yaml -f docker-compose.dev.yml --env-file .env"
$DC exec db psql -U fbi -d fbi

# prod, on the VPS (dc alias from docs/prod/README.md)
dc exec db psql -U fbi -d fbi
```

Inside the container no password is needed (local socket, `trust` for local
connections in the official image; unverified for this exact tag, but the
backup scripts rely on it).

### Useful one-off commands

```bash
$DC exec db pg_isready -U fbi -d fbi                       # what the healthcheck runs
$DC exec db psql -U fbi -d fbi -c '\dt'
$DC exec db psql -U fbi -d fbi -c 'SELECT "MigrationId" FROM "__EFMigrationsHistory" ORDER BY 1;'
$DC exec db psql -U fbi -l                                 # both databases present?
$DC exec -T db pg_dump -U fbi -Fc fbi > fbi-$(date +%F).dump   # ad-hoc dump
$DC exec -T db pg_dump -U fbi -d fbi -t '"LocationWantedPersons"' -Fc > reports.dump   # one table
```

In Git Bash on Windows, `-T` matters when redirecting output (no TTY
translation of binary data).

### Logs

Postgres logs go to stdout: connection errors, `FATAL: password
authentication failed for user`, `database "..." does not exist`, and on the
first start the init script's `Rulare script initializare baze de date
suplimentare...` / `Bazele de date au fost configurate cu succes!`. There is
no query logging by default. To see the SQL EF generates, raise the
`Microsoft.EntityFrameworkCore.Database.Command` log level in the backend
(`Logging__LogLevel__Microsoft.EntityFrameworkCore.Database.Command=Information`;
the env var form with dots is unverified, `appsettings.Development.json`
works for native runs).

### Verify

| Check | Expected |
|---|---|
| `$DC ps db` | `healthy` |
| `\l` | `fbi` and `keycloak` (or your `DB_NAME` / `KEYCLOAK_DB_NAME`) |
| `__EFMigrationsHistory` | last row `20261119091027_ClearNoImageFileUrl` (or newer) |
| `SELECT count(*) FROM "WantedPersons";` | > 0 after the first scraper run |
| `scripts/healthcheck.sh --dev` | all green |

## 5. Recipes

### 5.1 Add a table or a column

Follow [backend.md 5.2 (new entity)](backend.md#52-new-entity--migration) and
[5.3 (new column)](backend.md#53-new-column-on-an-existing-table). Database
side checklist:

1. New column on a table python-ai writes (`PersonMatchResults`,
   `LocationWantedPersons`): nullable or with a SQL default, otherwise the
   Python `INSERT` fails (`DB Save Error`).
2. Review the migration SQL: `dotnet ef migrations script --idempotent`.
   Look for `DROP`, `ALTER COLUMN ... TYPE` and `NOT NULL` without default.
3. Want a unique constraint or a non-FK index? Add `OnModelCreating` to
   `AppDbContext` (there is none yet) with `HasIndex(...)`. Clean duplicates in
   the same migration first (`migrationBuilder.Sql(...)`), or creation fails.
4. Prod: `release-push.sh --backup` so a restorable dump exists before the new
   backend migrates.

### 5.2 Run a manual SQL fix safely

Example: mark sightings stuck in `Pending` for more than an hour as `Failed`.

1. Back up first: `scripts/backup.sh` (or `--dev`), or at least the table:
   `pg_dump -t '"LocationWantedPersons"'` as in section 4.
2. Look before you touch:
   ```sql
   SELECT "Id", "ReportedAt", "FileUrl" FROM "LocationWantedPersons"
   WHERE "Status" = 0 AND "FileUrl" <> ''
     AND "ReportedAt" < (now() at time zone 'utc') - interval '1 hour';
   ```
3. Change inside a transaction and check the row count:
   ```sql
   BEGIN;
   UPDATE "LocationWantedPersons" SET "Status" = 2
   WHERE "Status" = 0 AND "FileUrl" <> ''
     AND "ReportedAt" < (now() at time zone 'utc') - interval '1 hour';
   -- psql prints "UPDATE n": is n what step 2 showed?
   COMMIT;   -- or ROLLBACK;
   ```
4. If the fix must also happen in other environments (dev → prod), put it in
   a migration with `migrationBuilder.Sql(...)` like `ClearNoImageFileUrl`
   instead of running it by hand.
5. Don't edit Keycloak's database by hand; use the console or `kcadm.sh`
   ([auth-keycloak.md](auth-keycloak.md)).

### 5.3 Backup now, restore into dev

Steps and options are in [Backup and restore](../prod/backup-restore.md);
testing a prod backup locally is
[Testing restores](../prod/backup-restore.md#testing-restores). Summary:

```bash
# prod (VPS): take one now
scripts/backup.sh
# PC: fetch it and restore into the dev stack (replaces ALL dev data, asks for "restore")
scp -r deploy@<server-ip>:fbi/backups/<timestamp> ./fbi-backups/
scripts/restore.sh --dev ./fbi-backups/<timestamp>
```

Restore only the app database, keeping dev's Keycloak users: there's no flag
for one database (`--skip-db` skips both). Do it by hand:

```bash
$DC stop backend python-ai
$DC exec db sh -c 'dropdb -U "$POSTGRES_USER" --force fbi && createdb -U "$POSTGRES_USER" fbi'
$DC exec -T db pg_restore -U fbi -d fbi --no-owner --role=fbi < ./fbi-backups/<timestamp>/postgres/app.dump
scripts/dev-up.sh backend python-ai
```

Restoring a prod dump into dev brings prod reports whose `UserId` values
don't exist in dev Keycloak, and photo URLs with the prod domain.

### 5.4 Inspect a report and its matches

```sql
-- latest reports
SELECT l."Id", l."ReportedAt", l."Username", l."Status", wp."Title",
       count(m."Id") AS matches
FROM "LocationWantedPersons" l
JOIN "WantedPersons" wp ON wp."Id" = l."WantedPersonId"
LEFT JOIN "PersonMatchResults" m ON m."LocationWantedPersonId" = l."Id"
GROUP BY l."Id", wp."Title"
ORDER BY l."Id" DESC LIMIT 10;

-- one report's matches, resolved back to the matched person
SELECT m."Confidence", m."ImageUrl", wp."Id" AS person_id, wp."Title"
FROM "PersonMatchResults" m
LEFT JOIN "WantedImages" wi ON m."ImageUrl" IN (wi."OriginalUrl", wi."LargeUrl")
LEFT JOIN "WantedPersons" wp ON wp."Id" = wi."WantedPersonId"
WHERE m."LocationWantedPersonId" = 42
ORDER BY m."Confidence" DESC;
```

`Status = 1` with zero matches is normal (no face found, or nobody above the
0.40 distance threshold); `Status = 0` with a non-empty `FileUrl` for more
than a minute means the analysis never finished
([face-recognition.md](face-recognition.md)).

### 5.5 Reset the dev database

| Goal | Command |
|---|---|
| Everything (app DB, Keycloak, uploads, queues, face index) | `scripts/dev-reset.sh` ([Start over](../dev/troubleshooting.md#start-over)) |
| Only the app DB, keep Keycloak users | `$DC stop backend python-ai` → `$DC exec db sh -c 'dropdb -U "$POSTGRES_USER" --force fbi && createdb -U "$POSTGRES_USER" fbi'` → `scripts/dev-up.sh backend python-ai`. Migrations recreate the schema and the scraper refills `WantedPersons` (empty table → `auto` runs it). |
| Only sightings and matches | `TRUNCATE "LocationWantedPersons" RESTART IDENTITY CASCADE;` (cascades to `PersonMatchResults`) |

After resetting the app DB, the face index still holds FBI URLs, which stay
valid; check with `curl http://localhost:18006/index-status` once the scraper
finished, and run `scripts/sync-faces.sh --dev` if it differs.

### 5.6 Create a read-only user

For a BI tool or a teammate who must not write:

```sql
-- as fbi, in database fbi
CREATE ROLE reader LOGIN PASSWORD 'choose-a-long-password';
GRANT CONNECT ON DATABASE fbi TO reader;
GRANT USAGE ON SCHEMA public TO reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO reader;
-- tables created later by migrations (run as fbi) are readable too:
ALTER DEFAULT PRIVILEGES FOR ROLE fbi IN SCHEMA public GRANT SELECT ON TABLES TO reader;
```

Caveats:

- Roles are cluster-wide and not in `app.dump`. But the `GRANT`s **are** in
  the dump: restoring onto a fresh volume where `reader` doesn't exist makes
  `pg_restore --exit-on-error` (used by `restore.sh`) fail. Recreate the role
  first (it's listed in `postgres/globals.sql`), or drop it before your next
  backup.
- Don't grant anything on the `keycloak` database.
- In prod there is no published port; the reader still needs SSH access or a
  tunnel ([Admin consoles → Postgres](../prod/admin-consoles.md#postgres)).

Official docs: [GRANT](https://www.postgresql.org/docs/17/sql-grant.html),
[ALTER DEFAULT PRIVILEGES](https://www.postgresql.org/docs/17/sql-alterdefaultprivileges.html).

### 5.7 Check the database size

```sql
SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database ORDER BY 2 DESC;

SELECT relname AS table, pg_size_pretty(pg_total_relation_size(relid)) AS total,
       n_live_tup AS rows
FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC;
```

Photos live in the bucket, not in Postgres, so the app DB stays small; the
biggest tables are usually `WantedPersons` (long `Description`/`Details`) and
Keycloak's session/event tables. Volume size on disk:
`docker system df -v | grep postgres_data`.

### 5.8 Daily backups in prod

`scripts/install-cron.sh` (as the deploy user) installs a daily `backup.sh`
at 03:30 plus logrotate; add `BACKUP_REMOTE` for off-site copies. See
[Daily backup with cron](../prod/backup-restore.md#daily-backup-with-cron) and
[Off-site copies](../prod/backup-restore.md#off-site-copies-rclone). Check the
first run in `logs/backup.log`.

## 6. Pitfalls and couplings

- **python-ai's raw SQL is a hidden schema consumer.** Renaming
  `PersonMatchResults`, `LocationWantedPersons`, `WantedImages`,
  `WantedPersons`, `WantedSubjects` or the columns it uses (`Status`,
  `OriginalUrl`, `LargeUrl`, `PosterClassification`, `PersonClassification`,
  `WantedSubjects.Name`, ...) or renumbering `ReportStatus` compiles fine and
  breaks at runtime ([Coupling with the Python service](../dev/migrations.md#coupling-with-the-python-service)).
- **python-ai reports success even when its DB write fails.**
  `save_results_to_postgres` catches every exception and only prints
  `DB Save Error`; `process_rabbitmq_message` then publishes
  `{"success": true}`. The backend broadcasts `ReportProcessed` (`COMPLETED`)
  while the row stays `Status = 0` with no matches.
- **Init happens once.** `postgres-init/script.sh` and the `POSTGRES_*`
  variables are used only on an empty volume. A changed `DB_PASSWORD` after
  the first start means every service fails with `password authentication
  failed`; change it in Postgres too (`ALTER ROLE fbi PASSWORD '...'`) or reset.
- **One superuser for everything.** Backend, python-ai and Keycloak share
  `DB_USER`, a superuser. A SQL injection or bug in any of them can touch both
  databases.
- **No unique constraints, few indexes.** Only PKs and FK indexes exist.
  `WantedPersons.ExternalId` (looked up for every FBI item by the scraper),
  `SaveWantedPersons (UserId, WantedPersonId)` and `Users.UserId` are neither
  unique nor indexed. `setUserLocation` is select-then-insert, so two
  concurrent saves for a new user can create two `Users` rows; later reads
  pick one arbitrarily.
- **Cascades.** Deleting a `WantedPersons` row deletes its sightings and their
  matches. Nothing deletes persons today, but a future "remove from FBI list"
  sync would wipe user reports.
- **Full URLs in the data.** `LocationWantedPersons.FileUrl` contains the
  public domain; moving domains needs an `UPDATE`
  ([Restoring onto a different domain](../prod/backup-restore.md#restoring-onto-a-different-domain)).
  `PersonMatchResults.ImageUrl` must equal the URL in the face index, which
  is keyed by FBI URL; if the FBI changes image URLs, old matches no longer
  resolve to a `WantedImages` row.
- **Migrations at startup.** A bad migration takes the backend down, and
  `rollback.sh` restores images, not the schema. Back up before deploying.
- **Major Postgres upgrades.** Changing the image from 17 to a newer major
  version on an existing volume won't start (data directory format). Upgrade
  by dump → new volume → restore; also check the official image's release
  notes for data-path changes (unverified for 18+).
- **`numeric` coordinates.** `Latitude`/`Longitude` are unbounded `numeric`
  (C# `decimal`); fine for storage, but the proximity check loads every
  `Users` row and computes Haversine in C#.
- **Ports.** Dev Postgres is on host port 15433; python-ai's own default
  `DB_PORT` is 5433 (for native runs, see [Local setup](../dev/local-setup.md#face-recognition-service-face-recog-microservice)).
  Inside Docker everything uses `db:5432`.

Already fixed (from git history):

| Problem | Fix |
|---|---|
| Reports without a photo stored `"no image"` in `FileUrl` and stayed `Pending` | `5b822d9`: `FileUrl = ''`; migration `ClearNoImageFileUrl` rewrote old rows |
| AI indexed victims and missing persons | `2b2f1a1`: column `PosterClassification` (migration `AddPosterClassification`); python-ai filters on it |
| Keycloak DB name hardcoded (`keycloak`, and `GRANT ... ON DATABASE fbi`) in the init script | `e244451`: names from `KEYCLOAK_DB_NAME` / `POSTGRES_DB` |
| Postgres published on all interfaces (`${DB_PORT_EXTERNAL}:5432`) in the legacy compose | `e244451` / `0fd38ed`: no port in prod; dev only on `127.0.0.1:15433` |
| `GET /api/Users` crashed when the user had no `Users` row | `5333859`: returns `data: null` |
| Failed migrations left a half-started backend | `71aeb3c`: exception rethrown, container exits |

## 7. Troubleshooting

| Symptom | Likely causes | How to check | Fix |
|---|---|---|---|
| `db` unhealthy | Corrupt or incompatible volume (image major changed); disk full | `scripts/dev-logs.sh db`; `df -h` on the VPS | Revert the image tag; free disk; restore a backup into a new volume |
| Keycloak fails: `database "keycloak" does not exist` | Volume created before the init script, or `KEYCLOAK_DB_NAME` renamed | `$DC exec db psql -U fbi -l` | `$DC exec db createdb -U fbi <name>` then restart Keycloak, or `dev-reset` |
| Every service: `password authentication failed` | `DB_PASSWORD` / `DB_USER` changed after the first start | Postgres log | `ALTER ROLE` to the new password, or revert `.env` |
| Backend exits: `eroare la migrare` | Migration fails on existing data (duplicates, NOT NULL) or a manual schema change | Backend log; `SELECT * FROM "__EFMigrationsHistory"` | Fix the migration; in dev reset; in prod restore the pre-deploy backup |
| `relation "locationwantedpersons" does not exist` in your SQL | Missing double quotes | — | Quote names: `"LocationWantedPersons"` |
| python-ai `DB Connection Error` / `DB Save Error` | Wrong `DB_*` env; schema drift | python-ai log; `\d "PersonMatchResults"` | Fix env; align `main.py` with the schema |
| Reports `Completed` in the UI live, `Pending` after reload | `DB Save Error` swallowed (section 6) | python-ai log around the job id | Fix the underlying DB error |
| `psql: connection refused` on 15433 | Dev stack down; port changed (`DEV_DB_PORT`); prod has no port | `$DC ps db` | Start it; use `exec db psql` |
| `restore.sh` dies in `pg_restore` | Missing role referenced by GRANTs/ownership; dump from a newer Postgres major | Error text | Create the role; restore with the matching or newer server version |
| Times look shifted by hours | Comparing `timestamp without time zone` (UTC) with local time | `SELECT now(), now() at time zone 'utc';` | Compare against UTC |
| DB grows | Keycloak sessions/events, many sightings | Size queries (5.7) | Disable/expire Keycloak events; archive old sightings |

## 8. Improvement roadmap

Effort: S = hours, M = a day or two, L = several days.

| # | Item | Why | Effort | Where to start |
|---|---|---|---|---|
| 1 | Make python-ai's DB failures visible | Reports "complete" without results | S | `save_results_to_postgres`: re-raise or return `False`; publish `success: false` and set `Status = 2`; see [face-recognition.md](face-recognition.md) |
| 2 | Unique indexes + lookup indexes | Duplicates; seq scans in the scraper | S | `OnModelCreating` in `AppDbContext`: unique `ExternalId`, unique `(UserId, WantedPersonId)` on `SaveWantedPersons`, unique `Users.UserId`; dedupe in the migration |
| 3 | Separate DB roles | Least privilege; Keycloak and python-ai can't touch app tables freely | M | Init script (fresh volumes) + a one-off SQL for existing ones: `app_owner` for migrations, `ai_worker` with `SELECT` on the image tables, `INSERT` on `PersonMatchResults`, `UPDATE ("Status")` on `LocationWantedPersons`; a `keycloak` role owning only its DB |
| 4 | Store relative photo paths | Domain moves need SQL rewrites | M | Store the object key; build the URL in the API/DTO; python-ai builds it from config |
| 5 | Move off legacy timestamps | `timestamptz` is the Npgsql default and avoids time zone confusion | M | Remove the switch, use `DateTime` with `Kind=Utc`, migration altering columns to `timestamptz` ([Npgsql docs](https://www.npgsql.org/efcore/), "Date and time" section) |
| 6 | Restore one database at a time | Can't restore the app DB without overwriting Keycloak | S | `restore.sh`: `--only-app` / `--only-keycloak` flags in `restore_db` calls |
| 7 | Point-in-time recovery | Daily dumps lose up to 24 h | L | WAL archiving (`archive_mode`, e.g. with pgBackRest or WAL-G); see [Continuous Archiving](https://www.postgresql.org/docs/17/continuous-archiving.html) |
| 8 | Basic tuning and monitoring | Defaults on a small VPS | S–M | `mem_limit` for `db` in prod, `shared_buffers`/`work_mem` via `command: postgres -c ...`; enable `pg_stat_statements` |
| 9 | PostGIS for proximity | Haversine over every `Users` row in C# | L | `postgis/postgis` image, geography column, `ST_DWithin`; Npgsql NetTopologySuite plugin |
| 10 | Clean up orphaned user data | Deleting a Keycloak user leaves rows | M | Admin endpoint or job comparing `UserId`s with the Admin REST API |

## 9. Exercises

1. **Map the schema yourself.** Without reading this guide's table, use
   `\dt`, `\d "LocationWantedPersons"` and `\d "PersonMatchResults"` to draw
   the FKs and indexes, then compare with `AppDbContextModelSnapshot.cs`.
   *Hints:* which `\d` section shows "Referenced by"? Which columns have an
   index without being an FK?
2. **Follow one sighting in SQL.** Report a sighting with a photo, then watch
   its row change: run the 5.4 query before and after the analysis.
   *Hints:* which service wrote each column? Use `\watch 2` in psql to rerun
   a query every 2 seconds.
3. **Break the coupling on purpose (dev only).** Add a `NOT NULL` column
   without default to `PersonMatchResults` via a migration, report a sighting,
   and find the evidence in three places (python-ai log, DB, UI). Then revert.
   *Hints:* section 6 explains why the UI may still say "completed"; undoing a
   migration is in [EF Core migrations](../dev/migrations.md#common-commands).
4. **Practise a restore.** Take `scripts/backup.sh --dev`, delete a few
   sightings, and restore only the app DB with the 5.3 commands.
   *Hints:* which services must be stopped first, and why? What happens to the
   face index?
5. **Add the unique indexes (roadmap 2).** Write the migration, including the
   dedupe SQL, and test it on a DB where you saved the same favourite twice.
   *Hints:* `migrationBuilder.Sql` runs in order with the generated
   operations; keep the lowest `Id` per group with `DELETE ... USING`.
