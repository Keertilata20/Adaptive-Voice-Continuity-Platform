'use strict';

const { Pool } = require('pg');

function createDatabase(options) {
  const connectionString = options && options.connectionString || process.env.DATABASE_URL;
  if (!connectionString) return null;
  return new Pool({
    connectionString,
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED !== 'false' } : undefined,
    max: Math.max(1, Number(process.env.PG_POOL_MAX) || 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });
}

module.exports = { createDatabase };
