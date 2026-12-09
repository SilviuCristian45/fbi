#!/usr/bin/env bash
# Vizualizare si validare variabile de mediu (.env / .env.prod sau env-ul live
# al unui container), cu mascarea automata a secretelor, diff fata de .env.example
# si verificare conflicte de porturi.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() {
  cat <<'USAGE'
Utilizare: scripts/env-inspect.sh [optiuni]

Inspecteaza configuratia de mediu fara sa expuna accidental parole/secrete.

Optiuni:
  --dev               Inspecteaza .env (implicit)
  --prod              Inspecteaza .env.prod
  --show-secrets      Afiseaza valorile complete (implicit PASSWORD/SECRET/KEY/TOKEN sunt mascate)
  --service <nume>    Afiseaza variabilele injectate efectiv in containerul <nume> (ex. backend, python-ai)
  --diff              Compara cheile din .env / .env.prod cu fisierul .example (chei lipsa / in plus)
  --ports             Verifica daca vreun port DEV_*_PORT are conflict (doar --dev)
  -h, --help          Acest mesaj

Exemple:
  scripts/env-inspect.sh
  scripts/env-inspect.sh --show-secrets
  scripts/env-inspect.sh --service backend
  scripts/env-inspect.sh --diff
  scripts/env-inspect.sh --ports
USAGE
}

ENV_MODE="dev"
SHOW_SECRETS=0
SERVICE=""
DO_DIFF=0
DO_PORTS=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dev) ENV_MODE="dev" ;;
    --prod) ENV_MODE="prod" ;;
    --show-secrets) SHOW_SECRETS=1 ;;
    --service) SERVICE="${2:?--service cere numele serviciului}"; shift ;;
    --diff) DO_DIFF=1 ;;
    --ports) DO_PORTS=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "Optiune necunoscuta: $1 (vezi --help)" ;;
  esac
  shift
done

use_env "$ENV_MODE"

mask_value() {
  local key="$1" val="$2"
  if (( SHOW_SECRETS )); then
    printf '%s' "$val"
    return
  fi
  local upper
  upper="$(printf '%s' "$key" | tr '[:lower:]' '[:upper:]')"
  if [[ "$upper" == *PASSWORD* || "$upper" == *PASS* || "$upper" == *SECRET* || "$upper" == *KEY* || "$upper" == *TOKEN* || "$upper" == *CONNECTION* ]]; then
    if [[ -z "$val" ]]; then
      printf '(gol)'
    elif (( ${#val} <= 4 )); then
      printf '****'
    else
      printf '****%s' "${val: -4}"
    fi
  else
    printf '%s' "$val"
  fi
}

if [[ -n "$SERVICE" ]]; then
  require_docker
  info "Variabile runtime in containerul '${SERVICE}' (${ENV_MODE}):"
  cid="$(compose ps -q "$SERVICE" | head -n1)"
  [[ -n "$cid" ]] || die "Containerul '${SERVICE}' nu ruleaza."
  while IFS= read -r line; do
    [[ "$line" == *=* ]] || continue
    k="${line%%=*}"
    v="${line#*=}"
    printf '  %-38s = %s\n' "$k" "$(mask_value "$k" "$v")"
  done < <(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$cid" | sort)
  exit 0
fi

if (( DO_DIFF )); then
  EXAMPLE_FILE="$ROOT_DIR/$ENV_EXAMPLE"
  [[ -f "$EXAMPLE_FILE" ]] || die "Nu gasesc ${ENV_EXAMPLE}."
  info "Compar $(basename "$ENV_FILE") cu ${ENV_EXAMPLE}:"
  env_keys="$(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$ENV_FILE" | cut -d= -f1 | sort -u)"
  ex_keys="$(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$EXAMPLE_FILE" | cut -d= -f1 | sort -u)"

  missing="$(comm -23 <(printf '%s\n' "$ex_keys") <(printf '%s\n' "$env_keys"))"
  extra="$(comm -13 <(printf '%s\n' "$ex_keys") <(printf '%s\n' "$env_keys"))"

  if [[ -z "$missing" ]]; then
    ok "Nicio cheie lipsa fata de ${ENV_EXAMPLE}."
  else
    warn "Chei prezente in ${ENV_EXAMPLE} dar lipsa din $(basename "$ENV_FILE"):"
    printf '%s\n' "$missing" | sed 's/^/    - /'
  fi

  if [[ -z "$extra" ]]; then
    ok "Nicio cheie suplimentara necunoscuta."
  else
    info "Chei suplimentare in $(basename "$ENV_FILE") (nu sunt in ${ENV_EXAMPLE}):"
    printf '%s\n' "$extra" | sed 's/^/    + /'
  fi
  exit 0
fi

if (( DO_PORTS )); then
  [[ "$ENV_MODE" == "dev" ]] || die "--ports se aplica doar pentru --dev."
  info "Verific porturile DEV_*_PORT din $(basename "$ENV_FILE"):"
  while IFS= read -r line; do
    line="${line%$'\r'}"
    [[ "$line" =~ ^DEV_[A-Z0-9_]+_PORT= ]] || continue
    k="${line%%=*}"
    p="$(env_get "$k")"
    [[ -n "$p" ]] || continue
    in_use=0
    if command -v ss >/dev/null 2>&1; then
      ss -tln 2>/dev/null | grep -qE ":${p}[[:space:]]" && in_use=1
    elif command -v netstat >/dev/null 2>&1; then
      netstat -an 2>/dev/null | grep -E "[:.]${p}[[:space:]]" | grep -qi "LISTEN" && in_use=1
    fi
    if (( in_use )); then
      printf '  %-28s : %-6s [IN UZ]\n' "$k" "$p"
    else
      printf '  %-28s : %-6s [LIBER]\n' "$k" "$p"
    fi
  done < "$ENV_FILE"
  exit 0
fi

info "Variabile din $(basename "$ENV_FILE") (secrete $( (( SHOW_SECRETS )) && echo 'VIZIBILE' || echo 'mascate; foloseste --show-secrets' )):"
while IFS= read -r line; do
  line="${line%$'\r'}"
  [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
  [[ "$line" == *=* ]] || continue
  k="${line%%=*}"
  v="$(env_get "$k")"
  printf '  %-32s = %s\n' "$k" "$(mask_value "$k" "$v")"
done < "$ENV_FILE"
