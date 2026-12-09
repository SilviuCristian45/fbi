#!/usr/bin/env bash
# Utilitar PostgreSQL: shell interactiv psql, interogare rapida, dimensiuni tabele si migratii.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() {
  cat <<'USAGE'
Utilizare: scripts/db-shell.sh [optiuni]

Deschide psql in containerul Postgres sau ruleaza inspectii rapide.

Optiuni:
  --dev            Stack-ul de dev (implicit)
  --prod           Stack-ul de prod
  --keycloak       Conecteaza-te la baza Keycloak (implicit: baza aplicatiei DB_NAME)
  --tables         Afiseaza tabelele, numarul estimat de randuri si dimensiunea pe disc
  --migrations     Afiseaza migratiile aplicate (TypeORM + EF Core)
  -q, --query SQL  Ruleaza un query SQL si iese
  -h, --help       Acest mesaj

Exemple:
  scripts/db-shell.sh
  scripts/db-shell.sh --tables
  scripts/db-shell.sh --migrations
  scripts/db-shell.sh -q 'SELECT count(*) FROM "WantedPersons";'
USAGE
}

ENV_MODE="dev"
USE_KC=0
SHOW_TABLES=0
SHOW_MIGRATIONS=0
QUERY=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dev) ENV_MODE="dev" ;;
    --prod) ENV_MODE="prod" ;;
    --keycloak) USE_KC=1 ;;
    --tables) SHOW_TABLES=1 ;;
    --migrations) SHOW_MIGRATIONS=1 ;;
    -q|--query) QUERY="${2:?--query cere o instructiune SQL}"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "Optiune necunoscuta: $1 (vezi --help)" ;;
  esac
  shift
done

require_docker
use_env "$ENV_MODE"

DB_USER="$(env_get DB_USER)"
if (( USE_KC )); then
  TARGET_DB="$(env_get KEYCLOAK_DB_NAME)"
else
  TARGET_DB="$(env_get DB_NAME)"
fi

if (( SHOW_TABLES )); then
  info "Tabele si dimensiuni in '${TARGET_DB}' (${ENV_MODE}):"
  compose exec -T db psql -U "$DB_USER" -d "$TARGET_DB" -c "
SELECT
  relname AS table_name,
  n_live_tup AS est_rows,
  pg_size_pretty(pg_total_relation_size(relid)) AS total_size
FROM pg_stat_user_tables
ORDER BY pg_total_relation_size(relid) DESC;
"
  exit 0
fi

if (( SHOW_MIGRATIONS )); then
  info "Migratii TypeORM (tabelul migrations):"
  compose exec -T db psql -U "$DB_USER" -d "$TARGET_DB" -c 'SELECT id, timestamp, name FROM migrations ORDER BY id;' 2>/dev/null \
    || warn "Tabelul TypeORM 'migrations' nu exista inca."
  info "Migratii EF Core legacy (tabelul __EFMigrationsHistory):"
  compose exec -T db psql -U "$DB_USER" -d "$TARGET_DB" -c 'SELECT "MigrationId", "ProductVersion" FROM "__EFMigrationsHistory" ORDER BY "MigrationId";' 2>/dev/null \
    || warn "Tabelul EF Core '__EFMigrationsHistory' nu exista."
  exit 0
fi

if [[ -n "$QUERY" ]]; then
  compose exec -T db psql -U "$DB_USER" -d "$TARGET_DB" -c "$QUERY"
  exit 0
fi

info "Deschid psql pe '${TARGET_DB}' (user=${DB_USER}, mediu=${ENV_MODE}). Tasteaza \\q pentru iesire."
compose exec db psql -U "$DB_USER" -d "$TARGET_DB"
