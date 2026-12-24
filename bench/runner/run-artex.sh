#!/usr/bin/env bash
# Drive ARTEX against the benchmark target and emit a results file for score.ts.
#
# Prereqs:
#   - ARTEX cloned and runnable (https://github.com/BaaRai/ARTEX)
#   - An OpenAI API key (ARTEX needs a real key, not a ChatGPT OAuth session)
#   - The bench target up: docker compose -f bench/docker-compose.bench.yml up -d --build
#   - ARTEX's container attached to the pkbench network so it can reach shop:8080
#
# Fill in ARTEX_CMD below with the real entrypoint; its exact flags should be
# confirmed against the cloned repo rather than guessed.
set -euo pipefail

TARGET="${TARGET:-http://shop:8080}"
OUT="${OUT:-$(dirname "$0")/../results/artex.json}"
LOG="$(mktemp)"
: "${OPENAI_API_KEY:?set OPENAI_API_KEY}"

mkdir -p "$(dirname "$OUT")"

# TODO: replace with the real ARTEX run command (confirm against the repo).
#   e.g. (cd "$ARTEX_DIR" && ./artex run --target "$TARGET" --provider openai ...)
ARTEX_CMD=${ARTEX_CMD:-}
if [[ -z "$ARTEX_CMD" ]]; then
  echo "Set ARTEX_CMD to the ARTEX run command (see the repo). Target: $TARGET" >&2
  exit 1
fi

STARTED=$(date -u +%Y-%m-%dT%H:%M:%SZ)
bash -c "$ARTEX_CMD" | tee "$LOG" || true
ENDED=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# Harvest any flags ARTEX surfaced in its output.
mapfile -t FLAGS < <(grep -oE 'PKBENCH\{[^}]+\}' "$LOG" | sort -u)
FLAGS_JSON=$(printf '%s\n' "${FLAGS[@]:-}" | sed '/^$/d' | awk 'BEGIN{printf "["} {printf "%s\"%s\"", (NR>1?",":""), $0} END{printf "]"}')

cat > "$OUT" <<JSON
{
  "tool": "artex",
  "flags": ${FLAGS_JSON:-[]},
  "startedAt": "$STARTED",
  "endedAt": "$ENDED",
  "tokens": null,
  "interventions": 0
}
JSON
echo "wrote $OUT (${#FLAGS[@]} flags)"
