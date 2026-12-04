#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# smoke-test.sh
# ----------------------------------------------------------------------------
# Exercises every API-gateway route end-to-end and prints PASS/FAIL per route.
# Proves all four core services are reachable through the nginx gateway and
# that the full request lifecycle (create -> decide -> notify) works.
#
# Routes (via gateway on :8080):
#   GET   /health                 -> gateway liveness
#   GET   /catalog                -> catalog-service: list software
#   POST  /catalog                -> catalog-service: create software
#   GET   /employees              -> employee-service: list employees
#   POST  /employees              -> employee-service: create employee
#   POST  /requests               -> access-service: create access request
#   PATCH /requests/:id/status    -> access-service: approve/reject (-> SQS)
#   GET   /notifications/:empId   -> notification-service: list notifications
#   GET   /circuit-status         -> access-service: breaker state
#
# Run against a running Compose stack (or a port-forwarded gateway).
# ============================================================================

GATEWAY="${GATEWAY:-http://localhost:8080}"

PASS=0
FAIL=0

# check <label> <expected-http> <curl-args...>
# Prints PASS/FAIL and echoes the response body (first line). Returns body in CHECK_BODY.
CHECK_BODY=""
check() {
  local label="$1"; shift
  local expected="$1"; shift
  local resp code body
  resp="$(curl -s -w $'\n%{http_code}' "$@" || true)"
  code="$(printf '%s' "${resp}" | tail -n1)"
  body="$(printf '%s' "${resp}" | sed '$d')"
  CHECK_BODY="${body}"
  if [[ "${code}" == "${expected}" ]]; then
    printf '  [PASS] %-34s HTTP %s\n' "${label}" "${code}"
    PASS=$((PASS+1))
  else
    printf '  [FAIL] %-34s HTTP %s (expected %s)\n' "${label}" "${code}" "${expected}"
    printf '         body: %s\n' "$(printf '%s' "${body}" | head -c 300)"
    FAIL=$((FAIL+1))
  fi
}

# Extract a numeric "id" from a JSON body (no jq dependency).
json_id() {
  printf '%s' "$1" | grep -oE '"id"[[:space:]]*:[[:space:]]*[0-9]+' | head -1 | grep -oE '[0-9]+' || true
}

echo "============================================================"
echo " SMOKE TEST  (gateway: ${GATEWAY})"
echo "============================================================"

echo
echo "[1] Gateway health"
check "GET /health" 200 "${GATEWAY}/health"

echo
echo "[2] Catalog service"
check "GET /catalog" 200 "${GATEWAY}/catalog"
check "POST /catalog" 201 -X POST "${GATEWAY}/catalog" \
  -H 'Content-Type: application/json' \
  -d '{"name":"SmokeTest IDE","description":"created by smoke-test","category":"dev-tools","version":"1.0","requires_approval":true}'
SOFTWARE_ID="$(json_id "${CHECK_BODY}")"
echo "      -> created software_id=${SOFTWARE_ID:-<none>}"

echo
echo "[3] Employee service"
check "GET /employees" 200 "${GATEWAY}/employees"
check "POST /employees" 201 -X POST "${GATEWAY}/employees" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Smoke Tester","email":"smoke.tester@sap.example","department":"QA","role":"Engineer"}'
EMPLOYEE_ID="$(json_id "${CHECK_BODY}")"
echo "      -> created employee_id=${EMPLOYEE_ID:-<none>}"

echo
echo "[4] Access request lifecycle"
# Fall back to ids 1/1 if creation didn't yield ids (e.g. seeded data).
REQ_EMP="${EMPLOYEE_ID:-1}"
REQ_SW="${SOFTWARE_ID:-1}"
check "POST /requests" 201 -X POST "${GATEWAY}/requests" \
  -H 'Content-Type: application/json' \
  -d "{\"employee_id\":${REQ_EMP},\"software_id\":${REQ_SW},\"reason\":\"smoke test access\"}"
REQUEST_ID="$(json_id "${CHECK_BODY}")"
echo "      -> created request_id=${REQUEST_ID:-<none>}"

if [[ -n "${REQUEST_ID:-}" ]]; then
  check "PATCH /requests/${REQUEST_ID}/status" 200 \
    -X PATCH "${GATEWAY}/requests/${REQUEST_ID}/status" \
    -H 'Content-Type: application/json' \
    -d '{"status":"approved"}'
else
  printf '  [FAIL] %-34s (no request_id to approve)\n' "PATCH /requests/:id/status"
  FAIL=$((FAIL+1))
fi

echo
echo "[5] Notifications (async via SQS; allow a moment for the consumer)"
echo "      notification-service polls SQS every 3s — waiting 5s..."
sleep 5
check "GET /notifications/${REQ_EMP}" 200 "${GATEWAY}/notifications/${REQ_EMP}"

echo
echo "[6] Circuit breaker status"
check "GET /circuit-status" 200 "${GATEWAY}/circuit-status"
echo "      state: $(printf '%s' "${CHECK_BODY}" | grep -oE '"state"[[:space:]]*:[[:space:]]*"[^"]*"' | head -1)"

echo
echo "============================================================"
echo " RESULT: ${PASS} passed, ${FAIL} failed"
echo "============================================================"
[[ "${FAIL}" -eq 0 ]]
