# Presentation Guide — Step-by-Step Runbook

> A timed, copy-paste runbook for the 10–12 minute assessment presentation.
> Everything here is a literal sequence: what to **say**, what to **run**, what to
> **show**. Do the "Before you present" prep once; then follow Act 1–6 live.
> Target: ~11 minutes + questions.

---

## Before you present (do this 30–60 min ahead — do NOT skip)

**1. Bring the stack up and leave it running.**
```bash
cd sap-access-management
cp .env.example .env          # first time only
docker compose up --build -d  # -d so it runs in the background
```
Wait ~60–90s for everything to go healthy, then verify:
```bash
docker compose ps             # every service should say "healthy"
curl http://localhost:8080/health
curl http://localhost:8080/catalog
```

**2. Open these browser tabs in advance** (so switching is instant):
- `http://localhost:3005` — the Frontend UI
- `http://localhost:3000` — the live 3D visualization dashboard (great for the demo)
- `http://localhost:4500` — Floci UI (shows the SQS queue + databases)
- `docs/diagrams/architecture.png` — the architecture diagram

**3. Make the demo scripts executable** (first time only):
```bash
chmod +x scripts/*.sh
```

**4. If you will show Kubernetes live**, start your local cluster and deploy now
(it takes a few minutes, don't do it live):
```bash
kubectl config use-context docker-desktop   # or: minikube start
# set your Docker Hub user, then:
./scripts/push-images.sh
./scripts/k8s-deploy.sh
kubectl -n sap get pods        # confirm access-service shows 2/2
```
> If the cluster is flaky on your machine, it's fine to show self-healing from a
> **pre-recorded screen capture** — the rubric explicitly accepts a recording.

**5. Have two terminals open** side by side (one for commands, one for `watch`).

**6. Dry-run `scripts/demo-circuit-breaker.sh` once** so you know its pacing and the
`read` pauses (it waits for you to press Enter between phases).

---

## Act 0 — Title & framing (30 sec)

**Say:**
> "I built the *SAP Internal Software Access Management System* — a microservices
> app where employees request software access, managers approve, and employees are
> notified. My core principle is **decentralized, independently-deployable
> services**, and I'll show how the design and the two failure demos prove it."

**Show:** the title slide / the architecture diagram tab.

---

## Act 1 — Architecture & principle (2 min)

**Show:** `docs/diagrams/architecture.png` (full screen).

**Say — walk the diagram left to right:**
> "A client hits a single **nginx API gateway** on port 8080 — clients never touch a
> service directly. Behind it are **four services, each with its own database**:
> catalog on MySQL, and access, employee, and notification each on their own
> Postgres. That database-per-service split is the principle in action — no shared
> database, so each service is independently deployable."

**Say — point at the three arrows out of access-service:**
> "The access-service is the orchestrator, and it talks three ways: **REST** to
> catalog, **gRPC** to employee, and an **asynchronous SQS queue** to notification.
> I chose each deliberately — sync when I need the answer to continue, async when the
> work can happen later."

**Optional (if you have the slide):** show the service table + communication table
from the report (§3.2, §3.3).

---

## Act 2 — It runs with one command (1 min)

**Say:**
> "The whole stack — four services, two databases, the message broker, and the
> gateway — comes up with a single Docker Compose command."

**Run** (or show it already running):
```bash
docker compose ps
```
**Say, pointing at the output:**
> "Every container is **healthy**. Compose handled the build, a shared network, named
> volumes for the databases, and **health-based start order** so nothing starts
> before its dependencies are ready. Without Docker this is ~30–45 minutes of manual
> setup per machine — I cover the before/after in the report."

**Show (optional, strong):** switch to the **Frontend tab** (`:3005`), sign in, and
submit one access request so they see the real UI.

---

## Act 3 — A request end-to-end + live visualization (2 min)

**Show:** the **visualization dashboard** tab (`:3000`) — the live isometric map.

**Run** in a terminal (so they see the packet animate on the map):
```bash
curl -X POST http://localhost:8080/requests \
  -H "Content-Type: application/json" \
  -d '{"employee_id":1,"software_id":1,"reason":"demo"}'
```
**Say, as the map lights up:**
> "That one request flows through the system live: the gateway routes it to
> access-service, which calls catalog over **REST**, employee over **gRPC**, saves
> the request in its own database, and returns 201. You can see each hop light up on
> the map."

**Then show the async half:**
> "When a manager approves, access-service **publishes the decision to the SQS
> queue** and returns immediately. notification-service **polls the queue every 3
> seconds**, picks it up, and stores the notification — completely decoupled."

**Show:** Floci UI tab (`:4500`) → the `access-decisions` queue, and the notification
appearing. (Or the Notifications page in the frontend.)

---

## Act 4 — Failure demo #1: Circuit breaker (2.5 min)

**Say:**
> "Resilience demo one — the **circuit breaker**. If catalog-service dies, I don't
> want every access request to hang and take access-service down with it. The
> breaker prevents that cascade. It's configured at a **50% failure threshold, 3-
> second timeout, 10-second reset**."

**Run:**
```bash
./scripts/demo-circuit-breaker.sh
```
**Narrate each phase as the script pauses (press Enter to advance):**
1. *"Healthy — requests succeed and `/circuit-status` says **closed**."*
2. *"I stop catalog-service."* (`docker stop catalog-service`)
3. *"Now requests fail; after the threshold the breaker trips **OPEN** — it stops
   calling catalog and instantly returns the **fallback** instead of hanging. That's
   fail-fast."*
4. *"I restart catalog-service."*
5. *"After the 10-second reset the breaker goes **half-open**, lets one trial
   request through, it succeeds, and we're back to **CLOSED** — self-recovered."*

**Show (optional):** `docs/diagrams/circuit-breaker-states.png` — the state machine,
while you explain Closed → Open → Half-Open.

---

## Act 5 — Failure demo #2: Kubernetes self-healing (2 min)

**Say:**
> "Resilience demo two — **Kubernetes self-healing**. access-service runs as a
> Deployment with **2 replicas**; a ReplicaSet enforces that count."

**Terminal 2 — start watching:**
```bash
kubectl -n sap get pods -w
```
**Terminal 1 — run the demo (or the automated script):**
```bash
./scripts/demo-self-healing.sh
```
or manually:
```bash
kubectl -n sap get pods -l app=access-service        # note a pod name
kubectl -n sap delete pod <that-pod-name>
```
**Say, pointing at Terminal 2:**
> "The moment I delete a pod, watch — it goes **Terminating**, and the ReplicaSet
> **immediately starts a replacement**: ContainerCreating → Running, back to **2/2**.
> I never told it to. And because the second replica stayed up, **requests kept
> succeeding** the whole time — zero downtime. That's the platform maintaining
> desired state automatically."

> If live cluster is risky, play the pre-recorded capture here and narrate the same.

---

## Act 6 — Wrap-up (1 min)

**Say:**
> "To recap: four independent services, each with its own data store, built on the
> principle of decentralization. Three communication styles chosen on purpose — REST,
> gRPC, and an async queue. Three architectural components — API gateway, message
> queue, and circuit breaker, plus DNS service discovery. One-command Docker Compose
> locally, full Kubernetes deployment with probes, config, secrets and persistent
> storage. And two resilience demos: the circuit breaker contains a dependency
> outage, and Kubernetes auto-heals a killed pod. Happy to take questions."

**Show:** architecture diagram again as the closing slide.

---

## Timing cheat-sheet

| Act | Content | Time |
|---|---|---|
| 0 | Title & principle | 0:30 |
| 1 | Architecture & principle | 2:00 |
| 2 | One-command Docker | 1:00 |
| 3 | Request end-to-end + viz | 2:00 |
| 4 | Circuit breaker demo | 2:30 |
| 5 | K8s self-healing demo | 2:00 |
| 6 | Wrap-up | 1:00 |
| — | **Total** | **~11:00** |

---

## Command appendix (copy-paste ready)

```bash
# Bring up / check
docker compose up --build -d
docker compose ps
curl http://localhost:8080/health

# Fire one request (shows REST + gRPC + DB write)
curl -X POST http://localhost:8080/requests \
  -H "Content-Type: application/json" \
  -d '{"employee_id":1,"software_id":1,"reason":"demo"}'

# Watch circuit state
curl http://localhost:8080/circuit-status

# Demos
./scripts/demo-circuit-breaker.sh
./scripts/demo-self-healing.sh

# Kubernetes
./scripts/k8s-deploy.sh
kubectl -n sap get pods -w
kubectl -n sap get pods -l app=access-service
kubectl -n sap delete pod <pod-name>

# Full smoke test (nice backup if a live demo misbehaves)
./scripts/smoke-test.sh

# Tear down
docker compose down -v
./scripts/k8s-teardown.sh
```

---

## If something breaks live (stay calm — these are the fixes)

- **502 from the gateway after restarting a service** → nginx cached the old IP.
  `docker compose restart nginx`. (Known, mentioned in the README troubleshooting.)
- **A service won't start** → the Floci `cloud-init` may still be provisioning DBs/
  queue. `docker compose logs cloud-init`; give it another 30s.
- **Circuit demo doesn't trip** → make sure you actually stopped the container
  (`docker ps` shouldn't list catalog-service) and fire a few more requests.
- **kubectl self-heal is slow/flaky** → switch to the pre-recorded capture; the
  rubric allows a recording.
- **Worst case** → run `./scripts/smoke-test.sh` to show every route passing, and
  walk the architecture diagram + report instead of the live cluster.

---

## What the examiner is scoring (keep these visible in your delivery)

Make sure each of these is *explicitly said or shown* — they map 1:1 to marks:

- [ ] Core principle stated clearly (Act 0/1)
- [ ] 4 services, each with own data store (Act 1)
- [ ] Communication styles justified — REST / gRPC / queue (Act 1/3)
- [ ] ≥2 architectural components shown — gateway, queue, breaker (Act 1/3/4)
- [ ] Dockerfiles + one-command Compose + registry tags (Act 2)
- [ ] Kubernetes manifests — Deployments, probes, config/secret, replicas (Act 5)
- [ ] Circuit breaker demo with threshold/timeout/reset stated (Act 4)
- [ ] Self-healing demo — delete pod, ReplicaSet restores (Act 5)
- [ ] ≥3 architecture decisions (reference the report §4 if asked)
- [ ] Report + README exist and are complete (mention at the end)
