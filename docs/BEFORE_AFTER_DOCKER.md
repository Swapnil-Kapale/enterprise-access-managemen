# Before / After Docker

A comparison of operating the **SAP Internal Software Access Management System**
manually (before containerization) versus with Docker Compose (after). This
document is referenced by `docs/REPORT.md` 5.4.

The system comprises four services plus a gateway and supporting infrastructure:

- **catalog-service** (Node 18, MySQL `catalog_db`, :3001)
- **access-service** (Node 18, Postgres `access_db`, :3002)
- **employee-service** (Node 18, Postgres `employee_db`, :3003 + gRPC :50051)
- **notification-service** (Node 18, Postgres `notification_db`, :3004)
- **nginx** API gateway (:8080 -> :80)
- **SQS** message queue (`access-decisions`) + four RDS databases, provisioned
  locally by the Floci AWS emulator

Each service owns its own database, so a manual setup means standing up **one MySQL
and three Postgres databases**, an **SQS-compatible broker**, creating the queue,
and starting every process in the correct order with the correct environment.

---

## Comparison table

| Dimension | Before Docker (manual) | After Docker (`docker compose up --build`) |
|---|---|---|
| **Setup** | Install Node 18; install & run MySQL; install & run Postgres (three logical DBs: `access_db`, `employee_db`, `notification_db`); stand up an SQS-compatible broker; create the `catalog_db` MySQL schema and three Postgres databases; create the `access-decisions` queue — all by hand | `cp .env.example .env`, then one command. Floci provisions the four databases and the SQS queue automatically via `scripts/floci-init.sh`. |
| **Dependencies** | Every developer must match Node, MySQL, and Postgres versions; native/toolchain differences cause "works on my machine" drift | Versions pinned inside each image (`node:18-alpine`, official MySQL/Postgres). Identical on every host. |
| **Configuration** | Hand-set env vars per process: `DB_HOST`/`DB_PORT`/`DB_NAME`, `CATALOG_SERVICE_URL`, `EMPLOYEE_GRPC_HOST`/`PORT`, `SQS_ENDPOINT`, `POLL_INTERVAL_MS` — easy to get wrong | Declared once in `docker-compose.yml`; the shared `sap-net` DNS lets services address each other by name. Endpoints written to `/shared/db-endpoints.env` and sourced automatically. |
| **Start order** | Must start databases first, wait for them to accept connections, start catalog & employee, then access (which depends on both), then the gateway — manually and in order | Health-based `depends_on` enforces it: `cloud-init` (DBs + queue) -> catalog/employee healthy -> access healthy -> gateway. No manual waiting. |
| **Networking / discovery** | Track host:port for every process; update configs when something moves | One bridge network; services resolve each other by container name. The gateway fronts everything on :8080. |
| **Consistency** | Divergent local environments; environment-specific bugs that don't reproduce | One image set runs identically on every machine and in CI. |
| **Cleanup / reset** | Manually stop processes, drop databases, purge the queue | `docker compose down -v` removes containers, network, and volumes in one step. |
| **Steps & time to a working stack** | ~15-20 discrete manual steps; realistically **~45-60 minutes** for a first-time setup (installing engines, creating DBs, wiring env, debugging order) | **1 command** after a one-time `cp .env.example .env`; **~2-4 minutes** (measured, dominated by image build + DB/queue provisioning) to a fully healthy stack. |

---

## Narrative

**Before Docker**, bringing this system up by hand is dominated by *incidental*
work that has nothing to do with the application itself: installing and configuring
a MySQL server and a Postgres server, creating four databases, standing up and
configuring an SQS-compatible broker, creating the queue, and then starting five
processes in a precise order while hand-feeding each the right environment
variables. Because every service owns its own database, there is no single "the
database" to start — there are four, on two different engines. The failure modes are
mostly ordering and configuration: access-service started before catalog-service was
listening, a wrong `DB_HOST`, a missing queue. Reproducing another developer's
environment is unreliable, and tearing it all down to start clean is itself a chore.

**After Docker**, all of that incidental complexity is captured declaratively.
`docker-compose.yml` encodes the images, the environment, the shared network, the
named volumes, and — critically — the **health-based start order**, so the stack
converges to a known-good state on its own. The `cloud-init` step provisions the
databases and the SQS queue through Floci before any service that needs them starts,
and each service waits on its dependencies' health checks rather than on a guessed
delay. The entire system — four services, their four databases, the queue, and the
gateway — comes up with a single `docker compose up --build` and tears down with a
single `docker compose down -v`. What took ~45-60 minutes and a page of
tribal-knowledge steps becomes one reproducible command in ~2-4 minutes, identical
on every machine.

This is the decentralized-services principle paying off operationally: because each
service is a self-contained, independently built image with its own database, the
*composition* of them is pure configuration — and configuration is exactly what
Docker Compose (and, in the cluster, Kubernetes) makes declarative, reproducible,
and fast.
