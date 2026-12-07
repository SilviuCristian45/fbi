# fbi-backend-nestjs

**Backend-ul activ / principal** al proiectului, construit în **NestJS 11 + TypeScript** (înlocuiește backend-ul legacy `.NET 9` din `fbi-backend/`), păstrând compatibilitate drop-in cu tot restul stack-ului.

> **Notă:** De acum înainte toată dezvoltarea nouă de backend se face în `fbi-backend-nestjs/`. Folderul `fbi-backend/` (.NET 9) este păstrat temporar înghețat ca fallback (și rămâne contextul implicit în `docker-compose.build.yml` până la trecerea completă a scripturilor de build/release).

## De ce folosim NestJS de acum înainte

- **Un singur limbaj (TypeScript) pe frontend și backend** — `fbi-frontend` (Next.js / React) și API-ul împart același limbaj, același toolchain (`npm`, TypeScript, ESLint/Prettier) și aceleași modele mentale, fără context-switching constant între C# și TS și cu posibilitatea de a partaja DTO-uri/tipuri între servicii.
- **Bază curată, fără dependențe nefolosite** — în `fbi-backend/` rămăseseră cablate la startup dependențe nefolosite (Stripe, Supabase, MailKit, AutoMapper fără profiluri). Versiunea NestJS păstrează strict ce folosește efectiv aplicația.
- **Arhitectură modulară + teste unitare din prima zi** — backend-ul `.NET` nu avea teste automate; `fbi-backend-nestjs` este structurat pe module izolate pe domenii (`auth`, `wanted-persons`, `surveillance`, `messaging`, `scraper`, `users`) cu teste unitare Jest (`*.spec.ts`) incluse.
- **Integrări directe, mai ușor de depanat** — comunicare directă pe RabbitMQ cu `amqplib` (fără gotcha-urile de configurare/serializare ale MassTransit față de worker-ul Python) și gateway WebSocket compatibil SignalR JSON v1 fără surprize ascunse.
- **Tranziție fără risc** — fiind 100% drop-in compatible (aceeași schemă Postgres, același format `ApiResponse<T>`, același protocol SignalR și aceleași cozi RabbitMQ), funcționează direct peste baza de date existentă fără modificări în frontend sau în serviciul Python AI.

## Compatibilitate drop-in cu:

- **PostgreSQL**: aceleași tabele și coloane PascalCase ca EF Core (`"WantedPersons"`, `"WantedImages"`, `"LocationWantedPersons"`, `"PersonMatchResults"`, `"Users"`, etc.), astfel încât `face-recog-microservice` (`python-ai`) și o bază existentă funcționează fără modificări. Migrația inițială rulează automat la pornire (`CREATE TABLE IF NOT EXISTS`).
- **Keycloak**: validare JWT prin JWKS (`realm_access.roles`), login (`password` grant), înregistrare și listare utilizatori prin Keycloak Admin REST API (`client_credentials`).
- **RabbitMQ**: publică `AnalyzeFaceCommand` în formatul envelope `{ message: { reportId, imageUrl } }` așteptat de `face-recog-microservice`, și consumă `{ reportId, success }` de pe `analysis-finished-queue`.
- **SignalR WebSockets (`/hubs/surveillance`)**: gateway WebSocket nativ compatibil cu SignalR JSON Hub Protocol v1 (`\x1e`, handshake, keep-alive ping la 15s, `ReceiveLocation`, `ReceiveActivity`, `ReportProcessed`), compatibil direct cu `@microsoft/signalr` din `fbi-frontend` fără modificări în frontend.
- **FBI Scraper**: sincronizare la 24h cu `https://api.fbi.gov/wanted/v1/list` (respectând `SCRAPER_RUN_AT_STARTUP` / `Scraper__RunAtStartup`: `auto` | `always` | `never`).
- **PDF Dossier (`GET /api/FbiWanted/:id/dossier`)**: generare PDF cu `pdfkit`.
- **Variabile de mediu**: acceptă atât variabile NestJS standard (vezi `.env.example`), cât și variabilele `.NET` din `docker-compose.yaml` (`ConnectionStrings__DefaultConnection`, `Keycloak__*`, `RabbitMq__*`, `FaceRecognition__*`, `Scraper__RunAtStartup`).

## Rulare locală

```bash
cp .env.example .env
npm install
npm run start:dev
```

Swagger este disponibil în development la `http://localhost:7002/swagger`.

## Comenzi

```bash
npm run build      # Compilare TypeScript -> dist/
npm test           # Teste unitare Jest
npm run start:prod # Rulare build de producție
```

## Utilizare cu Docker Compose

Stack-ul include overlay-ul `docker-compose.nestjs.yml` și suport direct în scripturile `dev-up`:

```powershell
# PowerShell — tot stack-ul cu backend-ul NestJS
scripts\dev-up.ps1 -NestJS

# PowerShell — doar rebuild + restart pentru backend NestJS
scripts\dev-up.ps1 -NestJS backend
```

```bash
# Git Bash / Linux — tot stack-ul cu backend-ul NestJS
scripts/dev-up.sh --nestjs

# Git Bash / Linux — doar rebuild + restart pentru backend NestJS
scripts/dev-up.sh --nestjs backend

# Raw docker compose
docker compose -f docker-compose.yaml -f docker-compose.build.yml -f docker-compose.dev.yml -f docker-compose.nestjs.yml --env-file .env up -d --build
```

Pentru a reveni la backend-ul `.NET`, rulează din nou `scripts\dev-up.ps1 backend` (sau `scripts/dev-up.sh backend`) fără flag-ul `-NestJS` / `--nestjs`. Folderul original `fbi-backend/` rămâne neatins.
