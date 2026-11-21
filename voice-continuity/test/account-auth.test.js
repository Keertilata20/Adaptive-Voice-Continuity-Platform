'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword, normalizeEmail, validatePassword, hashToken, createAccountAuth } = require('../server/account-auth');
const { migrate } = require('../server/migrate');

test('account password hashes use scrypt and do not retain the password', async () => {
  const password = 'correct horse battery staple';
  const encoded = await hashPassword(password);
  assert.match(encoded, /^scrypt\$16384\$8\$1\$/);
  assert.equal(encoded.includes(password), false);
  assert.equal(await verifyPassword(password, encoded), true);
  assert.equal(await verifyPassword('incorrect password', encoded), false);
  assert.equal(await verifyPassword(password, 'plaintext'), false);
});

test('account email and password validation are normalized and bounded', () => {
  assert.equal(normalizeEmail('  User.Name+test@Example.COM '), 'user.name+test@example.com');
  assert.throws(() => normalizeEmail('not-an-email'), /valid email/);
  assert.equal(validatePassword('123456789012'), '123456789012');
  assert.throws(() => validatePassword('short'), /12 and 128/);
  assert.throws(() => validatePassword('x'.repeat(129)), /12 and 128/);
  assert.equal(hashToken('opaque-token').length, 64);
});

test('database migrations are ordered, recorded once, and rolled back on failure', async () => {
  const applied = new Set();
  let transactions = 0, rollbacks = 0, failSql = false;
  const client = {
    async query(sql, values) {
      if (sql === 'SELECT 1 FROM schema_migrations WHERE version = $1') return { rowCount: applied.has(values[0]) ? 1 : 0, rows: [] };
      if (sql === 'BEGIN') { transactions += 1; return { rowCount: 0, rows: [] }; }
      if (sql === 'COMMIT') return { rowCount: 0, rows: [] };
      if (sql === 'ROLLBACK') { rollbacks += 1; return { rowCount: 0, rows: [] }; }
      if (sql.startsWith('INSERT INTO schema_migrations')) { applied.add(values[0]); return { rowCount: 1, rows: [] }; }
      if (failSql && sql.includes('CREATE TABLE users')) throw new Error('simulated SQL failure');
      return { rowCount: 0, rows: [] };
    }, release() {}
  };
  const pool = { async query() { return { rowCount: 0, rows: [] }; }, async connect() { return client; } };
  await migrate(pool);
  assert.ok(applied.size >= 2);
  assert.equal(transactions, applied.size);
  const appliedTransactions = transactions;
  await migrate(pool);
  assert.equal(transactions, appliedTransactions);

  const failedPool = {
    async query() { return { rowCount: 0, rows: [] }; },
    async connect() {
      const failureClient = Object.create(client);
      failureClient.query = async function (sql, values) {
        if (sql === 'SELECT 1 FROM schema_migrations WHERE version = $1') return { rowCount: 0, rows: [] };
        if (sql === 'ROLLBACK') { rollbacks += 1; return { rowCount: 0, rows: [] }; }
        if (sql.includes('CREATE TABLE users')) throw new Error('simulated SQL failure');
        return client.query(sql, values);
      };
      return failureClient;
    }
  };
  await assert.rejects(migrate(failedPool), /Migration 001-account-foundation.sql failed/);
  assert.equal(rollbacks, 1);
});

test('account migration defines indexed relational product records and ownership constraints', () => {
  const sql = require('node:fs').readFileSync(require('node:path').join(__dirname, '../server/migrations/001-account-foundation.sql'), 'utf8');
  for (const table of ['users', 'user_sessions', 'email_verification_tokens', 'password_reset_tokens', 'devices', 'conversations', 'conversation_participants', 'invitations', 'pairings', 'call_sessions', 'call_history', 'voice_messages']) {
    assert.match(sql, new RegExp('CREATE TABLE ' + table + '\\b'));
  }
  assert.match(sql, /CREATE UNIQUE INDEX users_email_lower_unique ON users \(lower\(email\)\)/);
  assert.match(sql, /REFERENCES users\(id\) ON DELETE CASCADE/);
  assert.match(sql, /CHECK \(user_a < user_b\)/);
  assert.match(sql, /id text PRIMARY KEY/);
  assert.doesNotMatch(sql, /CREATE TABLE schema_migrations/i, 'the migration runner owns the tracking table');
});

test('PostgreSQL-backed registration, verification, recovery and revocation', { skip: !process.env.AVCP_TEST_DATABASE_URL }, async () => {
  const { createDatabase } = require('../server/db');
  const pool = createDatabase({ connectionString: process.env.AVCP_TEST_DATABASE_URL });
  const sent = [];
  const mailer = {
    configured: true,
    async sendVerification(email, url) { sent.push({ kind: 'verify', email, url }); },
    async sendPasswordReset(email, url) { sent.push({ kind: 'reset', email, url }); },
  };
  const auth = createAccountAuth(pool, mailer, { env: { APP_BASE_URL: 'http://localhost:3000', NODE_ENV: 'test' } });
  const email = 'avcp-test-' + require('node:crypto').randomUUID() + '@example.test';
  const userIds = [];
  try {
    await migrate(pool);
    const registered = await auth.register({ email, password: 'first password 123', displayName: 'Test User' });
    userIds.push(registered.user.id);
    assert.equal(registered.user.displayName, 'Test User', 'registration persists and returns the submitted account name');
    assert.equal((await pool.query('SELECT display_name FROM users WHERE id=$1', [registered.user.id])).rows[0].display_name, 'Test User');
    assert.equal(registered.user.emailVerified, false);
    assert.equal(sent.at(-1).kind, 'verify');
    const verificationToken = new URL(sent.at(-1).url).searchParams.get('verify');
    await assert.rejects(auth.login({ email, password: 'first password 123' }), error => error.statusCode === 403);
    await assert.rejects(auth.register({ email, password: 'first password 123', displayName: 'Duplicate' }), error => error.statusCode === 409);
    const verified = await auth.verifyEmail(verificationToken);
    assert.equal(verified.user.emailVerified, true);
    assert.equal((await auth.sessionFromToken(verified.token)).id, registered.user.id);
    assert.equal((await auth.sessionFromRequest({ headers: { cookie: auth.cookie(verified.token, verified.expiresAt, true) } })).id, registered.user.id);
    assert.match(auth.cookie(verified.token, verified.expiresAt, true), /HttpOnly; SameSite=Strict;.*Secure/);
    await assert.rejects(auth.verifyEmail(verificationToken), error => error.statusCode === 400);
    await auth.requestPasswordReset(email);
    const resetToken = new URL(sent.at(-1).url).searchParams.get('reset');
    await auth.resetPassword(resetToken, 'second password 456');
    await assert.rejects(auth.resetPassword(resetToken, 'third password 789'), error => error.statusCode === 400);
    assert.equal(await auth.sessionFromToken(verified.token), null);
    await auth.requestPasswordReset(email);
    const expiredResetToken = new URL(sent.at(-1).url).searchParams.get('reset');
    await pool.query('UPDATE password_reset_tokens SET expires_at=now()-interval \'1 second\' WHERE token_hash=$1', [hashToken(expiredResetToken)]);
    await assert.rejects(auth.resetPassword(expiredResetToken, 'third password 789'), error => error.statusCode === 400);
    await assert.rejects(auth.login({ email, password: 'first password 123' }), error => error.statusCode === 401);
    const loggedIn = await auth.login({ email, password: 'second password 456' });
    assert.equal(loggedIn.user.id, registered.user.id);
    await auth.revokeSession(loggedIn.token);
    assert.equal(await auth.sessionFromToken(loggedIn.token), null);

    const expiringEmail = 'avcp-test-expired-' + require('node:crypto').randomUUID() + '@example.test';
    const expiring = await auth.register({ email: expiringEmail, password: 'another password 123', displayName: 'Expired Test' });
    userIds.push(expiring.user.id);
    const expiredVerificationToken = new URL(sent.at(-1).url).searchParams.get('verify');
    await pool.query('UPDATE email_verification_tokens SET expires_at=now()-interval \'1 second\' WHERE token_hash=$1', [hashToken(expiredVerificationToken)]);
    await assert.rejects(auth.verifyEmail(expiredVerificationToken), error => error.statusCode === 400);
  } finally {
    for (const userId of userIds) await pool.query('DELETE FROM users WHERE id=$1', [userId]);
    await pool.end();
  }
});
