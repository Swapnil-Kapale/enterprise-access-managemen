# Kubernetes Deployment — SAP Internal Software Access Management System

All resources live in the **`sap`** namespace. Apply the manifests in order
(filenames are numbered so `kubectl apply -f k8s/` already applies them in a
sensible sequence):

```bash
# 1. Set your Docker Hub username in the service images (they ship as REPLACE_ME):
#    images are version-tagged 1.0.0 — never :latest
cd k8s
sed -i '' 's#REPLACE_ME#<your-dockerhub-user>#g' 10-catalog.yaml 11-employee.yaml 12-access.yaml 13-notification.yaml   # macOS
# (on Linux: sed -i 's#REPLACE_ME#<your-dockerhub-user>#g' 1*.yaml)

# 2. Apply everything
kubectl apply -f .

# 3. Watch it come up
kubectl -n sap get pods -w
```

## What gets created

| File | Resources |
|------|-----------|
| `00-namespace.yaml`   | Namespace `sap` |
| `01-configmap.yaml`   | `app-config` — shared non-secret settings (service URLs, SQS, poll interval) |
| `02-secret.yaml`      | `db-credentials` — DB_USER / DB_PASSWORD (base64) |
| `03-postgres.yaml`    | Postgres StatefulSet + headless Service + PVC + init ConfigMap (creates `access_db`, `employee_db`, `notification_db`) |
| `04-mysql.yaml`       | MySQL StatefulSet + headless Service + PVC (hosts `catalog_db`) |
| `05-floci-sqs.yaml`   | Floci Deployment + Service — **SQS only** (the one emulated external dependency) |
| `10-catalog.yaml`     | catalog-service Deployment (1 replica) + ClusterIP Service :3001 |
| `11-employee.yaml`    | employee-service Deployment (1 replica) + Service exposing **:3003 http and :50051 grpc** |
| `12-access.yaml`      | access-service Deployment (**2 replicas** — self-healing target) + Service :3002 |
| `13-notification.yaml`| notification-service Deployment (1 replica) + Service :3004 |
| `20-gateway.yaml`     | nginx API Gateway ConfigMap + Deployment + NodePort Service (`:30080` → 80) |

## Databases (DB decision)

Real in-cluster databases, not Floci RDS:

- **Postgres StatefulSet** (`postgres:16-alpine`) hosts the three Postgres DBs,
  created by an init `.sql` mounted at `/docker-entrypoint-initdb.d`. Durable
  storage via a PVC (`volumeClaimTemplates`).
- **MySQL StatefulSet** (`mysql:8`) hosts `catalog_db`, with its own PVC.
- **Floci** is used only for **SQS** (`access-decisions` queue). This is the
  single emulated external cloud dependency in the cluster.

Services read DB endpoints from `DB_HOST` / `DB_PORT` env (the fallback path in
each `server.js`) — `postgres`/`5432` for the three Postgres services, and
`mysql`/`3306` for catalog.

### The `/shared/db-endpoints.env` gate

Each `server.js` blocks at startup until `/shared/db-endpoints.env` exists (a
leftover from the Floci/compose flow). In Kubernetes each pod has a small
`wait-shared` **initContainer** that (a) creates the SQS queue in Floci and
(b) writes `/shared/db-endpoints.env` containing only `SQS_QUEUE_URL` into an
`emptyDir`. It deliberately does **not** write the per-db `*_HOST` vars, so the
service uses the `DB_HOST`/`DB_PORT` env values above.

## Architectural components (where they are)

- **API Gateway** — `20-gateway.yaml` (nginx, routes `/catalog /requests
  /circuit-status /employees /notifications`).
- **Service Registry** — Kubernetes DNS (services reach each other by Service
  name, e.g. `catalog-service:3001`, `employee-service:50051`).
- **Message Queue** — SQS via Floci (`05-floci-sqs.yaml`); access-service
  produces, notification-service consumes.
- **Circuit Breaker** — opossum inside access-service; check it with
  `GET /circuit-status`.

## Self-healing demo (access-service, 2 replicas)

```bash
kubectl -n sap get pods -l app=access-service        # see 2 pods
kubectl -n sap delete pod -l app=access-service --field-selector status.phase=Running  # or delete one by name
kubectl -n sap get pods -l app=access-service -w      # ReplicaSet recreates it back to 2
```

The Deployment's ReplicaSet automatically recreates any deleted pod, and the
second replica keeps the API available during the restart.

## Accessing the system

```bash
# Via the NodePort gateway
curl http://<node-ip>:30080/health
curl http://<node-ip>:30080/catalog

# Or port-forward the gateway locally
kubectl -n sap port-forward svc/api-gateway 8080:8080
curl http://localhost:8080/circuit-status
```
