# Understanding Guide — SAP Internal Software Access Management System

> Read this to *understand* the project well enough to explain and defend any
> part of it in the viva. It walks from the big picture down to the code, in
> plain language, and ends with likely examiner questions + crisp answers.

---

## 0. The one-paragraph summary

We built a **microservices application** where SAP employees request access to
internal software, managers approve or reject, and employees get notified. It is
split into **four independent services**, each with **its own database**, talking
to each other through **three different communication styles** (REST, gRPC, and an
async message queue). It runs locally with **one Docker Compose command** and
deploys to **Kubernetes** with Deployments, Services, ConfigMaps, Secrets, probes
and persistent storage. We demonstrate resilience two ways: a **circuit breaker**
that contains a dependency outage, and **Kubernetes self-healing** that restarts a
killed pod automatically.

The core principle we chose is **decentralized, independently-deployable
services** — and every design decision flows from it.

---

## 1. The domain (why these four services)

The real-world flow is: *an employee needs software → they request it → a manager
decides → the employee is told.* That naturally splits into four responsibilities,
and we made each a service:

| Service | Real-world job | Why it's separate |
|---|---|---|
| **catalog-service** | Holds the list of software you *can* request (name, version, category). | Reference data that changes on its own schedule; read by everyone, written by admins. |
| **access-service** | Runs the request workflow: validate, record, decide. The "brain". | This is where the business logic and failure-handling live; it must be independently scalable. |
| **employee-service** | The employee directory (who is who). | Identity data owned by HR; other services only *look up*, never own it. |
| **notification-service** | Delivers the approve/reject outcome to the employee. | Can happen later; must not slow down or break the decision itself. |

**The point to make in the viva:** the split is by *business capability*, not by
technical layer. Each service could be owned by a different team and shipped on its
own timeline. That is the essence of microservices.

---

## 2. The core principle, and how everything proves it

**Principle: decentralized / independently-deployable services.**

You demonstrate it concretely — point at these when asked "how do you *show* the
principle?":

1. **Own data store per service** — catalog has MySQL `catalog_db`; access,
   employee, notification each have their own Postgres DB. No service reaches into
   another's tables. (If they shared a DB, they wouldn't be independent — that's the
   "shared database anti-pattern" we deliberately avoided.)
2. **Separate Dockerfile + image per service** — each builds and versions on its own.
3. **Separate Kubernetes Deployment per service** — each scales and restarts
   independently (access-service runs 2 replicas; the others 1).
4. **Async where possible** — notifications go through a queue so notification-service
   can be down without affecting the decision. Loose coupling = independence.

---

## 3. How a request actually flows (the money example)

Memorize this; it ties everything together. When a client calls
`POST /requests {employee_id, software_id, reason}`:

1. **nginx gateway** receives it on `:8080` and routes `/requests` →
   **access-service** (`:3002`). The client never talks to a service directly.
2. access-service needs to **validate the software** → calls **catalog-service**
   over **REST** (`GET /catalog/:id`). This call is **wrapped in a circuit breaker**
   (see §5) because catalog is a dependency that could fail.
3. access-service needs the **employee's details** → calls **employee-service** over
   **gRPC** (`GetEmployee(id)` on `:50051`).
4. access-service **saves the request** in its own Postgres `access_db` with status
   `pending`, and returns `201 Created`.
5. Later a manager approves/rejects (`PATCH /requests/:id/status`). access-service
   **publishes the decision to the SQS queue** `access-decisions` — and returns
   immediately (async).
6. **notification-service polls the queue every 3 seconds**, picks up the decision,
   and stores a notification in its own Postgres `notification_db`.

Three communication styles, one flow. That's the demo narrative.

---

## 4. Why each communication style (the justification examiners probe)

| Call | Style | Why *this* and not another |
|---|---|---|
| access → catalog | **REST, synchronous** | access needs the catalog answer *right now* to decide — can't proceed without it. REST over HTTP is simple and the payload is small/occasional. |
| access → employee | **gRPC, synchronous** | Also needs the answer now, but this is a frequent, well-typed internal lookup. gRPC gives a strict `.proto` contract and compact binary transport — faster than JSON/REST for internal service-to-service calls. |
| access → notification | **SQS queue, asynchronous** | The employee does *not* need to be notified within the HTTP response. Decoupling via a queue means notification-service can be slow or down and the decision still completes. The queue **buffers** messages until the consumer is back. |

**Rule of thumb to state:** *synchronous when the caller needs the answer to
continue; asynchronous (queue) when the work can happen later and services should
stay independent.*

---

## 5. The circuit breaker (resilience component #1)

**What problem it solves:** if catalog-service goes down, every access request that
calls it would hang for the full timeout, pile up, and could take access-service
down too (a **cascading failure**). The breaker prevents that.

**How it works (opossum library, in access-service):**

- It wraps the REST call to catalog. Config: `timeout: 3000ms`,
  `errorThresholdPercentage: 50`, `resetTimeout: 10000ms`, `fallback → null`.
- **Closed** (normal): calls pass through.
- If **≥50%** of recent calls fail (or time out at 3s), the breaker trips **Open**.
- **Open**: it *stops calling catalog entirely* and instantly returns the **fallback**
  (null → "catalog unavailable") — **fail fast** instead of hang.
- After **10 seconds** it goes **Half-Open** and lets *one* trial request through. If
  it succeeds → back to **Closed**; if it fails → back to **Open**.

**You can watch it live** at `GET /circuit-status` → `{state: "closed"|"open"|"half-open"}`.

The three-state machine diagram is in `docs/diagrams/circuit-breaker-states.png`.

---

## 6. Kubernetes self-healing (resilience component #2)

**What it demonstrates:** the platform keeps the app at its desired state with no
human intervention.

- access-service runs as a **Deployment with `replicas: 2`**. Kubernetes creates a
  **ReplicaSet** whose job is "always keep 2 access-service pods running."
- If you **`kubectl delete pod <one access pod>`**, the ReplicaSet notices the count
  dropped to 1 and **immediately starts a replacement** → back to 2.
- Because there are 2 replicas, **requests keep succeeding** through the surviving
  pod while the replacement spins up. Zero downtime.

This is why access-service specifically has 2 replicas — it's the self-healing demo
target. The other services have 1 (enough to show the pattern without extra load).

---

## 7. The building blocks, mapped to the rubric's "architectural components"

The assignment asks for *at least two* of {API Gateway, Service Registry, Message
Queue, Circuit Breaker}. We have **three solidly, plus discovery**:

- **API Gateway** = nginx. Single entry point on `:8080`; routes by path to each
  service. Clients never need to know internal ports/hosts.
- **Message Queue** = AWS **SQS** (run locally by **Floci**, an AWS emulator). Real
  producer (access) + real consumer (notification).
- **Circuit Breaker** = opossum (see §5).
- **Service discovery** = services find each other **by name**, not IP — Docker's
  DNS on the `sap-net` network locally, and **Kubernetes DNS** in the cluster
  (`http://catalog-service:3001` resolves automatically).

---

## 8. Docker: what it buys us

- **Each service has its own Dockerfile**, base image `node:18-alpine` — chosen
  because it's small (alpine), has the Node 18 runtime our pure-JS services need, and
  no build toolchain (we `npm install --omit=dev`). Smaller image = faster pulls,
  smaller attack surface.
- **docker-compose.yml** brings the *entire* stack up with **one command**
  (`docker compose up --build`): all services, both databases, the SQS emulator, the
  gateway. It wires a **shared network**, **named volumes** for data, **healthchecks**,
  and **health-based start order** (`depends_on: condition: service_healthy`) so a
  service doesn't start before its dependencies are ready.
- **Registry**: images are tagged `yourname/<service>:1.0.0` — a **real version tag,
  never `latest`** — and the Kubernetes manifests reference those exact tags.
- **Before vs after Docker**: see `docs/BEFORE_AFTER_DOCKER.md`. Short version:
  without Docker you hand-install Node, MySQL, Postgres, an SQS broker, set env on
  every machine, and start processes in the right order (~30–45 min, error-prone,
  "works on my machine"). With Docker it's **one command, identical everywhere**.

---

## 9. Floci — what it is and why it's there

Floci is a **local emulator of AWS** (like LocalStack). We use it for two AWS pieces:
**SQS** (the message queue) and **RDS** (managed databases). It lets us develop the
exact AWS integration (same SDK calls: `@aws-sdk/client-sqs`) without a real AWS
account or cost. In Kubernetes we run **real** Postgres/MySQL StatefulSets for the
databases and keep Floci only for SQS (documented as the one emulated dependency).

**If asked "is this production-ready AWS?"** — No; Floci is the local stand-in. The
code uses the real AWS SDK, so pointing it at real AWS is just a config/endpoint
change. That's the value of the abstraction.

---

## 10. File map — where to look for what

```
sap-access-management/
├── catalog-service/      REST + MySQL      (server.js, Dockerfile, package.json)
├── access-service/       workflow + breaker + gRPC client + SQS producer
│   ├── server.js         ← circuit breaker config lives here (~line 104)
│   └── employee.proto    ← gRPC contract
├── employee-service/     REST + gRPC server (grpc-server.js) + Postgres
├── notification-service/ SQS consumer (polls every 3s) + Postgres
├── nginx/nginx.conf      API gateway routing
├── docker-compose.yml    one-command local stack
├── k8s/                  11 manifests (00-namespace … 20-gateway)
├── scripts/              demo-circuit-breaker.sh, demo-self-healing.sh, k8s-deploy.sh …
├── docs/
│   ├── REPORT.md         the formal report
│   ├── BEFORE_AFTER_DOCKER.md
│   ├── diagrams/         architecture / sequence / circuit-breaker (.mmd/.svg/.png)
│   └── UNDERSTANDING_GUIDE.md   ← this file
│   └── PRESENTATION_GUIDE.md    ← the step-by-step runbook
├── viz-service/          live 3D monitor dashboard (an extra, not graded core)
└── frontend/             Next.js UI (an extra)
```

---

## 11. Likely examiner questions → short answers

**Q: What is your core principle and where is it in the code?**
Decentralized, independently-deployable services. Proof: four separate codebases,
four separate databases, four Dockerfiles, four Kubernetes Deployments; async queue
so services don't block each other.

**Q: Why gRPC for employee but REST for catalog?**
Both are synchronous lookups the workflow needs immediately. gRPC for employee
because it's a frequent, strongly-typed internal call that benefits from a `.proto`
contract and compact binary transport; REST for catalog because it's simple and
occasional. (Honest answer: both would work; gRPC showcases a second style and is
the better fit for high-frequency internal calls.)

**Q: Show me the circuit breaker actually working.**
Run `scripts/demo-circuit-breaker.sh`: healthy → `docker stop catalog-service` →
requests make the breaker go **Open** and return the fallback → `docker start` →
after 10s it's **Closed** again. Watch `GET /circuit-status`.

**Q: What happens to a notification if notification-service is down?**
Nothing is lost. The decision sits in the SQS queue; when notification-service comes
back it polls and drains the backlog. That's the whole point of the async queue.

**Q: How does Kubernetes self-heal?**
access-service is a Deployment with 2 replicas → a ReplicaSet enforces "always 2".
Delete a pod and the ReplicaSet starts a replacement automatically; the second
replica serves traffic meanwhile.

**Q: Why one database per service — isn't that wasteful?**
It's what makes services independent: each can change its schema, scale its storage,
or be rebuilt without coordinating with others. A shared database would couple them
and defeat the principle.

**Q: What are liveness and readiness probes?**
Liveness = "is the pod alive? if not, restart it." Readiness = "is the pod ready to
receive traffic? if not, don't route to it yet." Both hit `/health`. They let
Kubernetes manage rollout and recovery safely.

**Q: Could this run on real AWS?**
Yes — the code uses the real AWS SDK against Floci locally; swapping the endpoint to
real AWS SQS/RDS is a configuration change, not a code rewrite.

---

## 12. 60-second elevator pitch (memorize)

> "It's a microservices system for internal software access requests at SAP. Four
> services — catalog, access, employee, notification — each with its own database,
> built around the principle of independent, decentralized services. They talk three
> ways: REST for the catalog lookup, gRPC for the employee lookup, and an async SQS
> queue for notifications, so the slow part never blocks the decision. An nginx
> gateway is the single entry point, and a circuit breaker protects the catalog
> dependency. It runs locally with one Docker Compose command and deploys to
> Kubernetes with probes, config/secrets, persistent databases, and two replicas of
> the access service. We prove resilience two ways: the circuit breaker contains a
> catalog outage, and Kubernetes auto-restarts a killed pod with no downtime."
