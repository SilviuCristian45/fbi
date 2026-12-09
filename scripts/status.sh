#!/usr/bin/env bash
# Vizualizare configurare si stare curenta a sistemului care ruleaza:
# mediu, git, containere, resurse CPU/RAM, porturi/URL-uri, tabele DB, cozi RabbitMQ, index facial.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() {
  cat <<'USAGE'
Utilizare: scripts/status.sh [--dev|--prod] [--no-stats]

Afiseaza un snapshot complet al sistemului care ruleaza:
  - Mediu activ, proiect Compose, branch/commit Git, imagini proprii
  - Stare containere (status, health, porturi)
  - Consum resurse (CPU / RAM) via docker stats --no-stream
  - Statistici PostgreSQL (numar randuri in tabelele principale)
  - Cozi si consumatori RabbitMQ
  - Stare index facial (python-ai /index-status)

Optiuni:
  --dev       Stack-ul de dev (implicit)
  --prod      Stack-ul de prod (.env.prod)
  --no-stats  Sari peste docker stats (mai rapid)
  -h, --help  Acest mesaj
USAGE
}

ENV_MODE="dev"
SHOW_STATS=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dev) ENV_MODE="dev" ;;
    --prod) ENV_MODE="prod" ;;
    --no-stats) SHOW_STATS=0 ;;
    -h|--help) usage; exit 0 ;;
    *) die "Optiune necunoscuta: $1 (vezi --help)" ;;
  esac
  shift
done

require_docker
use_env "$ENV_MODE"

PROJ="$(env_get COMPOSE_PROJECT_NAME)"
GIT_BRANCH="$(cd "$ROOT_DIR" && git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')"
GIT_SHA="$(cd "$ROOT_DIR" && git rev-parse --short HEAD 2>/dev/null || echo '?')"

printf '\n%s=== CONFIGURARE SISTEM (%s) ===%s\n' "$C_BOLD" "$ENV_MODE" "$C_RESET"
echo "  Proiect Compose : ${PROJ}"
echo "  Fisier env      : $(basename "$ENV_FILE")"
echo "  Git             : ${GIT_BRANCH} @ ${GIT_SHA}"
if [[ "$ENV_MODE" == "dev" ]]; then
  echo "  Aplicatia       : $(env_get PUBLIC_URL)"
  echo "  Swagger backend : http://localhost:$(env_get DEV_BACKEND_PORT)/swagger"
  echo "  Keycloak admin  : http://localhost:$(env_get DEV_KEYCLOAK_PORT)/admin/"
  echo "  RabbitMQ UI     : http://localhost:$(env_get DEV_RABBITMQ_MGMT_PORT)"
  echo "  MinIO/Silo UI   : http://localhost:$(env_get DEV_MINIO_CONSOLE_PORT)"
  echo "  Postgres        : localhost:$(env_get DEV_DB_PORT) (db=$(env_get DB_NAME))"
else
  echo "  Domeniu         : https://$(env_get DOMAIN)"
  echo "  IMAGE_TAG       : $(release_tag)"
  echo "  IMAGE_TAG_PREV  : $(release_previous_tag)"
fi

printf '\n%s=== CONTAINERE ===%s\n' "$C_BOLD" "$C_RESET"
compose ps --format "table {{.Name}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"

if (( SHOW_STATS )); then
  cids="$(compose ps -q 2>/dev/null || true)"
  if [[ -n "$cids" ]]; then
    printf '\n%s=== RESURSE (CPU / RAM) ===%s\n' "$C_BOLD" "$C_RESET"
    # shellcheck disable=SC2086
    docker stats --no-stream --format "table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}" $cids
  fi
fi

printf '\n%s=== BAZA DE DATE (PostgreSQL) ===%s\n' "$C_BOLD" "$C_RESET"
DB_USER="$(env_get DB_USER)"
DB_NAME="$(env_get DB_NAME)"
if compose exec -T db psql -U "$DB_USER" -d "$DB_NAME" -c '
SELECT
  (SELECT count(*) FROM "WantedPersons") AS wanted_persons,
  (SELECT count(*) FROM "WantedImages") AS wanted_images,
  (SELECT count(*) FROM "LocationWantedPersons") AS sightings,
  (SELECT count(*) FROM "PersonMatchResults") AS ai_matches,
  (SELECT count(*) FROM "Users") AS local_users;
' 2>/dev/null; then
  :
else
  warn "Nu pot interoga baza de date (containerul db nu ruleaza sau schema nu e initializata)."
fi

printf '\n%s=== COZI RABBITMQ ===%s\n' "$C_BOLD" "$C_RESET"
if compose exec -T rabbitmq rabbitmqctl list_queues name messages consumers 2>/dev/null; then
  :
else
  warn "Nu pot interoga RabbitMQ."
fi

printf '\n%s=== INDEX FACIAL ===%s\n' "$C_BOLD" "$C_RESET"
check_face_index "--${ENV_MODE}" || true
