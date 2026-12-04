# Setup Guide — New Laptop

## Prerequisites

Install these before anything else:

1. **Docker Desktop** — https://www.docker.com/products/docker-desktop
   - After install: Docker Desktop → Settings → Kubernetes → tick **Enable Kubernetes** → Apply & Restart
2. **Git** (usually pre-installed on Mac)
3. That's it — everything else runs inside containers

---

## Step 1 — Copy the project

Transfer the `sap-access-management` folder to this laptop (USB / AirDrop / zip).

Place it anywhere, e.g. `~/Desktop/sap-access-management`.

---

## Step 2 — Configure environment

```bash
cd sap-access-management
cp .env.example .env
```

Open `.env` and set your Docker Hub username (needed only for Kubernetes):

```
DOCKER_HUB_USER=your-actual-dockerhub-username
MYSQL_ROOT_PASSWORD=root
POSTGRES_USER=postgres
POSTGRES_PASSWORD=postgres
```

---

## Step 3 — Start the full stack

```bash
docker compose up -d --build
```

This takes **3–5 minutes** on first run (downloads base images, builds all services).

After it finishes, restart nginx to fix DNS:

```bash
docker restart api-gateway
```

---

## Step 4 — Verify everything is running

```bash
docker compose ps
```

All services should show **healthy** or **running**:
- floci, cloud-init, catalog-service, employee-service, access-service
- notification-service, viz-service, api-gateway, frontend

Quick API checks:

```bash
curl http://localhost:8080/employees   # should return 4 employees
curl http://localhost:8080/catalog     # should return ~100 software items
curl http://localhost:3005             # frontend (open in browser)
```

---

## Step 5 — Set up browser notifications

1. Open **Chrome** and go to `http://localhost:3005`
2. Open a **second Chrome tab** also at `http://localhost:3005`
3. **Tab 1** — sign in as **Carol Singh** (Manager)
4. **Tab 2** — sign in as **Alice Kumar** (Employee)
5. Chrome will ask **"localhost wants to show notifications"** → click **Allow** on both tabs

Then go to:
**System Settings → Notifications → Google Chrome → Style: Alerts**

This keeps notifications on screen long enough to see during a demo.

---

## Step 6 — Test notifications work

```bash
# Should show {"count":2,"entries":[...manager...,...employee...]}
curl http://localhost:3005/api/push/subscribe
```

Then send a test push:

```bash
curl -s -X POST http://localhost:3005/api/push/send \
  -H "Content-Type: application/json" \
  -d '{"targetRole":"manager","title":"Test","body":"Hello Manager!","tag":"t1"}'
# Should show {"sent":1,"total":1} and a notification pops up
```

---

## Demo flow (for presentation)

### Setup (before screen sharing)
- Two Chrome tabs open side by side
- Tab 1: Carol Singh (Manager) — signed in
- Tab 2: Alice Kumar (Employee) — signed in
- Both tabs have notification permission granted

### Live demo sequence

**Show notification — employee to manager:**
1. Tab 2 (Employee): Catalog → pick any software → Submit Access Request
2. macOS banner appears on screen: **"Alice Kumar requested SAP S/4HANA"**

**Show notification — manager to employee:**
1. Tab 1 (Manager): Approval Queue → click the new request → Approve Access
2. Within 5 seconds, macOS banner appears: **"Your request for SAP S/4HANA was approved."**

**Show circuit breaker:**
```bash
docker compose stop catalog-service
# Submit a request in the UI — it still works (fallback)
curl http://localhost:8080/circuit-status   # shows breaker state
docker compose start catalog-service
```

**Show polyglot (Python service):**
```bash
curl http://localhost:8080/notifications    # returns JSON from Python/FastAPI
docker logs notification-service | tail -5  # shows Python uvicorn logs
```

**Show infra monitor:**
- Sign in as Admin (admin@sap.com / admin) → Infra Monitor in sidebar

---

## Kubernetes demo (optional)

Make sure Docker Desktop Kubernetes is enabled and running:

```bash
kubectl get nodes   # should show 1 node Ready
```

Deploy:

```bash
# First update your Docker Hub username in k8s manifests
sed -i '' "s/REPLACE_ME/YOUR_DOCKERHUB_USERNAME/g" k8s/10-catalog.yaml k8s/11-employee.yaml k8s/12-access.yaml k8s/13-notification.yaml

kubectl apply -f k8s/
kubectl get pods -n sap -w   # watch pods come up
```

Show self-healing:

```bash
kubectl delete pod -n sap -l app=catalog-service
kubectl get pods -n sap -w   # pod comes back automatically
```

---

## Troubleshooting

**Employees not showing on sign-in page:**
```bash
docker restart api-gateway
```
Always restart nginx after rebuilding any service — nginx caches container IPs.

**A service shows unhealthy:**
```bash
docker logs <service-name> --tail=30
docker compose restart <service-name>
```

**Port already in use:**
```bash
# Find and kill the process using the port
lsof -i :3005
kill <PID>
docker compose up -d frontend
```

**Notifications not appearing:**
- Check System Settings → Notifications → Google Chrome → must be ON, style Banners or Alerts
- Check Do Not Disturb / Focus mode is OFF (menu bar top-right)
- Hard reload both tabs: Cmd+Shift+R, sign in again, click Allow when prompted

**Start fresh (nuclear option):**
```bash
docker compose down -v   # stops everything and deletes volumes
docker compose up -d --build
docker restart api-gateway
```

---

## Login accounts

| Name | Email | Password | Role |
|---|---|---|---|
| Admin | admin@sap.com | admin | Admin |
| Carol Singh | carol.singh@sap.com | password | Manager |
| Alice Kumar | alice.kumar@sap.com | password | Employee |
| Bob Sharma | bob.sharma@sap.com | password | Employee |
| David Patel | david.patel@sap.com | password | Employee |
