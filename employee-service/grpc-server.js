require('dotenv').config();
const fs = require('fs');
const path = require('path');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const { Pool } = require('pg');

async function waitForCloudEnv() {
  const envFile = '/shared/db-endpoints.env';
  while (!fs.existsSync(envFile)) {
    console.log('gRPC server waiting for cloud endpoints...');
    await new Promise(r => setTimeout(r, 2000));
  }
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const idx = line.indexOf('=');
    if (idx > 0) process.env[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
}

async function start() {
  await waitForCloudEnv();

  const pool = new Pool({
    host: process.env['employee-db_HOST'] || process.env.DB_HOST,
    port: parseInt(process.env['employee-db_PORT'] || process.env.DB_PORT || 5432),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'postgres',
    database: process.env.DB_NAME || 'employee_db'
  });

  const packageDef = protoLoader.loadSync(
    path.join(__dirname, 'employee.proto'),
    { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true }
  );
  const proto = grpc.loadPackageDefinition(packageDef).employee;

  async function GetEmployee(call, callback) {
    try {
      const { rows } = await pool.query('SELECT * FROM employees WHERE id = $1', [call.request.id]);
      if (rows.length === 0) {
        return callback(null, { id: 0, name: '', email: '', department: '', role: '', found: false });
      }
      const r = rows[0];
      callback(null, { id: r.id, name: r.name, email: r.email, department: r.department, role: r.role, found: true });
    } catch (err) {
      callback(err);
    }
  }

  const server = new grpc.Server();
  server.addService(proto.EmployeeService.service, { GetEmployee });

  const GRPC_PORT = process.env.GRPC_PORT || 50051;
  server.bindAsync(
    `0.0.0.0:${GRPC_PORT}`,
    grpc.ServerCredentials.createInsecure(),
    (err, port) => {
      if (err) { console.error('gRPC bind error:', err); process.exit(1); }
      console.log(`Employee Service (gRPC) running on port ${port}`);
    }
  );
}

start().catch(err => { console.error(err); process.exit(1); });
