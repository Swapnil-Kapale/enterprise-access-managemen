#!/usr/bin/env bash
# Demo: Kubernetes self-healing
# Run this in one terminal. Open another terminal and run:
#   kubectl get pods -n sap -w

echo "=== Current pods ==="
kubectl get pods -n sap

echo ""
echo "=== Deleting catalog-service pod (simulating crash) ==="
kubectl delete pod -n sap -l app=catalog-service

echo ""
echo "=== Watching Kubernetes recover (Ctrl+C to stop) ==="
kubectl get pods -n sap -w
