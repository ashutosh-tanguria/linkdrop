const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const config = require('../config');

async function main() {
  if (!config.databaseUrl) {
    throw new Error('DATABASE_URL is required to initialize the schema.');
  }
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const pool = new Pool({ connectionString: config.databaseUrl, max: 1 });
  try {
    await pool.query(sql);
    console.log('Initialized linkdrop schema successfully.');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
