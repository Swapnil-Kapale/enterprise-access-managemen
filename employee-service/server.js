require('dotenv').config();
const fs = require('fs');
const express = require('express');
const { Pool } = require('pg');

const app = express();
app.use(express.json());

function notifyViz(event) {
  fetch('http://viz-service:3000/api/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ service: 'employee-service', ...event }),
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

let pool;

async function initDB() {
  await waitForCloudEnv();
  pool = new Pool({
    host: process.env['employee-db_HOST'] || process.env.DB_HOST,
    port: parseInt(process.env['employee-db_PORT'] || process.env.DB_PORT || 5432),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'postgres',
    database: process.env.DB_NAME || 'employee_db'
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS employees (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      department TEXT,
      role TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  const { rows } = await pool.query('SELECT COUNT(*) as count FROM employees');
  if (parseInt(rows[0].count) === 0) {
    await pool.query(`
      INSERT INTO employees (name, email, department, role) VALUES
      ('Alice Kumar',  'alice.kumar@sap.com',  'Engineering', 'Developer'),
      ('Bob Sharma',   'bob.sharma@sap.com',   'Analytics',   'Analyst'),
      ('Carol Singh',  'carol.singh@sap.com',  'HR',          'Manager'),
      ('David Patel',  'david.patel@sap.com',  'Finance',     'Consultant')
    `);
    console.log('Seeded employees');
  }
  console.log('Employee DB ready');
  return pool;
}

app.get('/employees', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM employees');
  notifyViz({ type: 'request', method: 'GET', path: '/employees', status: 200 });
  res.json(rows);
});

app.get('/employees/:id', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM employees WHERE id = $1', [req.params.id]);
  if (rows.length === 0) {
    notifyViz({ type: 'request', method: 'GET', path: `/employees/${req.params.id}`, status: 404 });
    return res.status(404).json({ error: 'Employee not found' });
  }
  notifyViz({ type: 'request', method: 'GET', path: `/employees/${req.params.id}`, status: 200, label: rows[0].name });
  res.json(rows[0]);
});

app.post('/employees', async (req, res) => {
  const { name, email, department, role } = req.body;
  if (!name || !email) return res.status(400).json({ error: 'name and email are required' });
  const { rows } = await pool.query(
    'INSERT INTO employees (name, email, department, role) VALUES ($1, $2, $3, $4) RETURNING *',
    [name, email, department, role]
  );
  notifyViz({ type: 'request', method: 'POST', path: '/employees', status: 201, label: name });
  res.status(201).json(rows[0]);
});

app.get('/health', (req, res) => res.json({ status: 'ok', service: 'employee-service' }));

const PORT = process.env.PORT || 3003;
initDB()
  .then(() => app.listen(PORT, () => console.log(`Employee Service (REST) running on port ${PORT}`)))
  .catch(err => { console.error('Failed to start:', err); process.exit(1); });
