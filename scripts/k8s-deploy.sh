#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# k8s-deploy.sh
# ----------------------------------------------------------------------------
# One-command bring-up of the whole system on Kubernetes.
#
# Applies the numbered manifests under k8s/ in order (namespace, config/secret,
# databases, services, gateway), waits for each Deployment to finish rolling
# out, then prints how to reach the API gateway.
#
# IMPORTANT: set your image registry first. The manifests reference images as
# <registry>/<service>:1.0.0. Build + push them with scripts/push-images.sh
# (uses $DOCKER_HUB_USER) BEFORE deploying, and make sure the manifests' image
# references point at that same registry/tag.
# ============================================================================

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
K8S_DIR="${K8S_DIR:-${REPO_ROOT}/k8s}"
NS="${NS:-sap}"
GATEWAY_DEPLOY="${GATEWAY_DEPLOY:-api-gateway}"   # nginx gateway Deployment name

# Core Deployments to wait on. Override via DEPLOYMENTS="a b c" if names differ.
DEPLOYMENTS="${DEPLOYMENTS:-catalog-service employee-service access-service notification-service}"

echo "============================================================"
echo " KUBERNETES DEPLOY"
echo "   manifests : ${K8S_DIR}"
echo "   namespace : ${NS}"
echo "============================================================"
echo
echo " NOTE: images must already be pushed to your registry as"
echo "       <registry>/<svc>:1.0.0 (run scripts/push-images.sh first),"
echo "       and the k8s manifests must reference that same registry/tag."
echo

if [[ ! -d "${K8S_DIR}" ]]; then
  echo "ERROR: manifest directory not found: ${K8S_DIR}" >&2
  exit 1
fi

echo "[Step 1] Applying manifests in order from ${K8S_DIR}"
echo "   \$ kubectl apply -f ${K8S_DIR}/"
# `kubectl apply -f <dir>` applies files in lexical order; the manifests are
# numbered (00-namespace, 01-config, 02-secret, 03/04-db, 05-sqs, 10-13 services,
# 20-gateway) so ordering is deterministic.
kubectl apply -f "${K8S_DIR}/"

echo
echo "[Step 2] Waiting for Deployments to roll out (namespace ${NS})"
for d in ${DEPLOYMENTS}; do
  echo "   \$ kubectl -n ${NS} rollout status deploy/${d}"
  if kubectl -n "${NS}" get deploy "${d}" >/dev/null 2>&1; then
    kubectl -n "${NS}" rollout status "deploy/${d}" --timeout=180s
  else
    echo "   (skip: deploy/${d} not found — check manifest names)"
  fi
done

# Wait on the gateway too if present.
if kubectl -n "${NS}" get deploy "${GATEWAY_DEPLOY}" >/dev/null 2>&1; then
  echo "   \$ kubectl -n ${NS} rollout status deploy/${GATEWAY_DEPLOY}"
  kubectl -n "${NS}" rollout status "deploy/${GATEWAY_DEPLOY}" --timeout=180s
fi

echo
echo "[Step 3] Cluster state:"
kubectl -n "${NS}" get deploy,svc,pods

echo
echo "============================================================"
echo " DEPLOY COMPLETE"
echo "============================================================"
echo " Reach the API gateway with one of:"
echo "   # Port-forward (works on any cluster):"
echo "   kubectl -n ${NS} port-forward svc/${GATEWAY_DEPLOY} 8080:80"
echo "   then: curl http://localhost:8080/health"
echo
echo "   # If the gateway Service is a NodePort / LoadBalancer:"
echo "   kubectl -n ${NS} get svc ${GATEWAY_DEPLOY}"
echo "============================================================"
