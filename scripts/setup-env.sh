#!/usr/bin/env bash
# Generate a new .env without requiring Node.js (uses openssl + awk).
# Usage: bash scripts/setup-env.sh [--out .env] [--no-token]
set -euo pipefail

OUT=".env"
TOKEN_ENABLED=1
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="${2:-}"; shift 2 ;;
    --no-token) TOKEN_ENABLED=0; shift ;;
    -h|--help) echo "Usage: bash scripts/setup-env.sh [--out .env] [--no-token]"; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$OUT" ] || { echo "--out requires a path" >&2; exit 2; }
if [ -e "$OUT" ]; then
  echo "Refusing to overwrite existing $OUT. Move it away or pass --out with a new path." >&2
  exit 1
fi
command -v openssl >/dev/null || { echo "openssl is required." >&2; exit 1; }
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE="$SCRIPT_DIR/../.env.example"
[ -f "$TEMPLATE" ] || { echo "Missing template: $TEMPLATE" >&2; exit 1; }

DBPASS="$(openssl rand -base64 24 | tr '+/' '-_' | tr -d '=\n')"
ENC="$(openssl rand -base64 32 | tr -d '\n')"
SESSION="$(openssl rand -hex 32 | tr -d '\n')"
TOKEN="$(openssl rand -hex 12 | tr -d '\n')"
if [ "$TOKEN_ENABLED" -eq 0 ]; then TOKEN=""; fi

awk -v db="$DBPASS" -v enc="$ENC" -v sess="$SESSION" -v token="$TOKEN" '
  {
    gsub(/REPLACE_WITH_STRONG_PASSWORD/, db)
    gsub(/REPLACE_WITH_32_BYTE_BASE64_KEY/, enc)
    gsub(/REPLACE_WITH_64_HEX_CHARS/, sess)
    if ($0 ~ /^SETUP_TOKEN=/) $0 = "SETUP_TOKEN=" token
    print
  }
' "$TEMPLATE" > "$OUT"
chmod 600 "$OUT"
if grep -q 'REPLACE_WITH_' "$OUT"; then
  echo "Warning: some placeholders were not replaced; inspect $OUT." >&2
fi
echo
echo "Created $OUT (mode 0600). Secrets were generated automatically; do NOT commit this file."
if [ "$TOKEN_ENABLED" -eq 1 ]; then
  echo
  echo "First-run setup token (you will need this once):"
  echo "  $TOKEN"
fi
echo
echo "Next steps:"
echo "  Docker:  docker compose up -d --build   → open http://localhost:8080"
echo "  Local:   edit DATABASE_URL/TEST_DATABASE_URL in .env to point at your local PostgreSQL, then use:"
echo "           pnpm install && pnpm db:migrate && pnpm db:seed"
