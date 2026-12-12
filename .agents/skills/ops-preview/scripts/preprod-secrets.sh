#!/usr/bin/env bash
# Fetch places preprod secrets from OpenBao (KV v2) and assemble .env.preprod.
#
# Replaces the former `PREPROD_ENV` GitHub repo secret: the runner proves its
# identity with a GitHub Actions OIDC JWT (requires job-level `id-token: write`
# and the `preprod` GitHub environment), exchanges it at
# `POST $BAO_ADDR/v1/auth/github/login` (role `places-preprod`, audience `openbao`),
# and reads only `secret/places/preprod/*` (policy `places-preprod-policy`).
#
# Secret-bearing values come from OpenBao; the structural (non-secret) block
# below is versioned here on purpose — compose files and this script are the
# authoritative env contract.
#
# Local testing (no OIDC): export BAO_TOKEN=<token with places-preprod-policy>
# and run this script; it skips the OIDC exchange entirely.
#
# Usage: .agents/skills/ops-preview/scripts/preprod-secrets.sh [.env.preprod]
set -euo pipefail

OUT="${1:-.env.preprod}"
# Preprod runs on the self-hosted runner, which shares the `openbao_default`
# docker network with the OpenBao container: reach it by container name.
# Explicit $BAO_ADDR always wins (e.g. host-local testing needs
# BAO_ADDR=http://127.0.0.1:8200 since `openbao` only resolves inside docker).
BAO_ADDR="${BAO_ADDR:-http://openbao:8200}"
ROLE="places-preprod"

if [ -z "${BAO_TOKEN:-}" ]; then
  : "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:?id-token: write not granted or not running on Actions}"
  : "${ACTIONS_ID_TOKEN_REQUEST_URL:?id-token: write not granted or not running on Actions}"
  OIDC_RESP="$(curl -fsS -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
    "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=openbao")" \
    || { echo "::error::Failed to mint GitHub OIDC JWT (id-token permission / environment)." >&2; exit 1; }
  JWT="$(printf '%s' "$OIDC_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["value"])')"
  LOGIN_RESP="$(curl -fsS -X POST "$BAO_ADDR/v1/auth/github/login" \
    -d "{\"role\":\"$ROLE\",\"jwt\":\"$JWT\"}")" \
    || { echo "::error::Cannot reach OpenBao at $BAO_ADDR (role $ROLE). Is the runner on the openbao_default network and the openbao container up?" >&2; exit 1; }
  BAO_TOKEN="$(printf '%s' "$LOGIN_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["auth"]["client_token"])')"
  unset JWT OIDC_RESP LOGIN_RESP
fi

# fetch <sub-secret>: its data map as "key=base64(value)" lines on stdout.
# base64 is load-bearing: vault values may be multi-line (the GitHub App
# PEM private key) and plain "key=value" lines would silently truncate
# them to the first line (OpenSSL ERR_OSSL_UNSUPPORTED at boot). Encoded
# values stay one line and are decoded in get().
fetch() {
  curl -fsS -H "X-Vault-Token: $BAO_TOKEN" \
    "$BAO_ADDR/v1/secret/data/places/preprod/$1" \
    | python3 -c 'import sys,json,base64
for k, v in sorted(json.load(sys.stdin)["data"]["data"].items()):
    print(f"{k}={base64.b64encode(str(v).encode()).decode()}")'
}

# b64d <value>: decode one base64-encoded fetch() value back to raw bytes
# on stdout (python3 does the decoding — this script already depends on
# it, and it avoids base64 -d vs -D portability differences).
b64d() {
  printf '%s' "$1" | python3 -c 'import sys,base64; sys.stdout.write(base64.b64decode(sys.stdin.read()).decode())'
}

# q <value>: double-quote values containing whitespace, quotes or backslashes
q() {
  local v="$1"
  if [[ "$v" == *[[:space:]]* || "$v" == *\"* || "$v" == *\'* || "$v" == *\\* ]]; then
    printf '"%s"' "$v"
  else
    printf '%s' "$v"
  fi
}

# get <sub> <field>: single value (empty if absent); decoded from the
# base64 fetch() encoding so multi-line values arrive intact.
get() {
  b64d "$(fetch "$1" 2>/dev/null | sed -n "s/^$2=//p" | head -1)"
}

{
  # --- structural block (non-secret, versioned here) ---
  cat <<'EOT'
NODE_ENV=production
PORT=5173
HOST_PORT=5174
HOST=0.0.0.0
DATABASE_PATH=/data/app.db
COOKIE_SECURE=true
DEV_LOGIN=false
TRUST_PROXY=true
OTEL_SERVICE_NAME=places
DEPLOYMENT_ENVIRONMENT=preprod
# OIDC_REDIRECT_URI left empty on purpose: the app defaults to ${APP_ORIGIN}/api/auth/callback
EOT
  # --- OpenBao-sourced (identity + secrets, per source system) ---
  echo "APP_ORIGIN=$(q "$(get app app_origin)")"
  echo "SESSION_SECRET=$(q "$(get app session_secret)")"
  # pocketid layout mirrors dev: secret/places/preprod/pocketid/client_u2m
  echo "OIDC_ISSUER=$(q "$(get pocketid/client_u2m issuer)")"
  echo "OIDC_CLIENT_ID=$(q "$(get pocketid/client_u2m client_id)")"
  echo "OIDC_CLIENT_SECRET=$(q "$(get pocketid/client_u2m client_secret)")"
  echo "GOOGLE_PLACES_KEY=$(q "$(get google api_key)")"
  # github-app: consumed by POST /api/v1/feedback (src/feedback/).
  # FEEDBACK_GITHUB_* are hard-required at app boot (Invalid config
  # otherwise). private_key is a multi-line PEM — the reason fetch()
  # base64-encodes values.
  echo "FEEDBACK_GITHUB_APP_ID=$(q "$(get github-app app_id)")"
  echo "FEEDBACK_GITHUB_PRIVATE_KEY=$(q "$(get github-app private_key)")"
  echo "FEEDBACK_GITHUB_INSTALLATION_ID=$(q "$(get github-app installation_id)")"
  echo "FEEDBACK_GITHUB_REPO=$(q "$(get github-app repo)")"
} > "$OUT"
chmod 600 "$OUT"

# fail loudly if any required value is missing
MISSING=0
while IFS= read -r key; do
  if ! grep -qE "^$key=..*$" "$OUT"; then
    echo "::error::OpenBao did not provide $key for preprod (secret/places/preprod/*)" >&2
    MISSING=1
  fi
done <<'EOT'
APP_ORIGIN
SESSION_SECRET
OIDC_ISSUER
OIDC_CLIENT_ID
OIDC_CLIENT_SECRET
GOOGLE_PLACES_KEY
EOT
[ "$MISSING" = 0 ] || exit 1
echo ".env.preprod assembled from OpenBao ($BAO_ADDR, role $ROLE)."
