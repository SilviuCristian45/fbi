#!/usr/bin/env bash
# Deschide un shell interactiv (sau ruleaza o comanda) intr-un container din stack.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() {
  cat <<'USAGE'
Utilizare: scripts/service-shell.sh [--dev|--prod] <serviciu> [comanda...]

Deschide un shell (bash sau sh) in containerul serviciului specificat, sau
ruleaza comanda data.

Servicii disponibile:
  backend, frontend, python-ai, file-api, nginx, db, keycloak, rabbitmq, minio

Exemple:
  scripts/service-shell.sh backend
  scripts/service-shell.sh python-ai ls -la /data/face-index
  scripts/service-shell.sh nginx nginx -t
  scripts/service-shell.sh --prod backend
USAGE
}

ENV_MODE="dev"
ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dev) ENV_MODE="dev" ;;
    --prod) ENV_MODE="prod" ;;
    -h|--help) usage; exit 0 ;;
    *) ARGS+=("$1") ;;
  esac
  shift
done

(( ${#ARGS[@]} >= 1 )) || { usage; exit 1; }
SERVICE="${ARGS[0]}"
CMD=("${ARGS[@]:1}")

require_docker
use_env "$ENV_MODE"

cid="$(compose ps -q "$SERVICE" | head -n1)"
[[ -n "$cid" ]] || die "Serviciul '${SERVICE}' nu ruleaza in mediul ${ENV_MODE}."

if (( ${#CMD[@]} > 0 )); then
  compose exec "$SERVICE" "${CMD[@]}"
else
  info "Conectare la '${SERVICE}' (${ENV_MODE})..."
  if compose exec -T "$SERVICE" sh -c 'command -v bash >/dev/null 2>&1'; then
    compose exec "$SERVICE" bash
  else
    compose exec "$SERVICE" sh
  fi
fi
