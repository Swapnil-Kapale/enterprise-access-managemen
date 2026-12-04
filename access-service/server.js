require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Pool } = require('pg');
const axios = require('axios');
const CircuitBreaker = require('opossum');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');

const app = express();
app.use(express.json());

function notifyViz(event) {
  fetch('http://viz-service:3000/api/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ service: 'access-service', ...event }),
    signal: AbortSignal.timeout(500)
  }).catch(() => {});
}

async function waitForCloudEnv() {
  const envFile = '/shared/db-endpoints.env';
  while (!fs.existsSync(envFile)) {
    console.log('Waiting for cloud endpoints...');
    await new Promise(r => setTimeout(r, 2000));
  }
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const idx = line.indexOf('=');
    if (idx > 0) process.env[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  console.log('Cloud endpoints loaded.');
}

// --- PostgreSQL setup (pool created after cloud env loaded) ---
let pool;

async function initDB() {
  await waitForCloudEnv();
  pool = new Pool({
    host: process.env['access-db_HOST'] || process.env.DB_HOST,
    port: parseInt(process.env['access-db_PORT'] || process.env.DB_PORT || 5432),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'postgres',
    database: process.env.DB_NAME || 'access_db'
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS access_requests (
      id SERIAL PRIMARY KEY,
      employee_id INT NOT NULL,
      software_id INT NOT NULL,
      status VARCHAR(20) DEFAULT 'pending',
      reason TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  console.log('Access DB connected and ready');
}

// --- gRPC client for Employee Service ---
const packageDef = protoLoader.loadSync(
  path.join(__dirname, 'employee.proto'),
  { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true }
);
const proto = grpc.loadPackageDefinition(packageDef).employee;
const employeeClient = new proto.EmployeeService(
  `${process.env.EMPLOYEE_GRPC_HOST || 'localhost'}:${process.env.EMPLOYEE_GRPC_PORT || 50051}`,
  grpc.credentials.createInsecure()
);

function getEmployeeViaGRPC(employeeId) {
  return new Promise((resolve, reject) => {
    employeeClient.GetEmployee({ id: employeeId }, (err, response) => {
      if (err) return reject(err);
      resolve(response);
    });
  });
}

// --- SQS client pointing at Floci ---
const sqs = new SQSClient({
  region: process.env.AWS_REGION || 'us-east-1',
  endpoint: process.env.SQS_ENDPOINT || 'http://localhost:4566',
  credentials: { accessKeyId: 'test', secretAccessKey: 'test' }
});

async function publishDecision(payload) {
  await sqs.send(new SendMessageCommand({
    QueueUrl: process.env.SQS_QUEUE_URL || 'http://localhost:4566/000000000000/access-decisions',
    MessageBody: JSON.stringify(payload)
  }));
}

// --- Circuit breaker wrapping the Catalog Service REST call ---
async function checkCatalog(softwareId) {
  const url = `${process.env.CATALOG_SERVICE_URL || 'http://localhost:3001'}/catalog/${softwareId}`;
  const response = await axios.get(url, { timeout: 3000 });
  return response.data;
}

const catalogBreaker = new CircuitBreaker(checkCatalog, {
  timeout: 3000,
  errorThresholdPercentage: 50,
  resetTimeout: 10000
});

catalogBreaker.fallback(() => null); // null = catalog unavailable

catalogBreaker.on('open', () => {
  console.warn('[CircuitBreaker] OPEN — Catalog Service is down');
  notifyViz({ type: 'circuit', state: 'open' });
});
catalogBreaker.on('close', () => {
  console.log('[CircuitBreaker] CLOSED — Catalog Service recovered');
  notifyViz({ type: 'circuit', state: 'closed' });
});
catalogBreaker.on('halfOpen', () => {
  console.log('[CircuitBreaker] HALF-OPEN — testing Catalog Service');
  notifyViz({ type: 'circuit', state: 'half-open' });
});

// --- Routes ---

// POST submit access request
app.post('/requests', async (req, res) => {
  const { employee_id, software_id, reason } = req.body;
  if (!employee_id || !software_id) {
    return res.status(400).json({ error: 'employee_id and software_id are required' });
  }

  notifyViz({ type: 'request', method: 'POST', path: '/requests', status: 'processing', label: `emp:${employee_id} → sw:${software_id}` });

  // Step 1: Check catalog via circuit breaker (REST)
  notifyViz({ type: 'call', from: 'access-service', to: 'catalog-service', protocol: 'REST', label: `GET /catalog/${software_id}` });
  const software = await catalogBreaker.fire(software_id);
  if (!software) {
    notifyViz({ type: 'request', method: 'POST', path: '/requests', status: 503, label: 'circuit open' });
    return res.status(503).json({
      error: 'Catalog Service unavailable. Please try again later.',
      circuit_breaker: 'open'
    });
  }

  // Step 2: Get employee via gRPC
  notifyViz({ type: 'call', from: 'access-service', to: 'employee-service', protocol: 'gRPC', label: `GetEmployee(${employee_id})` });
  let employee;
  try {
    employee = await getEmployeeViaGRPC(employee_id);
  } catch (err) {
    notifyViz({ type: 'request', method: 'POST', path: '/requests', status: 503, label: 'gRPC failed' });
    return res.status(503).json({ error: 'Employee Service unavailable', detail: err.message });
  }

  if (!employee.found) {
    return res.status(404).json({ error: `Employee ${employee_id} not found` });
  }

  // Step 3: Save as pending — manager will approve/reject via PATCH /requests/:id/status
  const status = 'pending';

  // Step 4: Persist the request
  const result = await pool.query(
    'INSERT INTO access_requests (employee_id, software_id, status, reason) VALUES ($1, $2, $3, $4) RETURNING *',
    [employee_id, software_id, status, reason]
  );
  const request = result.rows[0];

  notifyViz({ type: 'request', method: 'POST', path: '/requests', status: 201, label: `${employee.name} → ${software.name} [pending]` });
  res.status(201).json({ request, employee: employee.name, software: software.name });
});

// GET all requests
app.get('/requests', async (req, res) => {
  const result = await pool.query('SELECT * FROM access_requests ORDER BY created_at DESC');
  notifyViz({ type: 'request', method: 'GET', path: '/requests', status: 200 });
  res.json(result.rows);
});

// GET one request
app.get('/requests/:id', async (req, res) => {
  const result = await pool.query('SELECT * FROM access_requests WHERE id = $1', [req.params.id]);
  if (result.rows.length === 0) return res.status(404).json({ error: 'Request not found' });
  res.json(result.rows[0]);
});

// PATCH update request status (manager approve/reject)
app.patch('/requests/:id/status', async (req, res) => {
  const { status } = req.body;
  if (!['approved', 'rejected'].includes(status)) {
    return res.status(400).json({ error: 'status must be approved or rejected' });
  }
  const result = await pool.query(
    'UPDATE access_requests SET status=$1 WHERE id=$2 RETURNING *',
    [status, req.params.id]
  );
  if (result.rows.length === 0) return res.status(404).json({ error: 'Request not found' });
  const row = result.rows[0];

  // Publish decision to SQS — resolve real employee/software names for notification
  const publishWithNames = async () => {
    let employeeName = `employee_${row.employee_id}`;
    let employeeEmail = '';
    let softwareName = `software_${row.software_id}`;
    try {
      const emp = await getEmployeeViaGRPC(row.employee_id);
      if (emp.found) { employeeName = emp.name; employeeEmail = emp.email; }
    } catch {}
    try {
      const sw = await catalogBreaker.fire(row.software_id);
      if (sw) softwareName = sw.name;
    } catch {}
    await publishDecision({
      request_id: row.id,
      employee_id: row.employee_id,
      employee_name: employeeName,
      employee_email: employeeEmail,
      software_name: softwareName,
      status,
      timestamp: new Date().toISOString()
    });
    notifyViz({ type: 'sqs', direction: 'publish', queue: 'access-decisions', label: `request #${row.id} → ${status}` });
  };
  publishWithNames().catch(err => console.error('SQS publish failed:', err.message));

  notifyViz({ type: 'request', method: 'PATCH', path: `/requests/${req.params.id}/status`, status: 200, label: status });
  res.json(row);
});

// Circuit breaker status (useful for demo)
app.get('/circuit-status', (req, res) => {
  res.json({
    state: catalogBreaker.opened ? 'open' : catalogBreaker.halfOpen ? 'half-open' : 'closed',
    stats: catalogBreaker.stats
  });
});

// Health check
app.get('/health', (req, res) => res.json({ status: 'ok', service: 'access-service' }));

const PORT = process.env.PORT || 3002;
initDB()
  .then(() => app.listen(PORT, () => console.log(`Access Service running on port ${PORT}`)))
  .catch(err => { console.error('Failed to start:', err); process.exit(1); });
