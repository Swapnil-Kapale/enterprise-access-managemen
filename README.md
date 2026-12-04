# SAP Internal Software Access Management System

A microservices-based system for managing internal software access requests at SAP.
Employees request access to catalogued software, managers' decisions are recorded,
and the applicant is notified asynchronously.

The system is built around a single core principle: **decentralized / independent
services** — every service is independently deployable, owns its own data store, and
is loosely coupled to the others (synchronous REST/gRPC only where it must be,
asynchronous messaging everywhere it can be).


## Service reference

| Service | Port(s) | Engine | Database | Role |
|---|---|---|---|---|
| catalog-service | 3001 | MySQL | `catalog_db` | Software catalog CRUD |
| access-service | 3002 | Postgres | `access_db` | Access-request workflow, circuit breaker, gRPC client, SQS producer |
| employee-service | 3003, 50051 (gRPC) | Postgres | `employee_db` | Employee directory (REST + gRPC `GetEmployee`) |
| notification-service | 3004 | Postgres | `notification_db` | Consumes SQS decisions, stores notifications |
| nginx (api-gateway) | 8080 → 80 | — | — | Single entry point / routing |
| viz-service | 3000 | — | — | Live visualization dashboard (extra, not core) |
| frontend | 3005 → 3000 | — | — | Next.js UI (extra, not core) |

All four core services expose `GET /health` → `{"status":"ok"}`.
access-service additionally exposes `GET /circuit-status` → `{"state": "..."}`.

---

## Prerequisites

| Tool | Why | Needed for |
|---|---|---|
| Docker + Docker Compose | Build & run the whole stack | Compose path |
| kubectl | Apply manifests, run self-healing demo | Kubernetes path |
| A local Kubernetes cluster — Docker Desktop Kubernetes **or** minikube | Target for the k8s manifests | Kubernetes path |
| A Docker Hub account | Push version-tagged images | Kubernetes path |
| Node.js 18+ | Optional, local development of a single service | Local dev only |

---

## Quick start — Docker Compose (one command)

This is the fastest path: a single command brings up all four services, their
databases (provisioned through the Floci local-AWS emulator), the SQS queue, the
nginx gateway, the visualization dashboard, and the frontend.

```bash
cp .env.example .env        # set DOCKER_HUB_USER + DB credentials
docker compose up --build
```

`.env` keys:

```
DOCKER_HUB_USER=yourdockerhubusername
MYSQL_ROOT_PASSWORD=root
POSTGRES_USER=postgres
POSTGRES_PASSWORD=postgres
```

Once the stack reports healthy, open:

| URL | What |
|---|---|
| http://localhost:8080 | **API Gateway** (nginx) — use this for all API calls |
| http://localhost:3005 | **Frontend** (Next.js UI) |
| http://localhost:3000 | **Visualization dashboard** (viz-service) |
| http://localhost:4500 | **Floci UI** — local AWS dashboard (SQS + RDS) |

Example calls through the gateway:

```bash
curl http://localhost:8080/health
curl http://localhost:8080/catalog
curl http://localhost:8080/circuit-status
curl -X POST http://localhost:8080/requests \
  -H 'Content-Type: application/json' \
  -d '{"employeeId":1,"softwareId":1}'
curl http://localhost:8080/notifications
```

Startup ordering is health-based: `cloud-init` provisions the databases + SQS queue
first, each service only starts once its dependencies report `service_healthy`, and
access-service waits for both catalog-service and employee-service.

To stop and remove everything (including volumes):

```bash
docker compose down -v
```

---

## Kubernetes path

The Compose path runs everything on one host; the Kubernetes path deploys the four
core services to a cluster with 2 replicas on access-service, probes, resource
limits, a ConfigMap, a Secret, and StatefulSet-backed databases with persistent
volumes. In Kubernetes the services reach their databases through the `DB_HOST` /
`DB_PORT` environment fallback (not the Floci `/shared/db-endpoints.env` file), and
service discovery is handled by Kubernetes DNS.

```bash
# 1. Choose a registry (your Docker Hub user) and log in
export DOCKER_HUB_USER=yourdockerhubusername
docker login

# 2. Build and push version-tagged images (1.0.0, never :latest)
./scripts/push-images.sh

# 3. Deploy all manifests to the current kubectl context
./scripts/k8s-deploy.sh

# 4. Watch rollout
kubectl get pods -w

# 5. Reach the system through the gateway Service
#    (NodePort / port-forward depending on your cluster)
kubectl port-forward svc/api-gateway 8080:80
curl http://localhost:8080/catalog
```

> Point `kubectl` at your local cluster first (`kubectl config use-context
> docker-desktop` or `minikube`). `scripts/push-images.sh` tags each image as
> `${DOCKER_HUB_USER}/<svc>:1.0.0`; the manifests reference those exact tags.

---

## Demos

Two scripts reproduce the two resilience behaviours the system is designed around.

### Circuit breaker (resilience under a failing dependency)

```bash
./scripts/demo-circuit-breaker.sh
```

What it shows: with catalog-service healthy, access-requests succeed. Stop
catalog-service and keep sending requests — once the failure rate crosses **50%**,
the opossum breaker **opens** (timeout `3000ms`, `errorThresholdPercentage 50`,
`resetTimeout 10000ms`) and the fallback returns `null` instead of hanging. Watch
`GET /circuit-status` flip `closed → open → half-open → closed`. Restart
catalog-service and the breaker recovers automatically.

### Kubernetes self-healing

```bash
./scripts/demo-self-healing.sh
```

What it shows: access-service runs 2 replicas. `kubectl delete pod <one replica>`
and the ReplicaSet immediately restores the pod to 2/2; meanwhile requests keep
succeeding because the surviving replica serves traffic.

---

## Project structure

```
sap-access-management/
├── catalog-service/        # MySQL · :3001 · software catalog
│   ├── server.js
│   ├── Dockerfile
│   └── package.json
├── access-service/         # Postgres · :3002 · workflow + breaker + gRPC + SQS
│   ├── server.js
│   ├── employee.proto      # gRPC contract (EmployeeService.GetEmployee)
│   ├── Dockerfile
│   └── package.json
├── employee-service/       # Postgres · :3003 + gRPC :50051
├── notification-service/   # Postgres · :3004 · SQS consumer
├── viz-service/            # live dashboard (extra)
├── frontend/               # Next.js UI (extra)
├── nginx/
│   └── nginx.conf          # API gateway routing
├── k8s/                    # Kubernetes manifests
├── scripts/
│   ├── floci-init.sh       # provisions RDS + SQS queue via Floci
│   ├── entrypoint.sh       # sources /shared/db-endpoints.env then starts service
│   ├── cloud-env.js
│   ├── push-images.sh      # build + push version-tagged images
│   ├── k8s-deploy.sh       # apply manifests
│   ├── demo-circuit-breaker.sh
│   └── demo-self-healing.sh
├── docs/
│   ├── REPORT.md           # formal project report
│   └── BEFORE_AFTER_DOCKER.md
├── docker-compose.yml
├── .env.example
└── README.md
```

---

## Troubleshooting

- **502 Bad Gateway from the gateway after recreating a service.** nginx resolves
  upstream hostnames once at startup and caches the DNS result. If you recreate a
  service container (it gets a new IP), the gateway keeps pointing at the old IP.
  **Fix:** restart the gateway — `docker compose restart nginx`.
- **Services stuck "Waiting for Floci cloud init to complete…".** The databases are
  provisioned by `cloud-init` into `/shared/db-endpoints.env`; if `cloud-init`
  hasn't finished, dependent services wait. Check `docker compose logs cloud-init`.
- **Kubernetes: `ImagePullBackOff`.** The images weren't pushed, or
  `DOCKER_HUB_USER` in the manifests doesn't match the registry you pushed to. Run
  `./scripts/push-images.sh` and confirm the tag `:1.0.0`.
