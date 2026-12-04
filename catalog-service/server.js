require('dotenv').config();
const fs = require('fs');
const express = require('express');
const mysql = require('mysql2/promise');

const app = express();
app.use(express.json());

// Fire-and-forget event to viz dashboard
function notifyViz(event) {
  fetch('http://viz-service:3000/api/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ service: 'catalog-service', ...event }),
    signal: AbortSignal.timeout(500)
  }).catch(() => {});
}

// Wait for Floci init to write cloud endpoints, then load them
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

let db;

async function initDB() {
  await waitForCloudEnv();
  db = await mysql.createConnection({
    host: process.env['catalog-db_HOST'] || process.env.DB_HOST || 'localhost',
    port: parseInt(process.env['catalog-db_PORT'] || process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || 'postgres',
    database: process.env.DB_NAME || 'catalog_db'
  });

  await db.execute(`
    CREATE TABLE IF NOT EXISTS software (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      description TEXT,
      category VARCHAR(50),
      version VARCHAR(20),
      requires_approval BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Seed sample enterprise software entries
  const [rows] = await db.execute('SELECT COUNT(*) as count FROM software');
  if (rows[0].count === 0) {
    const entries = [
      // ERP
      ['SAP S/4HANA', 'Next-generation intelligent ERP suite', 'ERP', '2023', true],
      ['SAP ECC', 'SAP ERP Central Component (legacy)', 'ERP', '6.0', true],
      ['SAP Business One', 'ERP for small and mid-sized enterprises', 'ERP', '10.0', true],
      ['SAP Business ByDesign', 'Cloud ERP for mid-market', 'ERP', '2024.1', true],
      ['Oracle ERP Cloud', 'Oracle cloud-based ERP suite', 'ERP', '24A', true],
      ['Microsoft Dynamics 365', 'Business applications suite by Microsoft', 'ERP', '9.0', true],
      // Analytics & BI
      ['SAP Analytics Cloud', 'Cloud analytics, planning and BI', 'Analytics', '2024.1', true],
      ['SAP BusinessObjects', 'Enterprise BI and reporting suite', 'Analytics', '4.3', true],
      ['SAP Lumira', 'Self-service data visualisation', 'Analytics', '2.9', false],
      ['SAP Crystal Reports', 'Report design and delivery tool', 'Analytics', '2020', false],
      ['Microsoft Power BI', 'Interactive data visualisation by Microsoft', 'Analytics', 'Nov 2024', false],
      ['Tableau', 'Visual analytics platform by Salesforce', 'Analytics', '2024.1', false],
      ['Qlik Sense', 'Associative analytics platform', 'Analytics', 'Nov 2024', false],
      ['MicroStrategy', 'Enterprise analytics and mobility', 'Analytics', '2024', true],
      ['Looker', 'Business intelligence platform by Google', 'Analytics', '24.0', true],
      // Platform & Integration
      ['SAP BTP', 'SAP Business Technology Platform', 'Platform', '2.0', true],
      ['SAP Integration Suite', 'Hybrid integration platform', 'Platform', '2024.3', true],
      ['SAP API Management', 'Full lifecycle API management', 'Platform', '2024.1', true],
      ['SAP Process Integration', 'On-premise middleware / PI', 'Platform', '7.5', true],
      ['SAP Data Intelligence', 'Data management and ML orchestration', 'Platform', '3.4', true],
      ['MuleSoft Anypoint', 'Integration platform as a service', 'Platform', '4.9', true],
      ['Dell Boomi', 'Cloud-native integration platform', 'Platform', '24.1', true],
      ['IBM App Connect', 'Enterprise integration and API management', 'Platform', '12.0', true],
      // HR & People
      ['SAP SuccessFactors', 'Human Experience Management suite', 'HR', '2024.1', true],
      ['SAP HCM', 'On-premise human capital management', 'HR', '6.0', true],
      ['Workday HCM', 'Cloud human capital management', 'HR', '2024R1', true],
      ['Oracle HCM Cloud', 'Human capital management by Oracle', 'HR', '24A', true],
      ['ADP Workforce Now', 'Payroll and HR management', 'HR', '2024', true],
      ['BambooHR', 'HR software for SMEs', 'HR', '2024', false],
      ['Cornerstone OnDemand', 'Talent management platform', 'HR', '24.1', true],
      // CRM & Sales
      ['SAP Sales Cloud', 'Intelligent CRM and sales automation', 'CRM', '2.0', true],
      ['SAP Service Cloud', 'Customer service management', 'CRM', '2.0', true],
      ['Salesforce CRM', 'World-leading CRM platform', 'CRM', 'Winter 25', true],
      ['Microsoft Dynamics CRM', 'Customer engagement by Microsoft', 'CRM', '9.0', true],
      ['HubSpot CRM', 'Inbound marketing and CRM', 'CRM', '2024', false],
      ['Zoho CRM', 'CRM for growing businesses', 'CRM', '2024', false],
      ['Pipedrive', 'Sales pipeline management', 'CRM', '2024', false],
      // Finance & Procurement
      ['SAP Ariba', 'Procurement and supply chain management', 'Finance', '2024', true],
      ['SAP Concur', 'Travel and expense management', 'Finance', '2024.3', false],
      ['SAP Treasury', 'Treasury and risk management', 'Finance', '2023', true],
      ['Coupa', 'Business spend management', 'Finance', '2024', true],
      ['Basware', 'Purchase-to-pay and e-invoicing', 'Finance', '24.0', true],
      ['Blackline', 'Financial close and accounting automation', 'Finance', '2024', true],
      ['Anaplan', 'Connected planning platform', 'Finance', '2024', true],
      ['Adaptive Insights', 'Cloud-based financial planning', 'Finance', '2024', true],
      // Supply Chain
      ['SAP Integrated Business Planning', 'Supply chain planning suite', 'Supply Chain', '2024.1', true],
      ['SAP Extended Warehouse Management', 'Advanced warehouse management', 'Supply Chain', '9.5', true],
      ['SAP Transportation Management', 'End-to-end logistics management', 'Supply Chain', '9.6', true],
      ['Blue Yonder', 'AI-driven supply chain platform', 'Supply Chain', '2024', true],
      ['Kinaxis RapidResponse', 'Supply chain management and planning', 'Supply Chain', '24.1', true],
      // Developer & DevOps Tools
      ['SAP Business Application Studio', 'Cloud-based IDE for SAP development', 'Developer Tools', '2024.1', false],
      ['SAP ABAP Development Tools', 'Eclipse-based ABAP development environment', 'Developer Tools', '3.39', false],
      ['GitHub Enterprise', 'Git repository hosting for enterprises', 'Developer Tools', '3.14', false],
      ['GitLab', 'DevSecOps platform', 'Developer Tools', '17.5', false],
      ['Bitbucket', 'Git solution by Atlassian', 'Developer Tools', '9.3', false],
      ['Jenkins', 'Open-source CI/CD automation server', 'Developer Tools', '2.479', false],
      ['Azure DevOps', 'DevOps services by Microsoft', 'Developer Tools', '2024', false],
      ['SonarQube', 'Code quality and security analysis', 'Developer Tools', '10.6', false],
      ['JFrog Artifactory', 'Universal artifact repository', 'Developer Tools', '7.90', true],
      ['Docker Desktop', 'Container development environment', 'Developer Tools', '4.35', false],
      ['Kubernetes Dashboard', 'Web UI for Kubernetes clusters', 'Developer Tools', '3.0', true],
      ['HashiCorp Vault', 'Secrets management platform', 'Developer Tools', '1.18', true],
      ['Terraform', 'Infrastructure-as-code tool', 'Developer Tools', '1.9', false],
      // Collaboration & Productivity
      ['Microsoft 365', 'Productivity suite by Microsoft', 'Productivity', '2024', false],
      ['Microsoft Teams', 'Team communication and collaboration', 'Productivity', '2024', false],
      ['Slack', 'Business messaging platform', 'Productivity', '2024', false],
      ['Zoom', 'Video conferencing platform', 'Productivity', '6.2', false],
      ['Confluence', 'Team wiki and knowledge base by Atlassian', 'Productivity', '9.1', false],
      ['SharePoint', 'Document management and collaboration', 'Productivity', '2024', false],
      ['Notion', 'All-in-one workspace for notes and projects', 'Productivity', '2024', false],
      ['Miro', 'Online collaborative whiteboard', 'Productivity', '2024', false],
      // Project & IT Service Management
      ['Jira Software', 'Agile project tracking by Atlassian', 'Project Management', '9.17', false],
      ['Jira Service Management', 'IT service management by Atlassian', 'Project Management', '5.17', true],
      ['ServiceNow', 'IT service management platform', 'Project Management', 'Washington', true],
      ['Monday.com', 'Work operating system', 'Project Management', '2024', false],
      ['Asana', 'Team task and project management', 'Project Management', '2024', false],
      ['Smartsheet', 'Collaborative work management', 'Project Management', '2024', false],
      ['Planview', 'Portfolio and work management', 'Project Management', '2024', true],
      // Security & Compliance
      ['SAP GRC', 'Governance, risk and compliance', 'Security', '12.0', true],
      ['CyberArk', 'Privileged access management', 'Security', '14.2', true],
      ['Okta', 'Identity and access management', 'Security', '2024', true],
      ['Microsoft Azure AD', 'Cloud identity and access management', 'Security', '2024', true],
      ['Splunk', 'Security information and event management', 'Security', '9.3', true],
      ['Qualys', 'Cloud-based IT security and compliance', 'Security', '2024', true],
      ['Tenable Nessus', 'Vulnerability assessment scanner', 'Security', '10.8', true],
      ['Palo Alto Prisma', 'Cloud-native security platform', 'Security', '2024', true],
      // Data & Database
      ['SAP HANA', 'In-memory database and application platform', 'Database', '2.0 SP08', true],
      ['SAP Data Services', 'Data integration and quality', 'Database', '4.3', true],
      ['Microsoft SQL Server', 'Relational database by Microsoft', 'Database', '2022', true],
      ['Oracle Database', 'Enterprise relational database', 'Database', '21c', true],
      ['PostgreSQL Enterprise', 'Enterprise open-source relational DB', 'Database', '17.0', true],
      ['MongoDB Atlas', 'Cloud-hosted NoSQL database', 'Database', '7.0', true],
      ['Snowflake', 'Cloud data warehouse platform', 'Database', '8.40', true],
      ['Databricks', 'Unified analytics and AI platform', 'Database', '14.3', true],
      // AI & Machine Learning
      ['SAP AI Core', 'AI and ML lifecycle management', 'AI/ML', '2.3', true],
      ['SAP AI Launchpad', 'UI for managing AI scenarios', 'AI/ML', '2.3', false],
      ['Microsoft Azure ML', 'Cloud ML platform by Microsoft', 'AI/ML', '2024', true],
      ['Google Vertex AI', 'Unified ML platform by Google', 'AI/ML', '2024', true],
      ['DataRobot', 'Automated machine learning platform', 'AI/ML', '10.2', true],
      ['Dataiku', 'Collaborative data science platform', 'AI/ML', '12.6', true],
    ];

    for (const [name, desc, cat, ver, approval] of entries) {
      await db.execute(
        'INSERT INTO software (name, description, category, version, requires_approval) VALUES (?, ?, ?, ?, ?)',
        [name, desc, cat, ver, approval]
      );
    }
    console.log(`Seeded catalog with ${entries.length} software entries`);
  }

  console.log('Catalog DB connected and ready');
}

// GET all software
app.get('/catalog', async (req, res) => {
  const [rows] = await db.execute('SELECT * FROM software');
  notifyViz({ type: 'request', method: 'GET', path: '/catalog', status: 200 });
  res.json(rows);
});

// GET one software by id
app.get('/catalog/:id', async (req, res) => {
  const [rows] = await db.execute('SELECT * FROM software WHERE id = ?', [req.params.id]);
  if (rows.length === 0) {
    notifyViz({ type: 'request', method: 'GET', path: `/catalog/${req.params.id}`, status: 404 });
    return res.status(404).json({ error: 'Software not found' });
  }
  notifyViz({ type: 'request', method: 'GET', path: `/catalog/${req.params.id}`, status: 200, label: rows[0].name });
  res.json(rows[0]);
});

// POST add new software
app.post('/catalog', async (req, res) => {
  const { name, description, category, version, requires_approval } = req.body;
  if (!name) return res.status(400).json({ error: 'name is required' });
  const [result] = await db.execute(
    'INSERT INTO software (name, description, category, version, requires_approval) VALUES (?, ?, ?, ?, ?)',
    [name, description, category, version, requires_approval ?? true]
  );
  const [rows] = await db.execute('SELECT * FROM software WHERE id = ?', [result.insertId]);
  notifyViz({ type: 'request', method: 'POST', path: '/catalog', status: 201, label: name });
  res.status(201).json(rows[0]);
});

// PUT update software
app.put('/catalog/:id', async (req, res) => {
  const { name, description, category, version, requires_approval } = req.body;
  const [result] = await db.execute(
    'UPDATE software SET name=?, description=?, category=?, version=?, requires_approval=? WHERE id=?',
    [name, description, category, version, requires_approval, req.params.id]
  );
  if (result.affectedRows === 0) return res.status(404).json({ error: 'Software not found' });
  const [rows] = await db.execute('SELECT * FROM software WHERE id = ?', [req.params.id]);
  notifyViz({ type: 'request', method: 'PUT', path: `/catalog/${req.params.id}`, status: 200 });
  res.json(rows[0]);
});

// DELETE software
app.delete('/catalog/:id', async (req, res) => {
  const [result] = await db.execute('DELETE FROM software WHERE id = ?', [req.params.id]);
  if (result.affectedRows === 0) return res.status(404).json({ error: 'Software not found' });
  notifyViz({ type: 'request', method: 'DELETE', path: `/catalog/${req.params.id}`, status: 200 });
  res.json({ message: 'Software removed from catalog' });
});

// Health check
app.get('/health', (req, res) => res.json({ status: 'ok', service: 'catalog-service' }));

const PORT = process.env.PORT || 3001;
initDB()
  .then(() => app.listen(PORT, () => console.log(`Catalog Service running on port ${PORT}`)))
  .catch(err => { console.error('Failed to start:', err); process.exit(1); });
