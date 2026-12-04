import os
import json
import time
import asyncio
import logging
from datetime import datetime, date
from contextlib import asynccontextmanager

import httpx
import boto3
import psycopg2
import psycopg2.extras
from fastapi import FastAPI
from fastapi.responses import JSONResponse

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger("notification-service")

# ── Cloud env loader ──────────────────────────────────────────────────────────
def load_cloud_env():
    env_file = "/shared/db-endpoints.env"
    waited = 0
    while not os.path.exists(env_file):
        log.info("Waiting for cloud endpoints...")
        time.sleep(2)
        waited += 2
        if waited > 120:
            raise RuntimeError("Timed out waiting for cloud endpoints")
    with open(env_file) as f:
        for line in f:
            line = line.strip()
            if "=" in line:
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip())
    log.info("Cloud endpoints loaded.")

# ── DB ────────────────────────────────────────────────────────────────────────
conn = None

def get_db():
    global conn
    if conn is None or conn.closed:
        conn = psycopg2.connect(
            host=os.environ.get("notification-db_HOST") or os.environ.get("DB_HOST", "localhost"),
            port=int(os.environ.get("notification-db_PORT") or os.environ.get("DB_PORT", 5432)),
            user=os.environ.get("DB_USER", "postgres"),
            password=os.environ.get("DB_PASSWORD", "postgres"),
            dbname=os.environ.get("DB_NAME", "notification_db"),
        )
        conn.autocommit = True
    return conn

def init_db():
    db = get_db()
    with db.cursor() as cur:
        cur.execute("""
            CREATE TABLE IF NOT EXISTS notifications (
                id SERIAL PRIMARY KEY,
                request_id INT,
                employee_id INT,
                employee_name TEXT,
                employee_email TEXT,
                software_name TEXT,
                status TEXT,
                message TEXT,
                received_at TIMESTAMP DEFAULT NOW()
            )
        """)
    log.info("Notification DB ready.")

# ── SQS ───────────────────────────────────────────────────────────────────────
sqs_client = None
QUEUE_URL = None

def init_sqs():
    global sqs_client, QUEUE_URL
    sqs_client = boto3.client(
        "sqs",
        region_name=os.environ.get("AWS_REGION", "us-east-1"),
        endpoint_url=os.environ.get("SQS_ENDPOINT", "http://floci:4566"),
        aws_access_key_id="test",
        aws_secret_access_key="test",
    )
    QUEUE_URL = os.environ.get("SQS_QUEUE_URL")
    log.info(f"SQS ready, queue: {QUEUE_URL}")

# ── Viz notifier ──────────────────────────────────────────────────────────────
async def notify_viz(event: dict):
    try:
        async with httpx.AsyncClient(timeout=0.5) as client:
            await client.post(
                "http://viz-service:3000/api/ingest",
                json={"service": "notification-service", **event},
            )
    except Exception:
        pass

# ── SQS poller ────────────────────────────────────────────────────────────────
async def poll_queue():
    if not QUEUE_URL or not sqs_client:
        return
    try:
        resp = sqs_client.receive_message(
            QueueUrl=QUEUE_URL,
            MaxNumberOfMessages=10,
            WaitTimeSeconds=1,
        )
        messages = resp.get("Messages", [])
        for msg in messages:
            data = json.loads(msg["Body"])
            db = get_db()
            with db.cursor() as cur:
                cur.execute(
                    """INSERT INTO notifications
                       (request_id, employee_id, employee_name, employee_email, software_name, status, message)
                       VALUES (%s, %s, %s, %s, %s, %s, %s)""",
                    (
                        data.get("request_id"),
                        data.get("employee_id"),
                        data.get("employee_name"),
                        data.get("employee_email"),
                        data.get("software_name"),
                        data.get("status"),
                        f"Your request for {data.get('software_name')} has been {data.get('status')}.",
                    ),
                )
            log.info(f"[Notification] {data.get('employee_name')} → {data.get('software_name')} → {data.get('status')}")
            await notify_viz({
                "type": "sqs",
                "direction": "consume",
                "queue": "access-decisions",
                "label": f"{data.get('employee_name')} → {data.get('software_name')} → {data.get('status')}",
            })
            sqs_client.delete_message(QueueUrl=QUEUE_URL, ReceiptHandle=msg["ReceiptHandle"])
    except Exception as e:
        log.error(f"Poll error: {e}")

async def poll_loop():
    interval = int(os.environ.get("POLL_INTERVAL_MS", 3000)) / 1000
    while True:
        await poll_queue()
        await asyncio.sleep(interval)

# ── App lifecycle ─────────────────────────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    load_cloud_env()
    init_db()
    init_sqs()
    asyncio.create_task(poll_loop())
    yield

app = FastAPI(title="notification-service", lifespan=lifespan)

# ── Routes ────────────────────────────────────────────────────────────────────
@app.get("/health")
def health():
    return {"status": "ok", "service": "notification-service", "runtime": "Python/FastAPI"}

def serialize_row(row: dict) -> dict:
    return {k: v.isoformat() if isinstance(v, (datetime, date)) else v for k, v in row.items()}

@app.get("/notifications")
def get_all_notifications():
    db = get_db()
    with db.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute("SELECT * FROM notifications ORDER BY received_at DESC")
        rows = cur.fetchall()
    asyncio.get_event_loop().create_task(
        notify_viz({"type": "request", "method": "GET", "path": "/notifications", "status": 200})
    )
    return JSONResponse([serialize_row(dict(r)) for r in rows])

@app.get("/notifications/{employee_id}")
def get_notifications_by_employee(employee_id: int):
    db = get_db()
    with db.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(
            "SELECT * FROM notifications WHERE employee_id = %s ORDER BY received_at DESC",
            (employee_id,),
        )
        rows = cur.fetchall()
    return JSONResponse([serialize_row(dict(r)) for r in rows])
