# Product roadmap and future directions

A product-level plan for the project: where it is today, which features are
worth building next, and in what order. The component guides in this folder
say *how* to change each service; this page says *what* to build and *why*.

Written for a personal project worked on occasionally, so every item is cut
into small pieces that fit one or two evening sessions and leave the app
deployable after each one.

## 1. Summary

The app (UI brand: **Martor**, Romanian for "witness") already covers the full loop of a sighting:
browse wanted persons, report a sighting with a photo and a map location, run
face recognition asynchronously, and push live updates. It runs in production
with scripts for release, rollback and backup.

What is missing is mostly the **second half of each flow**: a reporter never
sees what happened to their report, an admin can't act on a match, failed
analyses stay `Pending`, and alerts disappear when the toast closes. Closing
those loops gives the biggest product gain for the smallest effort, and makes
the demo much stronger.

Recommended order:

| Milestone | Theme | Goal | Size |
|---|---|---|---|
| **M0** | Stabilize | Fix the known bugs that hurt demos and trust; add CI and a first test | 4–6 sessions |
| **M1** | Close the loop | Report lifecycle: failed status, "My reports", admin review of matches | 6–8 sessions |
| **M2** | Stay informed | Notification center, configurable alert radius, admin user management | 5–7 sessions |
| **M3** | Smarter recognition | Embeddings in Postgres (pgvector), more persons and images, better match UI | 6–10 sessions |
| **M4** | Show it off | Demo mode, landing page, case study, mobile/PWA polish | 4–6 sessions |
| Later | Ideas | Heatmaps, route prediction, email digests, observability stack | open-ended |

A "session" here means about 2–3 focused hours.

## 2. Where the project is today

### Strengths

- **End-to-end flow works**: upload → report → RabbitMQ → DeepFace → Postgres
  → SignalR, in dev and prod.
- **Real infrastructure**: Keycloak, RabbitMQ, S3-compatible storage, nginx +
  TLS, Docker Compose overlays, release over SSH, rollback, backups.
- **Recent UI redesign** with design tokens, light/dark theme and base
  components (`fbi-frontend/src/components/ui`).
- **Documentation**: architecture, dev, prod and per-component guides.

### Gaps (product view)

| Gap | Who feels it | Today |
|---|---|---|
| Reporter never learns the result | USER | Analysis results are visible only on the admin `/reports` page |
| Failed analysis looks "in progress" forever | ADMIN | `ReportStatus.Failed` is never written |
| Admins can see matches but not act on them | ADMIN | No confirm / dismiss, no notes |
| Alerts are lost after the toast | USER, ADMIN | No persisted notifications; the alert radius is hard-coded at 10 km |
| No user management UI | ADMIN | `POST /api/Auth/register` and `GET /api/Auth/users` exist, no page uses them |
| Sessions end abruptly | everyone | 1 h token, no refresh; expired token = silent anonymous SignalR |
| Only 100 fugitives are recognisable | demo | `SYNC_MAX_PERSONS=100`, one image per person, index in a pickle file |
| Little FBI data is shown | USER | Many `WantedPerson` columns exist but are never filled by the scraper |
| No safety net | you | No tests, no CI; 28 known bugs in [TODO.md](../../TODO.md#3-known-bugs-found-while-writing-roadmaps) |

## 3. Working principles for a solo, part-time project

1. **One item = one branch = one to three sessions.** If a feature is bigger,
   split it until each piece ships on its own (backend first, behind no UI, is
   fine).
2. **Always leave `dev` deployable.** Prefer additive migrations (new nullable
   columns), so a half-finished feature never blocks a release.
3. **Write the "next step" before stopping.** End each session with a line in
   the branch's PR description or in `TODO.md`: what's done, what's next, what
   was surprising. Picking up after three weeks is the real bottleneck.
4. **Fix before you build in the same area.** Each milestone starts with the
   known bugs in the components it touches.
5. **Demo value counts.** For a portfolio project, a feature that makes the
   2-minute demo clearer beats a feature that is technically deeper.
6. **Don't add infrastructure you won't maintain.** Every new container is
   something to upgrade, back up and debug alone.

## 4. Milestones and features

Each feature lists: the problem, the user story, the scope, acceptance
criteria, components touched (with the guide to read), effort in sessions,
dependencies and risks.

### M0: Stabilize

#### F0.1 Continuous integration

- **Problem:** nothing checks that the five images still build or that lint
  passes; breakage is found during a release.
- **Story:** as the maintainer, I want every push to `dev` to build all
  services and lint the frontend, so I find breakage the same day.
- **Scope:** GitHub Actions workflow: `dotnet build` for both .NET services,
  `npm ci && npm run lint && npm run build` for the frontend, `python -m
  compileall` (or `ruff`) for python-ai, `docker compose config` for both
  overlays (prod must contain no `build:`).
- **Acceptance:** a failing build or lint marks the commit red; the run takes
  under 10 minutes.
- **Touches:** new `.github/workflows/ci.yml`; [deploy-and-ops.md](deploy-and-ops.md).
- **Effort:** 1 session. **Risk:** the python-ai image is heavy; don't build it
  in CI at first, only check the code.

#### F0.2 First backend tests

- **Problem:** every refactor in M1–M3 touches `WantedPersonsService`, with no
  safety net.
- **Scope:** `fbi-backend.Tests` with `WebApplicationFactory`, a Postgres
  Testcontainer and a fake auth scheme; tests for `GET /health`, the
  401/403 matrix, `report-location` with and without a photo (message sent or
  not).
- **Acceptance:** `dotnet test` green locally and in CI.
- **Touches:** [backend.md](backend.md#8-improvement-roadmap) item 1.
- **Effort:** 2 sessions. **Depends on:** F0.1 (to run them in CI).

#### F0.3 Fix the bugs that break the demo

From [TODO.md → Known bugs](../../TODO.md#3-known-bugs-found-while-writing-roadmaps),
in this order:

1. SignalR hub accepts anonymous connections (add `[Authorize]`).
2. `reportLocation` returns 200 on failure; `fetchWithGeneric` turns non-JSON
   errors into parse errors (users see nonsense messages).
3. `/reports` reloads the wrong page after an analysis.
4. Analysis is not paused during a face sync.
5. `fileUrl` is not validated (accept only URLs under `FILES_PUBLIC_URL`).
6. A face sync blocks the next release build (gitignore or commit the logs).

- **Acceptance:** each bug has a commit referencing its TODO entry, and the
  entry is removed.
- **Effort:** 2–3 sessions (most are S).

### M1: Close the loop on reports

#### F1.1 Failed analyses

- **Problem:** reports stay `Pending` forever when the photo can't be
  downloaded or the DB write fails.
- **Story:** as an admin, I want to see that an analysis failed and why, so I
  can retry or dismiss it.
- **Scope:** python-ai writes `Status = 2` and publishes `success: false` with
  a short `reason`; backend forwards `success` in `ReportProcessed`; `/reports`
  shows a "Failed" badge with the reason; a "Retry" button re-sends the
  `AnalyzeFaceCommand` (new admin endpoint).
- **Acceptance:** stopping nginx during an analysis produces a Failed report
  within a minute; Retry after restarting nginx completes it.
- **Touches:** [face-recognition.md](face-recognition.md) recipe 5.5,
  [messaging-rabbitmq.md](messaging-rabbitmq.md), [backend.md](backend.md),
  [frontend.md](frontend.md). New column `FailureReason` (nullable), and the
  raw SQL in `main.py`.
- **Effort:** 2 sessions.

#### F1.2 "My reports" for every user

- **Problem:** a USER reports a sighting and never hears about it again.
- **Story:** as a user, I want a page listing my sightings with their status
  and whether the photo matched someone, so reporting feels worthwhile.
- **Scope:** `GET /api/FbiWanted/my-reports` (paged, filtered by `UserId` from
  the token); page `/my-reports` in the nav; live status change via the
  existing `ReportProcessed` event, sent to the reporter only
  (`ConnectionMapping`) instead of to everyone.
- **Decision to make:** show the matched person to the reporter, or only "a
  possible match was found, an agent will review it"? The second is more
  realistic and avoids exposing raw confidence scores.
- **Acceptance:** a report made in one tab changes from Pending to Analyzed in
  the list without reload; other users don't receive the event.
- **Effort:** 2 sessions.

#### F1.3 Admin review of matches

- **Problem:** matches are a list of URLs and percentages; nothing happens next.
- **Story:** as an admin, I want to confirm or dismiss each match and add a
  note, so the data reflects human decisions, not just the model.
- **Scope:** new columns on `PersonMatchResults` (`Decision`: none / confirmed
  / dismissed, `DecidedBy`, `DecidedAt`, `Note`) or a new `MatchReviews` table;
  side-by-side view (report photo vs FBI photo) in the analysis modal;
  report-level status `Reviewed`. Confirmed matches appear on the person's page
  and in the PDF dossier.
- **Acceptance:** confirming a match updates the person's sightings and the
  dossier; dismissed matches are hidden by default.
- **Risks:** `PersonMatchResults` is written by Python with raw SQL. New
  columns must be nullable or defaulted ([database-postgres.md](database-postgres.md)).
  Prefer a separate `MatchReviews` table to avoid touching the Python insert.
- **Effort:** 3 sessions.

#### F1.4 Reports without a photo, done properly

- **Problem:** photo-less reports are stored with `FileUrl = ""` and hidden
  from `/reports`, so admins never see them.
- **Scope:** `/reports` gets a filter (with photo / without / all); photo-less
  reports show "No analysis (no photo)" instead of disappearing.
- **Effort:** 1 session.

### M2: Stay informed

#### F2.1 Notification center

- **Problem:** `ReceiveActivity` alerts vanish after 10 seconds; offline users
  never get them.
- **Story:** as a user, I want a bell with my recent alerts (read/unread), so
  I don't miss a nearby sighting.
- **Scope:** `Notifications` table (`UserId`, `Type`, `Payload`, `CreatedAt`,
  `ReadAt`); the backend writes a row whenever it sends `ReceiveActivity`;
  `GET /api/notifications`, `POST /api/notifications/{id}/read`; bell +
  dropdown in `AppShell`; the live event also increments the counter.
- **Acceptance:** an alert sent while the user is offline shows up at the next
  login.
- **Effort:** 2–3 sessions. **Depends on:** F0.3 item 1 (authenticated hub).

#### F2.2 Configurable alert radius and mute

- **Problem:** 10 km is hard-coded; some users want more, some none.
- **Scope:** `AlertRadiusKm` (nullable, default 10) and `AlertsEnabled` on
  `Users`; controls on `/my-location`; proximity check uses the user's value.
  Fix the multi-tab `ConnectionMapping` bug in the same branch.
- **Effort:** 1–2 sessions.

#### F2.3 Admin user management

- **Problem:** creating users requires the Keycloak console or curl.
- **Scope:** `/admin/users` page using the existing `GET /api/Auth/users` and
  `POST /api/Auth/register`; fix paging, cache, the hard-coded first/last name
  and the 10-character username limit first; add enable/disable and role
  change.
- **Acceptance:** an admin creates a USER from the UI and that user can log in.
- **Touches:** [auth-keycloak.md](auth-keycloak.md), [backend.md](backend.md).
- **Effort:** 2–3 sessions.

#### F2.4 Refresh tokens and graceful expiry

- **Problem:** after 1 h every call fails and the user is thrown to login;
  SignalR silently goes anonymous.
- **Scope:** `POST /api/Auth/refresh` (login already returns
  `refresh_token`); `authFetch` retries once after refreshing; SignalR's
  `accessTokenFactory` returns the fresh token; then lower
  `accessTokenLifespan` to 5–15 minutes (security-checklist item 7).
- **Effort:** 2 sessions.

### M3: Smarter recognition

#### F3.1 Embeddings in Postgres with pgvector

- **Problem:** the index is a pickle file on a volume, loaded fully into
  memory, keyed by URL, rebuilt and shipped separately with its own scripts.
- **Story:** as the maintainer, I want face embeddings stored next to the data
  they describe, so backup, restore and deploy have one less moving part and
  search can scale.
- **Scope:** Postgres image with the `pgvector` extension; table
  `FaceEmbeddings` (`WantedImageId` FK, `Embedding vector(128)`, `Model`);
  python-ai searches with `ORDER BY embedding <=> $1 LIMIT 5`; sync writes rows
  instead of the pickle; remove `push-face-index.sh` and the volume once
  migrated.
- **Acceptance:** same top match as today for a reference photo; backup
  contains the embeddings; no `fbi_vectors.pkl` anywhere.
- **Risks:** biggest change in this roadmap; touches the DB image, backups,
  python-ai and the scripts. Do it after F0.2 so there is at least one
  regression test (a known photo → a known match).
- **Effort:** 4–5 sessions.

#### F3.2 Recognise more people, better

- **Scope (independent steps):**
  1. Several images per person instead of one (raise recall).
  2. Raise `SYNC_MAX_PERSONS` (needs F3.1 for memory, or measure first).
  3. Reject report photos with no detectable face (`enforce_detection=True`)
     and say so in the UI, instead of matching the whole image.
  4. Support several faces in one photo (analyse every detected face).
  5. Try a stronger model (ArcFace) behind a setting; compare on a small
     labelled set before switching; a model change means a full re-index.
- **Effort:** 1–2 sessions per step.

#### F3.3 Better match presentation

- **Scope:** draw the detected face box on the report photo; show confidence
  as bands (strong / possible / weak) rather than raw percentages; link the
  match to the person page.
- **Effort:** 2 sessions.

#### F3.4 Import the full FBI record

- **Problem:** the scraper fills only part of `WantedPerson` and never updates
  images, aliases or descriptions of existing persons.
- **Scope:** full upsert in `FetchAndSaveFbiData`, fill the unused columns
  (`Remarks`, `ScarsAndMarks`, height/weight, `PlaceOfBirth`, ...), show them on
  the person page; filters on the wanted list by classification and subject.
- **Effort:** 2–3 sessions.

### M4: Show it off

#### F4.1 Demo mode

- **Problem:** visitors can't try the app without an account, and real data
  shouldn't be exposed or modified by strangers.
- **Scope:** a read-only `DEMO` role (or a flag) with a "Try the demo" button
  on the login page; seeded sightings and analysed reports; writes rejected or
  reset nightly by a cron job.
- **Acceptance:** a stranger can explore every page, including admin views,
  without changing data.
- **Risks:** security; review the [security checklist](../prod/security-checklist.md)
  first (the upload key and the anonymous hub must be fixed before this).
- **Effort:** 2–3 sessions.

#### F4.2 Landing page and case study

- **Scope:** a public `/about` page with the architecture diagram, the demo
  video and links; a written case study (problem, architecture, trade-offs such
  as Python writing EF tables, what you'd do differently). Reuse
  [architecture.md](../architecture.md) and these guides.
- **Effort:** 1–2 sessions.

#### F4.3 Mobile and PWA

- **Problem:** reporting a sighting is a phone use case.
- **Scope:** PWA manifest and icons; camera capture (`<input capture>`) in the
  report modal; current location as the default pin; responsive pass on maps
  and tables.
- **Effort:** 2 sessions. Offline queueing of reports is a "Later" item.

#### F4.4 Internationalization (EN / RO)

- **Problem:** backend messages are still partly Romanian while the UI is
  English.
- **Scope:** move all user-facing backend messages to English codes the
  frontend translates; optional RO locale.
- **Effort:** 2 sessions.

### Later: ideas pool

Not scheduled. Pick one when you want a change of pace.

| Idea | Value | Notes |
|---|---|---|
| Sightings heatmap and time slider on the person page | High for demos | Leaflet heat layer; data already there |
| Movement path prediction | Medium, fun | Order sightings by time, draw the path, extrapolate; clearly label as speculative |
| Email digest of nearby sightings | Medium | MailKit is already referenced; needs SMTP and unsubscribe |
| Web push notifications | Medium | Service worker + VAPID keys; after F2.1 |
| Audit log of admin actions | Medium | One `AuditLog` table written by the services; useful after F1.3 / F2.3 |
| Statistics v2 | Medium | Status breakdown, match rate, reports per region, CSV export |
| Observability (Prometheus + Grafana, or a hosted uptime monitor) | Low–medium | A hosted monitor first; a metrics stack is a lot to maintain alone |
| Private image registry | Low | Only if `docker save | ssh` becomes slow ([update-and-rollback.md](../prod/update-and-rollback.md)) |
| Staging environment | Low | A second compose project on the same VPS; memory is the limit |
| Slim python-ai image | Medium | Already planned in [TODO.md](../../TODO.md) section 2 |

### Deliberately not doing

- **Kubernetes or multiple backend replicas.** One VPS is enough, and
  `ConnectionMapping` is in memory; scaling out would need a SignalR backplane
  first.
- **Rewriting a service in another language.** The polyglot setup is part of
  the portfolio story.
- **Real-person data beyond the public FBI API.** Keep the simulation framing
  and the disclaimer; no scraping of other sources, no real reports.

## 5. Prioritization

Value and effort on a 1–5 scale; score = value ÷ effort. Ties go to the item
that unblocks others.

| Feature | Value | Effort | Score | Unblocks |
|---|---|---|---|---|
| F0.3 Fix demo-breaking bugs | 5 | 2 | 2.5 | F2.1, F4.1 |
| F0.1 CI | 4 | 1 | 4.0 | F0.2 |
| F1.4 Photo-less reports visible | 3 | 1 | 3.0 | – |
| F1.1 Failed analyses | 4 | 2 | 2.0 | F1.2 |
| F1.2 My reports | 5 | 2 | 2.5 | – |
| F2.2 Alert radius + mute | 3 | 1 | 3.0 | – |
| F0.2 First tests | 4 | 2 | 2.0 | F3.1 |
| F1.3 Match review | 4 | 3 | 1.3 | F4.1 seed data |
| F2.1 Notification center | 4 | 3 | 1.3 | web push |
| F2.4 Refresh tokens | 3 | 2 | 1.5 | – |
| F2.3 User management UI | 3 | 3 | 1.0 | – |
| F4.1 Demo mode | 5 | 3 | 1.7 | – |
| F4.2 Landing + case study | 4 | 2 | 2.0 | – |
| F3.4 Full FBI record | 3 | 2 | 1.5 | – |
| F3.1 pgvector | 3 | 5 | 0.6 | F3.2 |
| F3.2 More people, better | 3 | 3 | 1.0 | – |

The milestone order in section 4 keeps M3 later despite its technical
appeal: it is the most expensive and the least visible to a visitor.

## 6. Suggested first ten sessions

| # | Session | Outcome |
|---|---|---|
| 1 | F0.1 CI workflow | Red/green on every push |
| 2 | F0.3: authenticated hub + `fileUrl` validation | Two security bugs closed |
| 3 | F0.3: error handling (`reportLocation`, `fetchWithGeneric`, `/reports` page bug) | Honest error messages |
| 4 | F0.3: sync pause + sync-log/release-build conflict | Ops bugs closed |
| 5 | F0.2 test project + health/auth tests | `dotnet test` in CI |
| 6 | F1.4 photo-less reports + F2.2 alert radius | Two quick visible wins |
| 7 | F1.1 failed analyses (python-ai + backend) | No more eternal `Pending` |
| 8 | F1.1 frontend badge + retry | Feature complete |
| 9 | F1.2 my-reports endpoint + targeted event | Backend ready |
| 10 | F1.2 my-reports page | Users see their results |

After session 10, record a new demo video: the story "report → analysed →
the reporter sees it" is now complete.

## 7. Risks and open decisions

| Risk / decision | Impact | Mitigation |
|---|---|---|
| Long gaps between sessions | Context lost, half-done branches | Principle 3; small branches; these guides |
| Python ↔ EF schema coupling | Silent breakage on any schema change in M1/M3 | Prefer new tables over new columns on Python-written tables; regression photo test |
| FBI API changes or rate limits | Empty or stale data | Scraper retries (F3.4); keep the last good data |
| VPS memory (python-ai ~850 MiB at peak) | OOM during sync or with more persons | Slim image (TODO §2), measure before raising `SYNC_MAX_PERSONS`, pgvector |
| What reporters may see about matches (F1.2) | Privacy / realism of the simulation | Decide before building; default to "possible match, under review" |
| Public demo abuse (F4.1) | Storage, spam | Fix the upload key first; read-only demo role; nightly reset |

## 8. Keeping this roadmap alive

- Review it at the start of each milestone, not each session.
- When a feature ships, move it to a short "Done" list at the bottom with the
  date and the commit, and remove its bugs from `TODO.md`.
- New ideas go to the "Later" table first; promote them only when a milestone
  has room.
