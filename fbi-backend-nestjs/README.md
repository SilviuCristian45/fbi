# fbi-backend-nestjs

**Backend-ul activ / principal** al proiectului, construit în **NestJS 11 + TypeScript** (înlocuiește backend-ul legacy `.NET 9` din `fbi-backend/`), păstrând compatibilitate drop-in cu tot restul stack-ului.

> **Notă:** De acum înainte `fbi-backend-nestjs/` este backend-ul **activ și implicit** (inclusiv în `docker-compose.build.yml` și `scripts/release-build.sh`). Folderul `fbi-backend/` (.NET 9) este păstrat temporar înghețat ca fallback (`--dotnet` / `-DotNet`).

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

`fbi-backend-nestjs/` este construit și rulat **implicit** de `docker-compose.build.yml` (atât în dev, cât și la `scripts/release-build.sh`):

```powershell
# PowerShell — tot stack-ul cu backend-ul NestJS (implicit)
scripts\dev-up.ps1

# PowerShell — doar rebuild + restart pentru backend NestJS
scripts\dev-up.ps1 backend
```

```bash
# Git Bash / Linux — tot stack-ul cu backend-ul NestJS (implicit)
scripts/dev-up.sh

# Git Bash / Linux — doar rebuild + restart pentru backend NestJS
scripts/dev-up.sh backend

# Raw docker compose
docker compose -f docker-compose.yaml -f docker-compose.build.yml -f docker-compose.dev.yml --env-file .env up -d --build
```

Dacă ai nevoie vreodată de fallback la backend-ul legacy `.NET`, rulează `scripts\dev-up.ps1 -DotNet backend` (sau `scripts/dev-up.sh --dotnet backend`, care încarcă `docker-compose.dotnet.yml`).
