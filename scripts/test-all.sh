#!/usr/bin/env bash
# Verificare completa inainte de commit/push:
#   1. Backend NestJS: Jest unit tests + TypeScript build
#   2. Frontend Next.js: ESLint
#   3. Docker Compose: validare configuratie (dev + fallback .NET)
#   4. Documentatie: build HTML (docs/tools/build-docs.mjs)
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() {
  cat <<'USAGE'
Utilizare: scripts/test-all.sh [optiuni]

Ruleaza suita de verificari locale inainte de commit/push.

Optiuni:
  --skip-backend    Sari peste testele/build-ul fbi-backend-nestjs
  --skip-frontend   Sari peste lint-ul fbi-frontend
  --skip-compose    Sari peste validarea docker compose config
  --skip-docs       Sari peste build-ul documentatiei HTML
  -h, --help        Acest mesaj
USAGE
}

SKIP_BACKEND=0; SKIP_FRONTEND=0; SKIP_COMPOSE=0; SKIP_DOCS=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-backend) SKIP_BACKEND=1 ;;
    --skip-frontend) SKIP_FRONTEND=1 ;;
    --skip-compose) SKIP_COMPOSE=1 ;;
    --skip-docs) SKIP_DOCS=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "Optiune necunoscuta: $1 (vezi --help)" ;;
  esac
  shift
done

if (( ! SKIP_BACKEND )); then
  info "[1/4] Backend NestJS: npm test & npm run build"
  (cd "$ROOT_DIR/fbi-backend-nestjs" && npm test && npm run build)
  ok "Backend NestJS OK"
fi

if (( ! SKIP_FRONTEND )); then
  info "[2/4] Frontend Next.js: npm run lint"
  (cd "$ROOT_DIR/fbi-frontend" && npm run lint)
  ok "Frontend lint OK"
fi

if (( ! SKIP_COMPOSE )); then
  info "[3/4] Docker Compose: validare configuratii"
  require_docker
  env_src="$ROOT_DIR/.env.example"
  [[ -f "$ROOT_DIR/.env" ]] && env_src="$ROOT_DIR/.env"
  docker compose --project-directory "$ROOT_DIR_HOST" \
    -f "$ROOT_DIR_HOST/docker-compose.yaml" \
    -f "$ROOT_DIR_HOST/docker-compose.build.yml" \
    -f "$ROOT_DIR_HOST/docker-compose.dev.yml" \
    --env-file "$(host_path "$env_src")" config --quiet
  docker compose --project-directory "$ROOT_DIR_HOST" \
    -f "$ROOT_DIR_HOST/docker-compose.yaml" \
    -f "$ROOT_DIR_HOST/docker-compose.build.yml" \
    -f "$ROOT_DIR_HOST/docker-compose.dev.yml" \
    -f "$ROOT_DIR_HOST/docker-compose.dotnet.yml" \
    --env-file "$(host_path "$env_src")" config --quiet
  ok "Docker Compose OK"
fi

if (( ! SKIP_DOCS )); then
  info "[4/4] Documentatie: build HTML"
  node "$ROOT_DIR/docs/tools/build-docs.mjs" >/dev/null
  ok "Documentatie HTML OK"
fi

ok "Toate verificarile au trecut!"
