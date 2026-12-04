#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# k8s-teardown.sh
# ----------------------------------------------------------------------------
# Tears down the system from Kubernetes.
#
# Default: delete the whole `sap` namespace (removes every object in one shot,
# including Deployments, Services, ConfigMaps, Secrets, and PVCs).
#
# Set METHOD=manifests to instead delete the individual manifests under k8s/
# in reverse order (gateway/services first, namespace last), which is gentler
# if you only applied a subset.
# ============================================================================

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
K8S_DIR="${K8S_DIR:-${REPO_ROOT}/k8s}"
NS="${NS:-sap}"
METHOD="${METHOD:-namespace}"   # namespace | manifests

echo "============================================================"
echo " KUBERNETES TEARDOWN   (method=${METHOD}, namespace=${NS})"
echo "============================================================"

if [[ "${METHOD}" == "manifests" ]]; then
  if [[ ! -d "${K8S_DIR}" ]]; then
    echo "ERROR: manifest directory not found: ${K8S_DIR}" >&2
    exit 1
  fi
  echo "[Teardown] Deleting manifests in REVERSE order from ${K8S_DIR}"
  # Reverse the numbered order so dependents go before the namespace.
  mapfile -t FILES < <(find "${K8S_DIR}" -maxdepth 1 -type f \( -name '*.yaml' -o -name '*.yml' \) | sort -r)
  for f in "${FILES[@]}"; do
    echo "   \$ kubectl delete -f ${f} --ignore-not-found"
    kubectl delete -f "${f}" --ignore-not-found
  done
else
  echo "[Teardown] Deleting the entire namespace (all resources + PVCs):"
  echo "   \$ kubectl delete namespace ${NS} --ignore-not-found"
  kubectl delete namespace "${NS}" --ignore-not-found --wait=true
fi

echo
echo "============================================================"
echo " TEARDOWN COMPLETE"
echo "============================================================"
