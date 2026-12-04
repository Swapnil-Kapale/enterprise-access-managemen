#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# demo-circuit-breaker.sh
# ----------------------------------------------------------------------------
# Demonstrates the Circuit Breaker (opossum) in access-service.
#
# Architecture: access-service calls catalog-service over REST (axios) wrapped
# in an opossum circuit breaker. When catalog-service becomes unavailable the
# breaker trips OPEN, the fallback returns null, and POST /requests short-
# circuits with HTTP 503 ("circuit_breaker: open") instead of hanging on every
# call. After the reset window the breaker goes HALF-OPEN, lets a trial call
# through, and returns to CLOSED once catalog recovers.
#
# Breaker configuration (access-service/server.js):
#   timeout                  = 3000 ms   (a call slower than this counts as a failure)
#   errorThresholdPercentage = 50 %      (trip OPEN once >=50% of calls fail)
#   resetTimeout             = 10000 ms  (stay OPEN this long, then probe HALF-OPEN)
#   fallback                 = () => null  (null => "catalog unavailable")
#
# Run against a running Compose stack (docker compose up -d).
# ============================================================================

GATEWAY="${GATEWAY:-http://localhost:8080}"
ACCESS_DIRECT="${ACCESS_DIRECT:-http://localhost:3002}"
CATALOG_CONTAINER="${CATALOG_CONTAINER:-catalog-service}"
RESET_TIMEOUT_S=10

pause() { echo; read -r -p "   >> Press Enter to continue... " _; echo; }

cstatus() {
  # Pretty-print the circuit-status JSON (state field), direct from access-service.
  curl -s "${ACCESS_DIRECT}/circuit-status" || echo '{"error":"access-service unreachable"}'
  echo
}

echo "============================================================"
echo " CIRCUIT BREAKER DEMO  (opossum, access -> catalog over REST)"
echo "============================================================"
echo " Configured values:"
echo "   timeout                  = 3000 ms"
echo "   errorThresholdPercentage = 50 %"
echo "   resetTimeout             = 10000 ms"
echo "   fallback                 = null  (catalog unavailable)"
echo "============================================================"
pause

echo "[Phase 1] Baseline — everything healthy"
echo "   Gateway /health:"
curl -s "${GATEWAY}/health"; echo
echo "   access-service circuit-status (expect state=closed):"
cstatus
pause

echo "[Phase 2] Inducing failure — stopping ${CATALOG_CONTAINER}"
echo "   \$ docker stop ${CATALOG_CONTAINER}"
docker stop "${CATALOG_CONTAINER}"
echo "   catalog-service is now DOWN. access-service REST calls to it will fail."
pause

echo "[Phase 3] Firing requests through the gateway while catalog is down"
echo "   POST ${GATEWAY}/requests  body={\"employee_id\":1,\"software_id\":1,\"reason\":\"cb demo\"}"
echo "   Watch the circuit transition from CLOSED -> OPEN as failures pass the 50% threshold."
echo
for i in $(seq 1 6); do
  echo "   --- Attempt #${i} ---"
  echo -n "   response: "
  curl -s -o /dev/stdout -w " (HTTP %{http_code})" \
    -X POST "${GATEWAY}/requests" \
    -H 'Content-Type: application/json' \
    -d '{"employee_id":1,"software_id":1,"reason":"cb demo"}' || true
  echo
  echo -n "   circuit : "
  cstatus
  sleep 1
done
echo
echo "   Expected: early attempts time out / 503, breaker flips to state=open,"
echo "   later attempts fail FAST via the null fallback (no 3s hang per call)."
pause

echo "[Phase 4] Recovery — starting ${CATALOG_CONTAINER} again"
echo "   \$ docker start ${CATALOG_CONTAINER}"
docker start "${CATALOG_CONTAINER}"
echo "   Giving catalog-service a few seconds to pass its healthcheck..."
sleep 5
echo -n "   circuit (still OPEN until resetTimeout elapses): "
cstatus
pause

echo "[Phase 5] Waiting out resetTimeout (~${RESET_TIMEOUT_S}s) -> HALF-OPEN -> CLOSED"
for s in $(seq "${RESET_TIMEOUT_S}" -1 1); do
  printf "\r   waiting %2ds ... " "$s"
  sleep 1
done
echo
echo "   Sending one request to let the breaker probe (HALF-OPEN trial call):"
echo -n "   response: "
curl -s -o /dev/stdout -w " (HTTP %{http_code})" \
  -X POST "${GATEWAY}/requests" \
  -H 'Content-Type: application/json' \
  -d '{"employee_id":1,"software_id":1,"reason":"cb demo recovery"}' || true
echo
echo -n "   circuit (expect state=closed): "
cstatus
echo
echo "============================================================"
echo " DEMO COMPLETE: CLOSED -> OPEN (fallback null) -> HALF-OPEN -> CLOSED"
echo "============================================================"
