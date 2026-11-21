'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createDatabase } = require('./db');

async function migrate(pool) {
  if (!pool) throw new Error('DATABASE_URL is required to run database migrations.');
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const directory = path.join(__dirname, 'migrations');
  const files = fs.readdirSync(directory).filter(name => /^\d+[-_].+\.sql$/.test(name)).sort();
  const lock = await pool.connect();
  try {
    await lock.query('SELECT pg_advisory_lock($1)', [742019260]);
    for (const file of files) {
      const exists = await lock.query('SELECT 1 FROM schema_migrations WHERE version = $1', [file]);
      if (exists.rowCount) continue;
      const sql = fs.readFileSync(path.join(directory, file), 'utf8');
      await lock.query('BEGIN');
      try {
        await lock.query(sql);
        await lock.query('INSERT INTO schema_migrations(version) VALUES ($1)', [file]);
        await lock.query('COMMIT');
      } catch (error) {
        await lock.query('ROLLBACK');
        throw new Error('Migration ' + file + ' failed: ' + error.message);
      }
      console.log('Applied database migration ' + file);
    }
  } finally {
    try { await lock.query('SELECT pg_advisory_unlock($1)', [742019260]); } finally { lock.release(); }
  }
}

if (require.main === module) {
  const pool = createDatabase();
  migrate(pool).then(() => pool.end()).catch(error => { console.error(error.message); if (pool) pool.end().finally(() => process.exitCode = 1); else process.exitCode = 1; });
}

module.exports = { migrate };
