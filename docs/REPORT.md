# SAP Internal Software Access Management System
## Project Report

**Course:** Scalable Services
**Deliverable:** Microservices design, containerization, orchestration & resilience
**Date:** November 2026

---

## Table of Contents

1. Domain & Objectives
2. Core Architectural Principle
3. System Architecture
4. Architecture Decisions (ADRs)
5. Docker: Containerization & Composition
6. Kubernetes Deployment
7. Failure & Resilience Demonstrations
8. Conclusion

---

## 1. Domain & Objectives

### 1.1 Problem domain

Large enterprises such as SAP run hundreds of internal and licensed software
products. Employees routinely need access to new tools — a database client, a
design suite, a licensed analytics platform — and that access must be *requested*,
*reviewed against the employee's role and department*, *decided*, and *communicated
back* to the applicant. Done by hand (emails, spreadsheets, ticket queues) the
process is slow, inconsistent, and impossible to audit.

This project implements that workflow as a **SAP Internal Software Access Management
System**: a small set of cooperating services that together let an employee request
access to a catalogued piece of software, evaluate that request against the
employee's directory record, record the decision, and deliver a notification
asynchronously.

### 1.2 Core workflow

1. **Browse the catalog.** The software a company offers lives in a catalog
   (`catalog-service`, MySQL). Each entry has a name, vendor, category, and
   licensing metadata.
2. **Raise a request.** An employee submits an access request for a piece of
   software (`access-service`, Postgres). The request names the employee and the
   software.
3. **Enrich & validate.** access-service looks up the software in the catalog
   (synchronous REST) and the employee in the directory (synchronous gRPC against
   `employee-service`) to validate the request and attach context.
4. **Decide.** A decision (approved / rejected / pending) is recorded in
   `access_db`.
5. **Notify asynchronously.** The decision is published to an SQS queue
   (`access-decisions`). `notification-service` consumes the queue on its own
   schedule and persists a notification in `notification_db`, which the applicant
   can later read.

### 1.3 Objectives

- Model a realistic enterprise workflow as **independently deployable services**,
  each owning its own database.
- Demonstrate the three canonical inter-service communication styles —
  **synchronous REST**, **synchronous gRPC**, and **asynchronous messaging** — and
  justify each choice.
- Make the system **resilient**: a failing dependency must not cascade (circuit
  breaker), and a lost instance must self-heal (Kubernetes ReplicaSet).
- Make the system **reproducible and portable**: one-command local bring-up with
  Docker Compose, and a cluster deployment with Kubernetes.

---

## 2. Core Architectural Principle

> **Principle:** *Decentralized, independent services.* Each service is
> independently deployable, owns its own private data store, and is loosely coupled
> to the others — synchronous calls only where correctness requires an immediate
> answer, asynchronous messaging everywhere else.
>
> **Why it matters for this domain:** access management is a composite of distinct
> business capabilities — a catalog, a directory, a request workflow, and
> notifications — that change, scale, and fail at different rates. Decentralizing
> them means a schema change to the catalog never forces a redeploy of
> notifications, the request workflow can scale to meet demand without scaling the
> directory, and one service failing degrades rather than downs the system.
>
> **Where it is implemented:** four separate services (`catalog-service`,
> `access-service`, `employee-service`, `notification-service`), each with its own
> engine and database (MySQL `catalog_db`; Postgres `access_db`, `employee_db`,
> `notification_db`), each its own container and its own Kubernetes Deployment,
> fronted by an nginx API gateway and connected by REST, gRPC, and an SQS queue.
>
> **How it is demonstrated:** every service builds, runs, scales, and is
> deployed independently; the notification path is fully asynchronous through SQS;
> and the circuit breaker plus Kubernetes self-healing show that one service's
> failure is contained rather than propagated.

### 2.1 Expanded discussion

The principle expresses itself concretely in five properties the system is built to
satisfy:

- **Independent deployability.** Each service is its own build context, its own
  Dockerfile, its own image (`${DOCKER_HUB_USER}/<svc>:1.0.0`), and its own
  Kubernetes Deployment. Shipping a new catalog-service touches nothing else.

- **Data ownership (database-per-service).** No service reads another service's
  database. catalog-service owns MySQL `catalog_db`; the other three own their own
  Postgres databases. The *only* way to read another service's data is through its
  API — REST, gRPC, or the event it publishes. This is the single most important
  guardrail against services quietly coupling through a shared schema.

- **Loose coupling.** Where a call must be synchronous (the request workflow needs
  the catalog entry and the employee record *now* to validate), access-service
  calls out — but the catalog call is wrapped in a circuit breaker so a slow or
  down catalog cannot block the workflow indefinitely. Where a call can be
  asynchronous (telling the applicant the outcome), it goes through a queue, fully
  decoupling producer from consumer.

- **Heterogeneity.** Because services don't share a database, they are free to pick
  the right engine. catalog-service uses MySQL (relational, read-heavy reference
  data); the workflow, directory, and notification services use Postgres. The
  principle *enables* this; it is not an accident.

- **Independent failure & recovery.** A service that fails fails alone. The breaker
  isolates a catalog outage; the ReplicaSet restores a lost access-service pod; the
  SQS queue buffers decisions while notification-service is down and delivers them
  when it returns.

---

## 3. System Architecture

### 3.1 Architecture diagram

The diagram below is authored in **Mermaid** and rendered to
`docs/diagrams/architecture.svg` and `docs/diagrams/architecture.png` (via
`@mermaid-js/mermaid-cli`). For the Word report, insert the PNG. The Mermaid
source also renders live on GitHub / VS Code / <https://mermaid.live>.

![Architecture](diagrams/architecture.png)

<details><summary>Mermaid source</summary>

```mermaid
flowchart TB
    client([Client / Frontend]):::ext

    subgraph GW["API Gateway"]
      nginx["nginx · :8080→:80<br/>/catalog /requests /employees<br/>/notifications /circuit-status"]:::gw
    end

    subgraph SVC["Microservices (each independently deployable)"]
      direction LR
      catalog["catalog-service<br/>:3001"]:::svc
      access["access-service<br/>:3002<br/>⚡ circuit breaker"]:::svc
      employee["employee-service<br/>:3003 · gRPC :50051"]:::svc
      notif["notification-service<br/>:3004"]:::svc
    end

    subgraph DATA["Data layer (database-per-service)"]
      direction LR
      mysql[("MySQL<br/>catalog_db")]:::db
      adb[("Postgres<br/>access_db")]:::db
      edb[("Postgres<br/>employee_db")]:::db
      ndb[("Postgres<br/>notification_db")]:::db
      sqs{{"SQS queue<br/>access-decisions"}}:::mq
    end

    client -->|HTTP| nginx
    nginx --> catalog
    nginx --> access
    nginx --> employee
    nginx --> notif

    access -->|"REST (axios, breaker-wrapped, 3000ms)"| catalog
    access -->|"gRPC GetEmployee"| employee
    access -. "publish (async)" .-> sqs
    sqs -. "poll every 3s (async)" .-> notif

    catalog --> mysql
    access --> adb
    employee --> edb
    notif --> ndb

    classDef ext fill:#eef2ff,stroke:#6366f1,color:#1e1b4b;
    classDef gw fill:#dbeafe,stroke:#2563eb,color:#1e3a8a;
    classDef svc fill:#ecfdf5,stroke:#059669,color:#064e3b;
    classDef db fill:#faf5ff,stroke:#7c3aed,color:#3b0764;
    classDef mq fill:#f0fdfa,stroke:#0d9488,color:#134e4a;
```

</details>

**Key flows out of access-service** (the orchestrator):

- `access → catalog` — **REST** (axios, circuit-breaker-wrapped, 3000 ms timeout), synchronous.
- `access → employee` — **gRPC** (`EmployeeService.GetEmployee`), synchronous.
- `access → SQS "access-decisions" → notification` — **message queue**, asynchronous.


### 3.2 Service table

| Service | Responsibility | Tech stack | Own data store | Key endpoints |
|---|---|---|---|---|
| **catalog-service** | CRUD over the software catalog (reference data) | Node 20, Express, `mysql2` | **MySQL** `catalog_db` | `GET /health`, `GET /catalog`, catalog CRUD on `/catalog` |
| **access-service** | Access-request workflow; orchestrates validation; circuit breaker; gRPC client; SQS producer | Node 20, Express, `axios`, `opossum`, gRPC client, AWS SQS SDK | **Postgres** `access_db` | `GET /health`, `POST /requests`, `GET /requests`, `GET /circuit-status` |
| **employee-service** | Employee directory; serves records over REST and gRPC | Node 20, Express, `@grpc/grpc-js`, Postgres | **Postgres** `employee_db` | `GET /health`, `GET /employees` (REST), gRPC `EmployeeService.GetEmployee` on `:50051` |
| **notification-service** | Consumes access decisions from SQS, persists notifications | **Python 3.11, FastAPI**, `boto3`, `psycopg2` | **Postgres** `notification_db` | `GET /health`, `GET /notifications`, `GET /notifications/{employee_id}` |

### 3.3 Communication table

| From -> To | Protocol | Sync / Async | Why this style | Behaviour on failure |
|---|---|---|---|---|
| access -> catalog | REST over HTTP (`axios`, `CATALOG_SERVICE_URL=http://catalog-service:3001`) | **Synchronous** | The workflow needs the catalog entry *now* to validate the requested software; a request can't be decided without it | Call is wrapped in an **opossum circuit breaker** (timeout `3000ms`, `errorThresholdPercentage 50`, `resetTimeout 10000ms`). On timeout/error the breaker trips **open** and the **fallback returns `null`** (catalog treated as unavailable) rather than hanging. After `10000ms` it goes **half-open** to probe recovery. |
| access -> employee | **gRPC** (`EmployeeService.GetEmployee`, `EMPLOYEE_GRPC_HOST=employee-service`, `EMPLOYEE_GRPC_PORT=50051`) | **Synchronous** | Directory lookup is a small, well-typed, high-frequency internal call — exactly what gRPC's compact binary protocol and `.proto` contract are good at | gRPC call returns an error to access-service; the request validation fails cleanly for that request (no cascade to other services) |
| access -> SQS -> notification | **Message queue** (AWS SQS queue `access-decisions`) | **Asynchronous** | The applicant does not need to be notified within the request's response cycle; decoupling producer from consumer lets notification-service be down/slow without affecting the decision | SQS **durably buffers** the decision. If notification-service is down, messages wait in the queue; when it returns it polls (`POLL_INTERVAL_MS=3000`) and drains the backlog. No message lost, no back-pressure on access-service. |

### 3.4 Architectural components

Four of the course's canonical scalable-services components are present and
first-class in this system:

- **API Gateway** — `nginx` (container `api-gateway`, port `8080 -> 80`) is the
  single entry point. It routes `/catalog` -> catalog-service, `/requests` and
  `/circuit-status` -> access-service, `/employees` -> employee-service, and
  `/notifications` -> notification-service, and serves its own `/health`. Clients
  never address a service directly.
- **Message Queue** — AWS **SQS** (queue `access-decisions`), provided locally by
  the **Floci** AWS emulator. Carries access decisions from access-service to
  notification-service asynchronously.
- **Circuit Breaker** — **opossum** inside access-service, protecting the
  synchronous REST dependency on catalog-service.
- **Service Registry / discovery** — in Compose, Docker's embedded DNS on the
  `sap-net` network; in Kubernetes, **Kubernetes DNS** (each Service is resolvable
  by name, e.g. `catalog-service`).

### 3.5 Request lifecycle (sequence)

End-to-end flow of a submit-and-decide access request, showing the three
communication styles working together (source:
`docs/diagrams/request-sequence.mmd`):

```mermaid
sequenceDiagram
    autonumber
    actor U as Client
    participant GW as nginx Gateway
    participant A as access-service
    participant C as catalog-service
    participant E as employee-service
    participant Q as SQS (access-decisions)
    participant N as notification-service

    U->>GW: POST /requests {employee_id, software_id, reason}
    GW->>A: forward
    A->>C: REST GET /catalog/:id (breaker-wrapped, 3000ms)
    C-->>A: software record (or breaker fallback = null)
    A->>E: gRPC GetEmployee(employee_id)
    E-->>A: employee record
    A->>A: persist request (Postgres access_db, status=pending)
    A-->>GW: 201 Created
    GW-->>U: 201 Created
    Note over A,Q: Later — manager approves/rejects
    A-)Q: publish decision (async)
    Q--)N: poll every 3s, deliver decision
    N->>N: persist notification (Postgres notification_db)
```

---

## 4. Architecture Decisions

Recorded in lightweight ADR form: *context -> decision -> rationale -> consequences.*

### ADR-1 — gRPC (not REST) for access -> employee

- **Context.** access-service must look up an employee's directory record on every
  request to validate department/role. This is a small, strongly-typed, internal,
  high-frequency call.
- **Decision.** Use **gRPC** (`EmployeeService.GetEmployee`, defined in
  `employee.proto`) for access -> employee, while keeping REST for the
  client-facing surface.
- **Rationale.** gRPC gives a shared, versioned contract (`employee.proto`) between
  producer and consumer, compact binary framing over HTTP/2, and generated
  stubs — a better fit than JSON-over-HTTP for a chatty internal RPC. The `.proto`
  makes the directory's interface explicit and language-neutral.
- **Consequences.** (+) Fast, typed, contract-first internal calls. (+) Clear
  decoupling: the directory's wire format is the proto, not a shared DB. (-) A
  second protocol to operate (employee-service exposes both `:3003` REST and
  `:50051` gRPC). (-) gRPC is less trivially `curl`-able than REST for debugging.

### ADR-2 — Asynchronous SQS (not synchronous call) for notifications

- **Context.** After a decision is recorded, the applicant must be notified. The
  response to the requester does not depend on the notification being delivered.
- **Decision.** Publish the decision to an **SQS queue** (`access-decisions`);
  notification-service consumes it on its own schedule (`POLL_INTERVAL_MS=3000`).
- **Rationale.** This fully decouples the workflow from notification delivery.
  access-service doesn't wait on, or fail because of, notification-service. The
  queue durably buffers decisions, giving at-least-once delivery and natural
  back-pressure absorption.
- **Consequences.** (+) notification-service can be down/slow/redeployed with zero
  impact on the request path; messages wait and are drained on recovery.
  (+) Independent scaling of the consumer. (-) Eventual (not immediate) delivery.
  (-) An extra infrastructure dependency (SQS / Floci locally).

### ADR-3 — Circuit breaker on the catalog dependency

- **Context.** access -> catalog is synchronous and on the critical path of every
  request. A slow or down catalog-service would otherwise block the workflow and
  exhaust access-service's resources.
- **Decision.** Wrap the catalog REST call in an **opossum circuit breaker**
  (`timeout: 3000`, `errorThresholdPercentage: 50`, `resetTimeout: 10000`) with a
  fallback that returns `null`.
- **Rationale.** The breaker converts a slow/failed dependency into a fast,
  predictable local failure. Once >=50% of recent calls fail, it opens and
  short-circuits further calls to the fallback for 10s, then half-opens to probe
  recovery — preventing a catalog outage from cascading into an access-service
  outage.
- **Consequences.** (+) Containment: a catalog outage degrades (fallback `null`)
  instead of taking down the workflow. (+) Automatic recovery via half-open probe.
  (+) Observable via `GET /circuit-status`. (-) Requests during an open breaker get
  degraded results; tuning the thresholds is a judgement call.

### ADR-4 — Database-per-service (decentralized data)

- **Context.** The system spans four distinct business capabilities. A shared
  database would be the easy path but would couple every service's schema and
  deployment together.
- **Decision.** **Each service owns a private database** and no service reads
  another's store: MySQL `catalog_db` for catalog-service; Postgres `access_db`,
  `employee_db`, `notification_db` for the others.
- **Rationale.** This is the concrete expression of the core principle. It enforces
  loose coupling at the strongest possible boundary (data), lets each service pick
  the right engine (MySQL for reference data, Postgres elsewhere), and lets schemas
  and services evolve and scale independently.
- **Consequences.** (+) True independence; a schema change is local to one service.
  (+) Engine heterogeneity. (-) No cross-service JOINs or distributed transactions;
  consistency across services is eventual and achieved through APIs and events
  (the SQS decision flow) rather than a shared transaction.

### ADR-5 — nginx API gateway as single entry point

- **Context.** Clients (frontend, external callers) need one stable address, not
  four service hostnames and ports.
- **Decision.** Put **nginx** in front as an API gateway (`:8080 -> :80`) routing
  `/catalog`, `/requests`, `/circuit-status`, `/employees`, `/notifications` to the
  respective services.
- **Rationale.** A single entry point centralizes routing, hides the internal
  topology, and gives one place to add cross-cutting concerns later (auth, rate
  limiting, TLS). Services can change ports or scale behind it without clients
  noticing.
- **Consequences.** (+) One stable client surface; internal services are free to
  move. (-) nginx resolves upstream DNS at startup and caches it — recreating a
  service (new IP) requires restarting the gateway (documented in the README
  troubleshooting). (-) The gateway is itself a component to run and keep available.

---

## 5. Docker: Containerization & Composition

### 5.1 Per-service Dockerfile & base-image justification

Every service ships as its own image. The Dockerfiles are deliberately minimal —
representative example (`catalog-service/Dockerfile`):

```dockerfile
# node:20-alpine — minimal image, no dev tools, small footprint
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY server.js .
EXPOSE 3001
CMD ["node", "server.js"]
```

(access-service additionally copies `employee.proto` and exposes `3002`;
employee-service exposes both `3003` and `50051`.)

**Three services (catalog, access, employee) use `node:20-alpine`.** Chosen because:

- **Small.** Alpine's musl/BusyBox base keeps the image an order of magnitude
  smaller than the Debian-based `node:20`, which means faster pulls, faster
  deploys, and less to patch.
- **Secure / small attack surface.** A minimal image carries fewer packages, hence
  fewer CVEs and nothing superfluous for an attacker to use.
- **No build toolchain needed.** These are pure-JavaScript services — there's no
  native compilation step, so the full build tooling of a fat image buys nothing.
  Alpine already ships `wget`, which the Compose health-checks use
  (`wget -qO- http://localhost:<port>/health`).

**notification-service uses `python:3.11-slim`.** This service is intentionally
implemented in a **different runtime (Python + FastAPI)** to demonstrate one of
the key benefits of a microservices architecture — **polyglot flexibility**. Each
service can be built in the language and framework best suited to its purpose.
`python:3.11-slim` is the standard production Python base: smaller than the full
`python:3.11` image, includes all required C libraries for `psycopg2`, and matches
the runtime used in production Python deployments.

**`npm install --omit=dev` / `pip install --no-cache-dir`.** Production images install runtime dependencies only —
no test frameworks, linters, or dev tooling — keeping the image smaller and the
attack surface lower.

**Layer ordering.** `COPY package*.json` and `npm install` come *before* copying
source, so Docker's layer cache reuses the dependency layer across source-only
changes — faster rebuilds.

### 5.2 Compose design

`docker-compose.yml` wires the whole system together with three design choices
worth calling out:

- **Health-based start ordering.** Each service declares a `healthcheck`
  (`wget -qO- http://localhost:<port>/health`), and dependents use
  `depends_on: { condition: service_healthy }` (or
  `service_completed_successfully` for the one-shot `cloud-init`). The order is
  enforced by *readiness*, not guesswork: `cloud-init` provisions databases + the
  SQS queue first; catalog- and employee-service come up next; access-service waits
  for **both** of them to be healthy; the nginx gateway waits for all four. This
  eliminates the classic "service started before its database was ready" race.
- **Shared network.** All services join one bridge network, **`sap-net`**, so they
  resolve each other by container name (`catalog-service`, `employee-service`, ...) —
  Docker's embedded DNS is the local service registry.
- **Named volumes.** `floci-data` (Floci state) and `shared-endpoints` (the
  `/shared/db-endpoints.env` file the init script writes and services read)
  persist across restarts and are shared where needed.

### 5.3 Registry & image tagging

Images are named **`${DOCKER_HUB_USER}/<svc>:1.0.0`** — explicitly **version-tagged,
never `:latest`**. Version tags make deployments reproducible and rollbacks
possible: a Kubernetes manifest pinned to `:1.0.0` always pulls the exact bits that
were tested, whereas `:latest` is a moving target that silently changes what runs.
`scripts/push-images.sh` builds and pushes all service images under this scheme.

### 5.4 Before / after Docker

See **`docs/BEFORE_AFTER_DOCKER.md`** for the full standalone table. Summary:

| Dimension | Before Docker (manual) | After Docker (Compose) |
|---|---|---|
| **Setup** | Install Node 20, Python 3.11, MySQL, Postgres x3, configure an SQS-compatible broker, create 4 DBs & a queue by hand | `cp .env.example .env` once |
| **Dependencies** | Match versions on every dev's machine; "works on mine" drift | Pinned in images; identical everywhere |
| **Start order** | Start DBs, wait, start each service in the right order manually | Health-based `depends_on` enforces it automatically |
| **Consistency** | Divergent local setups; env-specific bugs | One image set runs the same on every host |
| **Steps & time** | ~15-20 manual steps, **~45-60 min** to first working stack | **1 command**, **~2-4 min** to a healthy stack |

---

## 6. Kubernetes Deployment

The Compose path runs everything on one host; the Kubernetes path deploys the four
core services to a cluster with proper scaling, health probing, resource governance,
and persistent storage. The manifests live under `k8s/`.

### 6.1 Manifests

- **Deployments + Services (one pair per service).** Each core service has a
  Deployment (its pods) and a ClusterIP Service (stable name + virtual IP). The
  nginx gateway has a Deployment and an externally reachable Service (NodePort /
  port-forward). Services are addressed by DNS name exactly as in Compose
  (`catalog-service`, `employee-service`, ...).
- **Replication.** **access-service runs 2 replicas** (`replicas: 2`) — it is the
  workflow hot path and the subject of the self-healing demo. The ReplicaSet keeps
  the desired count, so a lost pod is automatically replaced.
- **ConfigMap.** Non-secret configuration — service URLs, ports, the circuit-breaker
  tuning, gRPC host/port (`EMPLOYEE_GRPC_HOST`, `EMPLOYEE_GRPC_PORT`),
  `CATALOG_SERVICE_URL`, `POLL_INTERVAL_MS`, `DB_HOST` / `DB_PORT`, `DB_NAME` — is
  held in a ConfigMap and injected as env vars. In Kubernetes the services use the
  **`DB_HOST` / `DB_PORT` fallback** (not the Floci `/shared/db-endpoints.env`
  file).
- **Secret.** Database credentials (`POSTGRES_USER`, `POSTGRES_PASSWORD`,
  `MYSQL_ROOT_PASSWORD`) live in a Kubernetes **Secret**, mounted as env vars —
  never baked into images or ConfigMaps.
- **Liveness & readiness probes.** Each pod probes `GET /health`. The **readiness**
  probe gates the pod out of the Service's endpoints until it's ready (so traffic
  never hits a starting pod); the **liveness** probe restarts a pod that has wedged.
- **Resource requests & limits.** Each container declares CPU/memory **requests**
  (for scheduling) and **limits** (to cap a noisy neighbour), giving the scheduler
  what it needs and protecting the node.
- **Databases as StatefulSets with PVCs.** The MySQL and Postgres databases are
  deployed as **StatefulSets** backed by **PersistentVolumeClaims**, so data
  survives pod restarts and rescheduling — stable network identity and stable
  storage, which is exactly what databases need.
- **Version-tagged images.** Every manifest references `${DOCKER_HUB_USER}/<svc>:1.0.0`,
  matching what `push-images.sh` pushed — never `:latest`.

### 6.2 Service registry

Kubernetes **DNS** is the service registry. Every Service gets a DNS name in the
cluster; a service simply calls `http://catalog-service:3001` or dials
`employee-service:50051` and kube-dns resolves it to the current set of healthy
pods — no manual registry, no hard-coded IPs. This is the same programming model as
the Compose `sap-net` DNS, which is why the service code is unchanged between the two
deployment paths.

---

## 6b. Real-Time Browser Push Notifications

The frontend delivers **real OS-level push notifications** (macOS/Windows banners) using the **Web Push Protocol (RFC 8030)** with VAPID authentication — the same mechanism used by Gmail and Slack.

### How it works

```
Employee submits request
  → frontend calls POST /api/push/send { targetRole: "manager" }
  → Next.js server uses web-push + VAPID keys to push to manager's browser subscription
  → Chrome service worker (sw.js) receives push event
  → macOS notification banner: "Alice Kumar requested SAP S/4HANA"

Manager approves request
  → access-service writes to SQS
  → notification-service (Python/FastAPI) polls SQS, inserts into notification_db
  → Employee tab polls GET /notifications/{employee_id} every 5 s
  → New record detected → fireOsNotification()
  → macOS notification banner: "Your request for SAP S/4HANA was approved."
```

### Components added

| Component | File | Purpose |
|---|---|---|
| Service Worker | `frontend/public/sw.js` | Receives Web Push events, shows OS notifications |
| VAPID key route | `frontend/src/app/api/push/vapid-key/route.ts` | Serves public VAPID key to browser |
| Subscribe route | `frontend/src/app/api/push/subscribe/route.ts` | Stores browser PushSubscription per userId |
| Send route | `frontend/src/app/api/push/send/route.ts` | Server-side push via `web-push` npm package |
| Push hook | `frontend/src/lib/use-push-notifications.ts` | Client-side: registers SW, subscribes, exposes `notifyManagers()` / `notifyEmployee()` |

### Two notification paths

- **Employee → Manager** (Web Push): Direct VAPID push over FCM/Web Push Protocol. Instant, works even when manager tab is in background.
- **Manager → Employee** (polling): `useGlobalNotifications` hook polls `GET /notifications/{id}` every 5 s. Fires `new Notification()` when new DB record appears. Works because notification-service (Python/FastAPI) consumes SQS and persists to `notification_db`.

---

## 7. Failure & Resilience Demonstrations

### 7.1 Circuit breaker (access -> catalog)

**Goal.** Show that a catalog-service outage is *contained* by the opossum breaker
in access-service rather than cascading into an access-service outage.

**Configuration (from `access-service/server.js`):** `timeout: 3000` ms,
`errorThresholdPercentage: 50`, `resetTimeout: 10000` ms, `fallback -> null`.

**Breaker state machine** (source: `docs/diagrams/circuit-breaker-states.mmd`):

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: failures ≥ 50% (or 3000ms timeout)
    Open --> HalfOpen: after resetTimeout 10000ms
    HalfOpen --> Closed: trial request succeeds
    HalfOpen --> Open: trial request fails
    Closed: Closed — requests pass through to catalog
    Open: Open — fail fast, fallback returns null
    HalfOpen: Half-Open — single trial request
```

**Procedure** (`scripts/demo-circuit-breaker.sh`):

1. **Healthy baseline.** With catalog-service up, submit access requests — each
   succeeds and `GET /circuit-status` reports **`closed`**.
   [SCREENSHOT: /circuit-status returning {"state":"closed"} and a successful request]
2. **Fail the dependency.** Stop catalog-service
   (`docker compose stop catalog-service`). Keep sending requests; calls now time
   out at 3000 ms and error.
3. **Breaker opens.** Once >=50% of recent calls fail, the breaker trips **open**;
   further calls short-circuit immediately to the **fallback (`null`)** instead of
   hanging. `GET /circuit-status` reports **`open`**.
   [SCREENSHOT: /circuit-status returning {"state":"open"} and fast fallback responses]
4. **Recovery probe.** After `resetTimeout` (10 s) the breaker goes **half-open**
   and lets a trial call through.
5. **Restart & recover.** Restart catalog-service
   (`docker compose start catalog-service`); the trial call succeeds, the breaker
   returns to **`closed`**, and normal processing resumes.
   [SCREENSHOT: /circuit-status transitioning half-open -> closed after recovery]

**Why it matters.** Without the breaker, a slow/down catalog would block every
request and exhaust access-service. With it, the failure becomes a fast, predictable
local degradation that recovers on its own.

### 7.2 Kubernetes self-healing (access-service ReplicaSet)

**Goal.** Show that losing an access-service instance is self-healed by the
Kubernetes ReplicaSet with no manual intervention and no downtime.

**Procedure** (`scripts/demo-self-healing.sh`):

1. **Baseline.** `kubectl get pods -l app=access-service` shows **2/2** running.
   [SCREENSHOT: two access-service pods Running, 2/2 ready]
2. **Kill a pod.** `kubectl delete pod <one access-service pod>`.
   [SCREENSHOT: kubectl delete pod command and one pod Terminating]
3. **Auto-restore.** The Deployment's ReplicaSet observes desired=2, actual=1 and
   immediately creates a replacement; within seconds the count is back to **2/2**.
   [SCREENSHOT: a new pod Pending/ContainerCreating -> Running, back to 2/2]
4. **No interruption.** Throughout, requests through the gateway keep succeeding —
   the surviving replica (gated in by its readiness probe) serves traffic while the
   replacement comes up.
   [SCREENSHOT: a loop of successful /requests responses spanning the pod deletion]

**Why it matters.** Running 2 replicas plus a ReplicaSet turns an instance failure
from an outage into a non-event: Kubernetes converges actual state back to desired
state automatically, and readiness probes keep traffic off pods that aren't ready.

---

## 8. Conclusion

The SAP Internal Software Access Management System implements a realistic enterprise
workflow — request, validate, decide, notify — as a set of **decentralized,
independent services**, and holds that principle consistently from code to cluster:

- **Four independent services**, each owning its own database (MySQL `catalog_db`;
  Postgres `access_db`, `employee_db`, `notification_db`), independently built,
  imaged, and deployed.
- **Three communication styles, each justified**: synchronous REST for the catalog
  lookup (breaker-protected), synchronous gRPC for the typed directory lookup, and
  asynchronous SQS for notifications.
- **The canonical scalable-services components** — API gateway (nginx), message
  queue (SQS), circuit breaker (opossum), and DNS-based service registry — all
  present and first-class.
- **Reproducible operations**: a one-command Docker Compose bring-up with
  health-based ordering, version-tagged images in a registry, and a Kubernetes
  deployment with replicas, probes, resource limits, ConfigMap/Secret separation,
  and persistent StatefulSet-backed databases.
- **Demonstrated resilience**: the circuit breaker contains a dependency failure,
  and the Kubernetes ReplicaSet self-heals a lost instance — both reproducible with
  the provided scripts.

The result is a system whose services can fail, scale, and evolve independently —
which is precisely what the decentralized-services principle set out to achieve.

---

*Appendix references: `docker-compose.yml`, `nginx/nginx.conf`,
`access-service/server.js` (opossum configuration), `access-service/employee.proto`
(gRPC contract), `scripts/floci-init.sh` (RDS + SQS provisioning), and the `k8s/`
manifests.*
