'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const enabled = !!(process.env.AVCP_TEST_DATABASE_URL && process.env.AVCP_MAILPIT_URL);

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', error => error ? reject(error) : resolve()));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

function startServer(port, directory) {
  const baseUrl = 'http://localhost:' + port;
  const child = spawn(process.execPath, ['server/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(port), DATABASE_URL: process.env.AVCP_TEST_DATABASE_URL,
      APP_BASE_URL: baseUrl, SMTP_HOST: process.env.AVCP_TEST_SMTP_HOST || '127.0.0.1',
      SMTP_PORT: process.env.AVCP_TEST_SMTP_PORT || '1025', SMTP_SECURE: 'false',
      MAIL_FROM: 'AVCP Local <no-reply@localhost>', AVCP_ALLOW_GUEST_IDENTITIES: 'true',
      AVCP_DATA_FILE: path.join(directory, 'product-data.json'), AVCP_VOICE_DIR: path.join(directory, 'voice'),
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  return { child, baseUrl, getOutput: () => output };
}

async function waitForServer(server) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null) throw new Error('AVCP test server exited: ' + server.getOutput());
    try {
      const response = await fetch(server.baseUrl + '/api/auth/session');
      if (response.ok) return;
    } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('AVCP test server did not become ready: ' + server.getOutput());
}

async function stopServer(server) {
  if (!server || server.child.exitCode !== null) return;
  const exited = once(server.child, 'exit');
  server.child.kill();
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))]);
  if (server.child.exitCode === null) server.child.kill('SIGKILL');
}

function cookieFrom(response) {
  const header = response.headers.get('set-cookie');
  return header ? header.split(';', 1)[0] : null;
}

async function api(server, route, options = {}) {
  const headers = Object.assign({}, options.headers || {});
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.body !== undefined && !Buffer.isBuffer(options.body)) headers['Content-Type'] = 'application/json';
  const response = await fetch(server.baseUrl + route, {
    method: options.method || 'GET', headers,
    body: options.body === undefined ? undefined : Buffer.isBuffer(options.body) ? options.body : JSON.stringify(options.body),
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch (_) { body = text; }
  return { status: response.status, body, cookie: cookieFrom(response), headers: response.headers };
}

async function mailToken(mailpitUrl, email, subject, parameter) {
  const root = mailpitUrl.replace(/\/$/, '');
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const listing = await fetch(root + '/api/v1/messages?limit=100').then(response => response.json());
    const item = (listing.messages || []).find(message => message.Subject === subject &&
      (message.To || []).some(address => String(address.Address || '').toLowerCase() === email.toLowerCase()));
    if (item) {
      const detail = await fetch(root + '/api/v1/message/' + encodeURIComponent(item.ID)).then(response => response.json());
      const urlText = String(detail.Text || '').match(/https?:\/\/[^\s<>"']+/);
      if (urlText) {
        const token = new URL(urlText[0]).searchParams.get(parameter);
        if (token) return { token, messageId: item.ID };
      }
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('Mailpit did not receive a usable "' + subject + '" email for ' + email + '.');
}

test('live PostgreSQL + Mailpit account lifecycle, restart persistence, and ownership boundaries', { skip: !enabled }, async t => {
  const { createDatabase } = require('../server/db');
  const { migrate } = require('../server/migrate');
  const pool = createDatabase({ connectionString: process.env.AVCP_TEST_DATABASE_URL });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'avcp-live-auth-'));
  const userIds = [];
  let server;
  try {
    await migrate(pool);
    const migrationRows = await pool.query('SELECT version FROM schema_migrations ORDER BY version');
    assert.ok(migrationRows.rowCount >= 1, 'the schema migration must be recorded');
    await migrate(pool);
    assert.equal((await pool.query('SELECT version FROM schema_migrations ORDER BY version')).rowCount, migrationRows.rowCount,
      'rerunning migrations must not apply duplicates');

    const port = await freePort();
    server = startServer(port, directory);
    await waitForServer(server);
    const root = process.env.AVCP_MAILPIT_URL;
    const unique = require('node:crypto').randomUUID().replace(/-/g, '');
    const emailA = 'avcp-live-a-' + unique + '@example.test';
    const emailB = 'avcp-live-b-' + unique + '@example.test';
    const emailC = 'avcp-live-c-' + unique + '@example.test';
    const passwordA = 'AVCP-local-first-password-123';
    const passwordB = 'AVCP-local-second-password-123';
    const passwordC = 'AVCP-local-third-password-123';

    const registrationA = await api(server, '/api/auth/register', { method: 'POST', body: { email: emailA, password: passwordA, displayName: 'Account A' } });
    assert.equal(registrationA.status, 201);
    assert.equal(registrationA.body.user.emailVerified, false);
    userIds.push(registrationA.body.user.id);
    assert.equal((await api(server, '/api/call-history')).status, 401, 'an unverified browser has no protected product session');
    assert.equal((await api(server, '/api/invitations', { method: 'POST', body: {} })).status, 401);
    assert.equal((await api(server, '/api/auth/login', { method: 'POST', body: { email: emailA, password: passwordA } })).status, 403,
      'an unverified account cannot sign in');

    const verificationA = await mailToken(root, emailA, 'Verify your AVCP email', 'verify');
    const verifiedA = await api(server, '/api/auth/verify', { method: 'POST', body: { token: verificationA.token } });
    assert.equal(verifiedA.status, 200);
    assert.ok(verifiedA.cookie, 'verification must issue a browser session');
    assert.match(verifiedA.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    const sessionCookieA = verifiedA.cookie;
    const accountSessionA = await api(server, '/api/auth/session', { cookie: sessionCookieA });
    assert.equal(accountSessionA.body.user.id, registrationA.body.user.id);
    assert.equal(accountSessionA.body.user.emailVerified, true);

    await stopServer(server);
    server = startServer(port, directory);
    await waitForServer(server);
    const restoredSession = await api(server, '/api/auth/session', { cookie: sessionCookieA });
    assert.equal(restoredSession.body.user.id, registrationA.body.user.id,
      'the database-backed session must survive a Node server restart');
    const loginA = await api(server, '/api/auth/login', { method: 'POST', body: { email: emailA, password: passwordA } });
    assert.equal(loginA.status, 200);
    assert.equal(loginA.body.user.id, registrationA.body.user.id);
    assert.equal((await api(server, '/api/auth/login', { method: 'POST', body: { email: emailA, password: 'wrong password value' } })).status, 401);

    assert.equal((await api(server, '/api/auth/forgot-password', { method: 'POST', body: { email: emailA } })).status, 202);
    const resetA = await mailToken(root, emailA, 'Reset your AVCP password', 'reset');
    const resetResponse = await api(server, '/api/auth/reset-password', { method: 'POST', body: { token: resetA.token, password: passwordB } });
    assert.equal(resetResponse.status, 200);
    assert.equal((await api(server, '/api/auth/session', { cookie: sessionCookieA })).body.user, null,
      'password reset must revoke existing sessions');
    assert.equal((await api(server, '/api/auth/login', { method: 'POST', body: { email: emailA, password: passwordA } })).status, 401);
    const newLoginA = await api(server, '/api/auth/login', { method: 'POST', body: { email: emailA, password: passwordB } });
    assert.equal(newLoginA.status, 200);
    assert.equal(newLoginA.body.user.id, registrationA.body.user.id);
    assert.equal((await api(server, '/api/auth/logout', { method: 'POST', cookie: newLoginA.cookie })).status, 200);
    assert.equal((await api(server, '/api/auth/session', { cookie: newLoginA.cookie })).body.user, null,
      'logout must revoke the session server-side');

    const ownerLogin = await api(server, '/api/auth/login', { method: 'POST', body: { email: emailA, password: passwordB } });
    assert.equal(ownerLogin.status, 200);
    const accountA = { user: registrationA.body.user, cookie: ownerLogin.cookie };
    async function createVerifiedAccount(email, password, displayName) {
      const registration = await api(server, '/api/auth/register', { method: 'POST', body: { email, password, displayName } });
      assert.equal(registration.status, 201);
      userIds.push(registration.body.user.id);
      const mail = await mailToken(root, email, 'Verify your AVCP email', 'verify');
      const verification = await api(server, '/api/auth/verify', { method: 'POST', body: { token: mail.token } });
      assert.equal(verification.status, 200);
      return { user: registration.body.user, cookie: verification.cookie };
    }
    const accountB = await createVerifiedAccount(emailB, passwordC, 'Account B');
    const accountC = await createVerifiedAccount(emailC, 'AVCP-local-fourth-password-123', 'Account C');
    assert.equal((await api(server, '/api/me', { cookie: accountA.cookie })).body.user.id, accountA.user.id);
    assert.equal((await api(server, '/api/me', { cookie: accountB.cookie })).body.user.id, accountB.user.id);
    assert.equal((await api(server, '/api/me', { cookie: accountC.cookie })).body.user.id, accountC.user.id);

    const invitation = await api(server, '/api/invitations', { method: 'POST', cookie: accountA.cookie, body: {} });
    assert.equal(invitation.status, 201);
    const paired = await api(server, '/api/pair', { method: 'POST', cookie: accountB.cookie, body: { code: invitation.body.code } });
    assert.equal(paired.status, 200);
    const conversationId = paired.body.contacts[0].conversationId;
    assert.ok(conversationId);
    const messageId = 'live-auth-' + unique;
    const audio = Buffer.from('local test voice bytes');
    const upload = await api(server, '/api/conversations/' + conversationId + '/voice', {
      method: 'POST', cookie: accountB.cookie, body: audio,
      headers: {
        'Content-Type': 'audio/webm', 'X-AVCP-Message-ID': messageId,
        'X-AVCP-Seq': '1', 'X-AVCP-Duration-Ms': '900',
        'X-AVCP-Created-At': String(Date.now()), 'X-AVCP-Mime-Type': 'audio/webm',
      },
    });
    assert.equal(upload.status, 201);
    assert.equal(upload.body.message.recipientId, accountA.user.id);
    assert.equal((await api(server, '/api/voice/inbox', { cookie: accountA.cookie })).body.messages.some(message => message.id === messageId), true);
    assert.equal((await api(server, '/api/voice/messages/' + messageId + '/audio', { cookie: accountC.cookie })).status, 404,
      'a third account cannot retrieve another conversation’s voice audio');
    const unpairedUpload = await api(server, '/api/conversations/' + conversationId + '/voice', {
      method: 'POST', cookie: accountC.cookie, body: audio,
      headers: { 'Content-Type': 'audio/webm', 'X-AVCP-Message-ID': messageId + '-c', 'X-AVCP-Seq': '1',
        'X-AVCP-Duration-Ms': '900', 'X-AVCP-Created-At': String(Date.now()), 'X-AVCP-Mime-Type': 'audio/webm' },
    });
    assert.equal(unpairedUpload.status, 403, 'an unpaired account cannot post into another conversation');

    await api(server, '/api/voice/messages/' + messageId, { method: 'DELETE', cookie: accountB.cookie });
    t.diagnostic('Mailpit delivered verification and reset links; PostgreSQL sessions survived restart; API authorization isolated paired voice data.');
  } finally {
    await stopServer(server);
    if (userIds.length) {
      const testConversations = await pool.query(`SELECT DISTINCT conversation_id FROM product_conversation_participants
        WHERE identity_id IN (SELECT id FROM product_identities WHERE account_user_id=ANY($1::uuid[]))`, [userIds]);
      const conversationIds = testConversations.rows.map(row => row.conversation_id);
      await pool.query(`DELETE FROM product_voice_messages WHERE sender_id IN (SELECT id FROM product_identities WHERE account_user_id=ANY($1::uuid[])) OR recipient_id IN (SELECT id FROM product_identities WHERE account_user_id=ANY($1::uuid[]))`, [userIds]);
      await pool.query(`DELETE FROM product_call_history WHERE caller_id IN (SELECT id FROM product_identities WHERE account_user_id=ANY($1::uuid[])) OR recipient_id IN (SELECT id FROM product_identities WHERE account_user_id=ANY($1::uuid[]))`, [userIds]);
      await pool.query(`DELETE FROM product_invitations WHERE owner_id IN (SELECT id FROM product_identities WHERE account_user_id=ANY($1::uuid[]))`, [userIds]);
      await pool.query(`DELETE FROM product_pairings WHERE identity_a IN (SELECT id FROM product_identities WHERE account_user_id=ANY($1::uuid[])) OR identity_b IN (SELECT id FROM product_identities WHERE account_user_id=ANY($1::uuid[]))`, [userIds]);
      await pool.query(`DELETE FROM product_conversation_participants WHERE identity_id IN (SELECT id FROM product_identities WHERE account_user_id=ANY($1::uuid[]))`, [userIds]);
      if (conversationIds.length) await pool.query('DELETE FROM product_conversations WHERE id=ANY($1::text[])', [conversationIds]);
      await pool.query('DELETE FROM product_identities WHERE account_user_id=ANY($1::uuid[])', [userIds]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds]);
    }
    await pool.end();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
