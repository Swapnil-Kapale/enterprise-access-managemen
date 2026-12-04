// Reads /shared/db-endpoints.env written by floci-init and sets process.env vars
const fs = require('fs');

function loadCloudEndpoints() {
  const envFile = '/shared/db-endpoints.env';
  if (!fs.existsSync(envFile)) return;
  const lines = fs.readFileSync(envFile, 'utf8').split('\n');
  for (const line of lines) {
    const [key, ...rest] = line.split('=');
    if (key && rest.length) process.env[key.trim()] = rest.join('=').trim();
  }
}

module.exports = { loadCloudEndpoints };
