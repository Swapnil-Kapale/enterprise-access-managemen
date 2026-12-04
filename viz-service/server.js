require('dotenv').config();
const express = require('express');
const path = require('path');
const { exec, spawn } = require('child_process');

const app = express();
app.use(express.json());

// Allow the Next.js frontend (any origin) to consume the SSE streams + scenario
// APIs directly from the browser. SSE cannot be proxied through Next.js rewrites
// without buffering, so the browser connects here cross-origin instead.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// ── SSE broadcast bus ─────────────────────────────────────────
const clients = new Set();

function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  clients.forEach(res => { try { res.write(msg); } catch {} });
}

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

// ── Ingest endpoint: services POST events here ────────────────
app.post('/api/ingest', (req, res) => {
  const event = { ...req.body, ts: Date.now() };
  const type = event.type;

  if (type === 'request') {
    broadcast('service-event', event);
    // also keep request log
    addLog(event.service, `${event.method} ${event.path} → ${event.status}${event.label ? ' [' + event.label + ']' : ''}`);
  } else if (type === 'call') {
    broadcast('call-event', event);
    addLog(event.from, `→ ${event.to} via ${event.protocol}: ${event.label}`);
  } else if (type === 'circuit') {
    broadcast('circuit', { state: event.state, ts: event.ts });
    addLog('access-service', `Circuit breaker: ${event.state.toUpperCase()}`);
  } else if (type === 'sqs') {
    broadcast('sqs-event', event);
    addLog(event.service, `SQS ${event.direction}: ${event.label}`);
  }

  res.sendStatus(204);
});

// ── Per-service log ring buffer (last 100 lines each) ─────────
const SERVICE_LOGS = {
  'catalog-service':      [],
  'access-service':       [],
  'employee-service':     [],
  'notification-service': [],
};

function addLog(service, line) {
  if (!SERVICE_LOGS[service]) return;
  const entry = { ts: new Date().toISOString(), line };
  SERVICE_LOGS[service].push(entry);
  if (SERVICE_LOGS[service].length > 100) SERVICE_LOGS[service].shift();
  broadcast('log', { service, entry });
}

// Stream Docker container logs on demand
app.get('/api/logs/:service', (req, res) => {
  const name = req.params.service;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();

  // Send buffered logs first
  if (SERVICE_LOGS[name]) {
    for (const e of SERVICE_LOGS[name]) {
      res.write(`data: ${JSON.stringify(e)}\n\n`);
    }
  }

  // Then tail live Docker logs
  const child = spawn('docker', ['logs', '-f', '--tail', '0', name]);
  const send = (chunk) => {
    const lines = chunk.toString().split('\n').filter(Boolean);
    for (const l of lines) {
      const entry = { ts: new Date().toISOString(), line: l };
      res.write(`data: ${JSON.stringify(entry)}\n\n`);
      addLog(name, l.slice(0, 200));
    }
  };
  child.stdout.on('data', send);
  child.stderr.on('data', send);
  child.on('error', () => {});

  req.on('close', () => { try { child.kill(); } catch {} });
});

// ── Health polling ────────────────────────────────────────────
const SERVICES = {
  'catalog-service':      'http://catalog-service:3001/health',
  'access-service':       'http://access-service:3002/health',
  'employee-service':     'http://employee-service:3003/health',
  'notification-service': 'http://notification-service:3004/health',
};

const serviceHealth = {};

async function checkHealth() {
  const result = {};
  await Promise.all(
    Object.entries(SERVICES).map(async ([name, url]) => {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
        const d = await r.json();
        result[name] = d.status === 'ok' ? 'ok' : 'error';
      } catch {
        result[name] = 'error';
      }
    })
  );
  // Detect state changes and add logs
  for (const [name, status] of Object.entries(result)) {
    if (serviceHealth[name] !== status) {
      addLog(name, `Health: ${status.toUpperCase()}`);
    }
    serviceHealth[name] = status;
  }
  broadcast('health', result);
  return result;
}

app.get('/api/health-all', async (req, res) => {
  const result = await checkHealth();
  res.json(result);
});

// ── Docker event stream (real-time container state) ───────────
function watchDockerEvents() {
  const child = spawn('docker', ['events', '--format', '{{json .}}',
    '--filter', 'type=container',
    '--filter', 'event=start',
    '--filter', 'event=stop',
    '--filter', 'event=die',
    '--filter', 'event=restart',
    '--filter', 'event=kill',
    '--filter', 'event=pause',
    '--filter', 'event=unpause',
  ]);

  child.stdout.on('data', (chunk) => {
    for (const line of chunk.toString().split('\n').filter(Boolean)) {
      try {
        const ev = JSON.parse(line);
        const container = ev.Actor?.Attributes?.name || ev.id?.slice(0, 12);
        const action = ev.Action;
        broadcast('docker-event', { container, action, ts: Date.now() });

        // Immediately trigger health check on container events
        const knownService = Object.keys(SERVICES).find(s => container === s);
        if (knownService) {
          addLog(knownService, `Docker: ${action.toUpperCase()}`);
          // Brief delay then re-check health
          setTimeout(checkHealth, 500);
          setTimeout(checkHealth, 2000);
        }
      } catch {}
    }
  });

  child.on('error', () => {});
  child.on('exit', () => {
    // Reconnect after 5s if docker events dies
    setTimeout(watchDockerEvents, 5000);
  });
}

// ── Circuit breaker polling ───────────────────────────────────
let lastCircuitState = null;

async function pollCircuit() {
  try {
    const r = await fetch('http://access-service:3002/circuit-status',
      { signal: AbortSignal.timeout(2000) });
    const data = await r.json();
    if (data.state !== lastCircuitState) {
      lastCircuitState = data.state;
      broadcast('circuit', { state: data.state });
    }
  } catch {}
}

// ── SQS queue depth ───────────────────────────────────────────
async function pollSQS() {
  try {
    const r = await fetch(
      'http://floci:4566/?Action=GetQueueAttributes' +
      '&QueueUrl=http%3A%2F%2Ffloci%3A4566%2F000000000000%2Faccess-decisions' +
      '&AttributeName.1=ApproximateNumberOfMessages',
      { signal: AbortSignal.timeout(2000) }
    );
    const txt = await r.text();
    const match = txt.match(/<Value>(\d+)<\/Value>/);
    const depth = match ? parseInt(match[1]) : 0;
    broadcast('sqs', { depth });
  } catch {}
}

// ── Metrics ───────────────────────────────────────────────────
async function pollMetrics() {
  try {
    const r = await fetch('http://access-service:3002/requests',
      { signal: AbortSignal.timeout(2000) });
    const data = await r.json();
    const total    = data.length;
    const approved = data.filter(d => d.status === 'approved').length;
    broadcast('metrics', { total, approved, failed: total - approved });
  } catch {}
}

// ── Scenario triggers ─────────────────────────────────────────
function run(cmd) {
  return new Promise((resolve, reject) => {
    exec(cmd, (err, stdout, stderr) => {
      if (err) reject(err); else resolve(stdout);
    });
  });
}

app.post('/api/scenario/normal', async (req, res) => {
  try {
    const r = await fetch('http://access-service:3002/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_id: 1, software_id: 1, reason: 'Live demo request' })
    });
    res.json(await r.json());
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/scenario/circuit-breaker', async (req, res) => {
  res.json({ started: true });
  broadcast('narration', { text: 'Stopping catalog-service to trigger circuit breaker...' });
  try {
    await run('docker stop catalog-service');
    broadcast('narration', { text: 'Sending requests — circuit will open after failures...' });
    for (let i = 0; i < 4; i++) {
      fetch('http://access-service:3002/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employee_id: 1, software_id: 1, reason: 'CB demo' })
      }).catch(() => {});
      await new Promise(r => setTimeout(r, 1200));
    }
    await new Promise(r => setTimeout(r, 4000));
    broadcast('narration', { text: 'Restarting catalog-service — circuit will heal...' });
    await run('docker start catalog-service');
    broadcast('narration', { text: 'Self-healed! Circuit breaker closed.' });
  } catch (e) {
    console.error('CB scenario error:', e.message);
  }
});

app.post('/api/scenario/self-heal', async (req, res) => {
  res.json({ started: true });
  broadcast('narration', { text: 'Sending load then restarting access-service...' });
  try {
    for (let i = 0; i < 5; i++) {
      fetch('http://access-service:3002/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employee_id: 2, software_id: 2, reason: 'Load' })
      }).catch(() => {});
      await new Promise(r => setTimeout(r, 300));
    }
    await run('docker restart access-service');
    broadcast('narration', { text: 'access-service restarted and healthy again.' });
  } catch (e) {
    console.error('Self-heal scenario error:', e.message);
  }
});

app.post('/api/scenario/load', async (req, res) => {
  res.json({ started: true });
  broadcast('narration', { text: 'Running load test — 10 access requests...' });
  const employees = [1, 2, 3, 4];
  const softwares = [1, 2, 3, 4, 5];
  for (let i = 0; i < 10; i++) {
    fetch('http://access-service:3002/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_id: employees[i % employees.length],
        software_id: softwares[i % softwares.length],
        reason: `Load test ${i + 1}`
      })
    }).catch(() => {});
    await new Promise(r => setTimeout(r, 150));
  }
  broadcast('narration', { text: 'Load test complete.' });
});

// ── Boot ──────────────────────────────────────────────────────
setInterval(checkHealth,  4000);
setInterval(pollCircuit,  3000);
setInterval(pollSQS,      3000);
setInterval(pollMetrics,  5000);
checkHealth();
watchDockerEvents();

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Viz Service running on http://localhost:${PORT}`));
