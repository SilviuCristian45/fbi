#!/usr/bin/env bash
# Administrare utilizatori Keycloak (list, create, delete, set-role, reset-password)
# folosind service account-ul clientului (client_credentials) din .env / .env.prod.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() {
  cat <<'USAGE'
Utilizare: scripts/users.sh [--dev|--prod] <comanda> [argumente]

Administreaza utilizatorii din realm-ul Keycloak al aplicatiei (fara UI).
Implicit tinteste stack-ul de dev (--dev). In --prod foloseste portul local
al tunelului/bind-ului 127.0.0.1:${KC_ADMIN_TUNNEL_PORT}.

Comenzi:
  list                                          Listeaza toti userii si rolurile lor
  create <user> <email> <parola> [USER|ADMIN]   Creeaza user cu parola permanenta si rol (implicit: USER)
  delete <user> [--yes]                         Sterge userul din Keycloak
  set-role <user> <USER|ADMIN>                  Seteaza rolul (inlocuieste USER/ADMIN anterior)
  reset-password <user> <parola-noua>           Reseteaza parola (permanenta, nu temporara)

Optiuni globale:
  --dev       Foloseste .env (implicit)
  --prod      Foloseste .env.prod (127.0.0.1:KC_ADMIN_TUNNEL_PORT)
  -y, --yes   Fara confirmare interactiva (la delete)
  -h, --help  Acest mesaj

Exemple:
  scripts/users.sh list
  scripts/users.sh create ion ion@exemplu.ro Parola123! ADMIN
  scripts/users.sh set-role ion USER
  scripts/users.sh reset-password ion ParolaNoua456!
  scripts/users.sh delete ion --yes
USAGE
}

ENV_MODE="dev"
YES=0
ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dev) ENV_MODE="dev" ;;
    --prod) ENV_MODE="prod" ;;
    -y|--yes) YES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) ARGS+=("$1") ;;
  esac
  shift
done

(( ${#ARGS[@]} >= 1 )) || { usage; exit 1; }
CMD="${ARGS[0]}"

require_cmd curl "Instaleaza curl."
PY=""
for c in python3 python; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import json' >/dev/null 2>&1; then PY="$c"; break; fi
done
[[ -n "$PY" ]] || die "Lipseste Python 3 (folosit pentru parsarea raspunsurilor JSON din Keycloak)."

use_env "$ENV_MODE"
REALM="$(env_get KEYCLOAK_REALM)"
KC_ADMIN="$(env_get KEYCLOAK_ADMIN)"
KC_ADMIN_PASS="$(env_get KEYCLOAK_ADMIN_PASSWORD)"
CLIENT_ID="$(env_get KEYCLOAK_CLIENT_ID)"
CLIENT_SECRET="$(env_get KEYCLOAK_CLIENT_SECRET)"
if [[ "$ENV_MODE" == "dev" ]]; then
  KC_PORT="$(env_get DEV_KEYCLOAK_PORT)"; KC_PORT="${KC_PORT:-18080}"
else
  KC_PORT="$(env_get KC_ADMIN_TUNNEL_PORT)"; KC_PORT="${KC_PORT:-18080}"
fi
KC_BASE="http://127.0.0.1:${KC_PORT}"
ADMIN_BASE="${KC_BASE}/admin/realms/${REALM}"

get_token() {
  local resp code body token
  # 1. Incercam master admin-cli (are mereu permisiuni complete pe toate realm-urile)
  if [[ -n "$KC_ADMIN" && -n "$KC_ADMIN_PASS" ]]; then
    resp="$(curl -sS -w '\n%{http_code}' -X POST \
      "${KC_BASE}/realms/master/protocol/openid-connect/token" \
      -H 'Content-Type: application/x-www-form-urlencoded' \
      --data-urlencode "grant_type=password" \
      --data-urlencode "client_id=admin-cli" \
      --data-urlencode "username=${KC_ADMIN}" \
      --data-urlencode "password=${KC_ADMIN_PASS}" 2>/dev/null || true)"
    code="${resp##*$'\n'}"; body="${resp%$'\n'*}"
    if [[ "$code" == "200" ]]; then
      token="$(printf '%s' "$body" | "$PY" -c 'import json,sys; print(json.load(sys.stdin).get("access_token",""))')"
      [[ -n "$token" ]] && { printf '%s' "$token"; return 0; }
    fi
  fi

  # 2. Fallback: client_credentials pe realm-ul aplicatiei
  resp="$(curl -sS -w '\n%{http_code}' -X POST \
    "${KC_BASE}/realms/${REALM}/protocol/openid-connect/token" \
    -H 'Content-Type: application/x-www-form-urlencoded' \
    --data-urlencode "grant_type=client_credentials" \
    --data-urlencode "client_id=${CLIENT_ID}" \
    --data-urlencode "client_secret=${CLIENT_SECRET}")" \
    || die "Nu pot contacta Keycloak la ${KC_BASE}. Este pornit stack-ul?"
  code="${resp##*$'\n'}"; body="${resp%$'\n'*}"
  [[ "$code" == "200" ]] || die "Autentificare Keycloak esuata (HTTP $code): $body"
  token="$(printf '%s' "$body" | "$PY" -c 'import json,sys; print(json.load(sys.stdin).get("access_token",""))')"
  [[ -n "$token" ]] || die "Keycloak nu a returnat access_token."
  printf '%s' "$token"
}

find_user_id() {
  local token="$1" username="$2"
  local resp
  resp="$(curl -fsS -G "${ADMIN_BASE}/users" \
    -H "Authorization: Bearer ${token}" \
    --data-urlencode "username=${username}" \
    --data-urlencode "exact=true")"
  printf '%s' "$resp" | "$PY" -c '
import json, sys
users = json.load(sys.stdin)
print(users[0]["id"] if users else "")
'
}

get_role_json() {
  local token="$1" role_name="$2"
  local resp
  resp="$(curl -fsS "${ADMIN_BASE}/roles" -H "Authorization: Bearer ${token}")"
  printf '%s' "$resp" | "$PY" -c '
import json, sys
target = sys.argv[1]
roles = json.load(sys.stdin)
match = next((r for r in roles if r.get("name") == target), None)
if not match:
    sys.exit(1)
print(json.dumps([{"id": match["id"], "name": match["name"]}]))
' "$role_name"
}

TOKEN="$(get_token)"

case "$CMD" in
  list)
    info "Utilizatori in realm '${REALM}' (${ENV_MODE}, ${KC_BASE}):"
    users_json="$(curl -fsS "${ADMIN_BASE}/users?max=500" -H "Authorization: Bearer ${TOKEN}")"
    printf '%s' "$users_json" | "$PY" -c '
import json, sys, urllib.request

users = json.load(sys.stdin)
admin_base, token = sys.argv[1], sys.argv[2]
if not users:
    print("  (niciun utilizator)")
    sys.exit(0)

print(f"  {\"USERNAME\":<20} {\"EMAIL\":<28} {\"ENABLED\":<8} {\"ROLES\":<18} ID")
print("  " + "-" * 105)
for u in users:
    uid = u["id"]
    req = urllib.request.Request(
        f"{admin_base}/users/{uid}/role-mappings/realm",
        headers={"Authorization": f"Bearer {token}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            roles = [x["name"] for x in json.loads(r.read().decode()) if x["name"] in ("USER", "ADMIN")]
    except Exception:
        roles = ["?"]
    print(f"  {u.get(\"username\",\"\"):<20} {u.get(\"email\",\"\"):<28} {str(u.get(\"enabled\",False)):<8} {\",\".join(roles) or \"-\":<18} {uid}")
' "$ADMIN_BASE" "$TOKEN"
    ;;

  create)
    (( ${#ARGS[@]} >= 4 )) || die "Utilizare: scripts/users.sh create <username> <email> <parola> [USER|ADMIN]"
    USERNAME="${ARGS[1]}"
    EMAIL="${ARGS[2]}"
    PASSWORD="${ARGS[3]}"
    ROLE="${ARGS[4]:-USER}"
    ROLE="$(printf '%s' "$ROLE" | tr '[:lower:]' '[:upper:]')"
    [[ "$ROLE" == "USER" || "$ROLE" == "ADMIN" ]] || die "Rol invalid: '$ROLE'. Foloseste USER sau ADMIN."

    role_payload="$(get_role_json "$TOKEN" "$ROLE")" || die "Rolul '$ROLE' nu exista in realm-ul '${REALM}'."

    payload="$("$PY" -c '
import json, sys
print(json.dumps({
    "username": sys.argv[1],
    "email": sys.argv[2],
    "firstName": sys.argv[1],
    "lastName": "Martor",
    "enabled": True,
    "emailVerified": True,
    "credentials": [{"type": "password", "value": sys.argv[3], "temporary": False}],
}))
' "$USERNAME" "$EMAIL" "$PASSWORD")"

    resp="$(curl -sS -w '\n%{http_code}' -X POST "${ADMIN_BASE}/users" \
      -H "Authorization: Bearer ${TOKEN}" \
      -H 'Content-Type: application/json' \
      -d "$payload")"
    code="${resp##*$'\n'}"; body="${resp%$'\n'*}"
    [[ "$code" == "201" ]] || die "Crearea userului '${USERNAME}' a esuat (HTTP $code): $body"

    uid="$(find_user_id "$TOKEN" "$USERNAME")"
    [[ -n "$uid" ]] || die "Userul a fost creat dar nu i-am putut citi ID-ul."

    curl -fsS -X POST "${ADMIN_BASE}/users/${uid}/role-mappings/realm" \
      -H "Authorization: Bearer ${TOKEN}" \
      -H 'Content-Type: application/json' \
      -d "$role_payload" >/dev/null

    ok "Utilizator creat: ${USERNAME} (${EMAIL}), rol=${ROLE}, id=${uid}"
    ;;

  delete)
    (( ${#ARGS[@]} >= 2 )) || die "Utilizare: scripts/users.sh delete <username> [--yes]"
    USERNAME="${ARGS[1]}"
    uid="$(find_user_id "$TOKEN" "$USERNAME")"
    [[ -n "$uid" ]] || die "Utilizatorul '${USERNAME}' nu exista in realm '${REALM}'."

    if (( ! YES )); then
      printf "Sigur stergi utilizatorul '%s' (id=%s) din realm '%s' (%s)? [y/N]: " "$USERNAME" "$uid" "$REALM" "$ENV_MODE"
      read -r ans
      [[ "$ans" == "y" || "$ans" == "Y" || "$ans" == "yes" ]] || { info "Anulat."; exit 0; }
    fi

    curl -fsS -X DELETE "${ADMIN_BASE}/users/${uid}" \
      -H "Authorization: Bearer ${TOKEN}" >/dev/null
    ok "Utilizator sters: ${USERNAME} (id=${uid})"
    ;;

  set-role)
    (( ${#ARGS[@]} >= 3 )) || die "Utilizare: scripts/users.sh set-role <username> <USER|ADMIN>"
    USERNAME="${ARGS[1]}"
    ROLE="$(printf '%s' "${ARGS[2]}" | tr '[:lower:]' '[:upper:]')"
    [[ "$ROLE" == "USER" || "$ROLE" == "ADMIN" ]] || die "Rol invalid: '$ROLE'. Foloseste USER sau ADMIN."

    uid="$(find_user_id "$TOKEN" "$USERNAME")"
    [[ -n "$uid" ]] || die "Utilizatorul '${USERNAME}' nu exista."

    # Scoatem rolurile USER/ADMIN existente si asignam noul rol
    for old_role in USER ADMIN; do
      if old_payload="$(get_role_json "$TOKEN" "$old_role" 2>/dev/null)"; then
        curl -sS -X DELETE "${ADMIN_BASE}/users/${uid}/role-mappings/realm" \
          -H "Authorization: Bearer ${TOKEN}" \
          -H 'Content-Type: application/json' \
          -d "$old_payload" >/dev/null || true
      fi
    done

    role_payload="$(get_role_json "$TOKEN" "$ROLE")" || die "Rolul '$ROLE' nu exista in realm '${REALM}'."
    curl -fsS -X POST "${ADMIN_BASE}/users/${uid}/role-mappings/realm" \
      -H "Authorization: Bearer ${TOKEN}" \
      -H 'Content-Type: application/json' \
      -d "$role_payload" >/dev/null
    ok "Rol actualizat pentru ${USERNAME}: ${ROLE}"
    ;;

  reset-password)
    (( ${#ARGS[@]} >= 3 )) || die "Utilizare: scripts/users.sh reset-password <username> <parola-noua>"
    USERNAME="${ARGS[1]}"
    NEW_PASS="${ARGS[2]}"
    uid="$(find_user_id "$TOKEN" "$USERNAME")"
    [[ -n "$uid" ]] || die "Utilizatorul '${USERNAME}' nu exista."

    payload="$("$PY" -c 'import json, sys; print(json.dumps({"type":"password","value":sys.argv[1],"temporary":False}))' "$NEW_PASS")"
    curl -fsS -X PUT "${ADMIN_BASE}/users/${uid}/reset-password" \
      -H "Authorization: Bearer ${TOKEN}" \
      -H 'Content-Type: application/json' \
      -d "$payload" >/dev/null
    ok "Parola resetata pentru ${USERNAME}."
    ;;

  *)
    die "Comanda necunoscuta: '$CMD'. Vezi: scripts/users.sh --help"
    ;;
esac
