'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');

function nextMessage(socket, type, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off('message', onMessage); reject(new Error('Timed out waiting for ' + type)); }, timeoutMs);
    function onMessage(raw) { let data; try { data = JSON.parse(raw.toString()); } catch (_) { return; } if (data.type !== type) return; clearTimeout(timer); socket.off('message', onMessage); resolve(data); }
    socket.on('message', onMessage);
  });
}

test('production defaults require verified accounts for product APIs and legacy research sockets', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avcp-account-api-'));
  const child = spawn(process.execPath, ['server/server.js'], { cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, { PORT: '0', NODE_ENV: 'production', DATABASE_URL: '', AVCP_ALLOW_GUEST_IDENTITIES: 'false',
      AVCP_DATA_FILE: path.join(dir, 'data.json'), AVCP_VOICE_DIR: path.join(dir, 'voice') }), stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); }); child.stderr.on('data', chunk => { output += chunk.toString(); });
  let socket;
  t.after(() => { if (socket && socket.readyState < WebSocket.CLOSING) socket.close(); child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const started = Date.now();
  while (!/localhost:\d+/.test(output)) { if (child.exitCode !== null) throw new Error(output); if (Date.now() - started > 5000) throw new Error('Server startup timeout: ' + output); await new Promise(resolve => setTimeout(resolve, 20)); }
  const port = Number(output.match(/localhost:(\d+)/)[1]), base = 'http://127.0.0.1:' + port;
  const safeFetch = (url, init) => fetch(url, init).catch(error => { throw new Error(error.message + ' (server exit=' + child.exitCode + ', port=' + port + ', log=' + output + ')'); });
  const session = await safeFetch(base + '/api/auth/session');
  assert.equal(session.status, 200); assert.deepEqual(await session.json(), { user: null, accountRequired: true });
  const registration = await safeFetch(base + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a@example.test', password: 'long enough password', displayName: 'A' }) });
  assert.equal(registration.status, 503);
  const guest = await safeFetch(base + '/api/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', displayName: 'Guest' }) });
  assert.equal(guest.status, 401);
  const history = await safeFetch(base + '/api/call-history', { headers: { Authorization: 'Bearer aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } });
  assert.equal(history.status, 401);

  socket = new WebSocket('ws://127.0.0.1:' + port);
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const blocked = nextMessage(socket, 'error'); socket.send(JSON.stringify({ type: 'join', room: 'legacy-research-room' }));
  assert.match((await blocked).message, /authenticated AVCP session/);
});
