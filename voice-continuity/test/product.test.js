'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'avcp-product-')); }
function nextMessage(socket, type, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off('message', onMessage); reject(new Error('Timed out waiting for ' + type)); }, timeoutMs);
    function onMessage(raw) {
      let message; try { message = JSON.parse(raw.toString()); } catch (_) { return; }
      if (message.type !== type) return;
      clearTimeout(timer); socket.off('message', onMessage); resolve(message);
    }
    socket.on('message', onMessage);
  });
}

test('mobile navigation keeps its five labeled destinations in the responsive grid', () => {
  const app = fs.readFileSync(path.join(__dirname, '../client/src/app/App.tsx'), 'utf8');
  const styles = fs.readFileSync(path.join(__dirname, '../client/src/styles/product.css'), 'utf8');
  assert.match(app, /mobile \? <div className="nav-items">\{links\}<\/div> : links/);
  assert.match(styles, /\.mobile-nav\s*>\s*\.nav-items\s*\{[^}]*grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(styles, /safe-area-inset-bottom/);
  assert.match(styles, /max-height:\s*520px/);
});

test('guest profiles pair once and survive a store restart', () => {
  const { createProductStore } = require('../server/product');
  const dir = tempDir(), file = path.join(dir, 'data.json');
  try {
    const store = createProductStore(file);
    const a = store.createUser('12345678901234567890123456789012', 'Ava');
    const b = store.createUser('abcdefabcdefabcdefabcdefabcdefab', 'Sam');
    const invitation = store.createInvitation('12345678901234567890123456789012');
    const paired = store.pair('abcdefabcdefabcdefabcdefabcdefab', invitation.code);
    assert.equal(paired.contact.id, a.id);
    assert.deepEqual(store.me('12345678901234567890123456789012').contacts.map(c => c.id), [b.id]);
    assert.throws(() => store.pair('abcdefabcdefabcdefabcdefabcdefab', invitation.code), /invalid/);
    const callRecord = { id: 'a'.repeat(32), conversationId: store.me('12345678901234567890123456789012').contacts[0].conversationId,
      callerId: a.id, recipientId: b.id, outcome: 'completed', createdAt: 1000, startedAt: 1100, endedAt: 5100, durationMs: 4000 };
    assert.equal(store.recordCallHistory(callRecord).duplicate, false);
    assert.equal(store.recordCallHistory(Object.assign({}, callRecord, { durationMs: 9999 })).duplicate, true);
    assert.equal(store.callHistoryFor(a.id).length, 1);
    assert.equal(store.callHistoryFor(b.id)[0].peer.displayName, 'Ava');
    assert.equal(store.callHistoryFor(b.id)[0].durationMs, 4000);
    store.recordCallHistory({ id: 'b'.repeat(32), conversationId: callRecord.conversationId,
      callerId: a.id, recipientId: b.id, outcome: 'missed', createdAt: 6000, startedAt: null, endedAt: 7000, durationMs: null });
    assert.equal(store.callHistoryFor(a.id).find(record => record.id === 'b'.repeat(32)).durationMs, null);
    const reopened = createProductStore(file);
    assert.equal(reopened.me('12345678901234567890123456789012').user.displayName, 'Ava');
    assert.equal(reopened.me('abcdefabcdefabcdefabcdefabcdefab').contacts[0].displayName, 'Ava');
    assert.equal(reopened.callHistoryFor(a.id).length, 2);
    const { createVoiceStore } = require('../server/voice-store');
    const voice = createVoiceStore(path.join(dir, 'voice-index.json'), path.join(dir, 'audio'), { retentionMs: 10000 });
    voice.put({ id: 'voice-record-1', conversationId: callRecord.conversationId, senderId: a.id, recipientId: b.id,
      seq: 1, durationMs: 1000, mimeType: 'audio/webm' }, Buffer.from('voice'));
    voice.purge(Date.now() + 20000);
    assert.equal(createProductStore(file).callHistoryFor(a.id).length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('persistent voice store is idempotent, recipient-authorized, and expires records', () => {
  const { createVoiceStore } = require('../server/voice-store');
  const dir = tempDir(), index = path.join(dir, 'index.json'), bytes = Buffer.from('test webm bytes');
  try {
    const store = createVoiceStore(index, path.join(dir, 'audio'), { retentionMs: 10000 });
    const input = { id: 'stable-chunk-1', conversationId: 'c'.repeat(64), senderId: 'sender', recipientId: 'receiver', seq: 1, durationMs: 3000, mimeType: 'audio/webm' };
    assert.equal(store.put(input, bytes).duplicate, false);
    assert.equal(store.put(input, bytes).duplicate, true);
    assert.throws(() => store.put(input, Buffer.from('different')), /different content/);
    assert.equal(store.markDelivered(input.id, 'sender'), null);
    assert.equal(store.markDelivered(input.id, 'receiver').state, 'delivered');
    const reopened = createVoiceStore(index, path.join(dir, 'audio'), { retentionMs: 10000 });
    assert.equal(reopened.listFor('sender', 'outbox')[0].state, 'delivered');
    reopened.purge(Date.now() + 20000);
    assert.equal(reopened.get(input.id), null);
    assert.equal(fs.existsSync(path.join(dir, 'audio', input.id + '.audio')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('HTTP pairing and authenticated foreground call invitation lifecycle', async t => {
  const dir = tempDir();
  const child = spawn(process.execPath, ['server/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, { PORT: '0', AVCP_DATA_FILE: path.join(dir, 'data.json'), AVCP_VOICE_DIR: path.join(dir, 'voice') }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  let socketA, socketB, callSocketA, callSocketB;
  t.after(async () => {
    [socketA, socketB, callSocketA, callSocketB].forEach(ws => { if (ws) ws.close(); });
    child.kill(); fs.rmSync(dir, { recursive: true, force: true });
  });
  const startedAt = Date.now();
  while (!/localhost:\d+/.test(output)) {
    if (child.exitCode !== null) throw new Error('Server exited: ' + output);
    if (Date.now() - startedAt > 5000) throw new Error('Server startup timeout: ' + output);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  const port = Number(output.match(/localhost:(\d+)/)[1]), base = 'http://127.0.0.1:' + port;
  const appResponse = await fetch(base + '/');
  assert.equal(appResponse.status, 200);
  assert.match(await appResponse.text(), /AVCP — Voice, kept together/);
  const engineResponse = await fetch(base + '/__avcp_legacy/index.html?runtime=1');
  assert.equal(engineResponse.status, 200);
  const engineHtml = await engineResponse.text();
  assert.match(engineHtml, /legacy-runtime-bridge\.js/);
  assert.equal((await fetch(base + '/__avcp_legacy/product-app.js')).status, 200);
  const foundationResponse = await fetch(base + '/foundation/');
  assert.equal(foundationResponse.status, 200);
  assert.match(foundationResponse.headers.get('content-type'), /text\/html/);
  const foundationHtml = await foundationResponse.text();
  const bundlePath = foundationHtml.match(/src="([^"]+\.js)"/)[1];
  assert.equal((await fetch(base + bundlePath)).status, 200);
  const routeResponse = await fetch(base + '/foundation/research', { headers: { Accept: 'text/html' } });
  assert.equal(routeResponse.status, 200);
  assert.match(await routeResponse.text(), /AVCP — Voice, kept together/);
  const productRouteResponse = await fetch(base + '/research', { headers: { Accept: 'text/html' } });
  assert.equal(productRouteResponse.status, 200);
  assert.match(await productRouteResponse.text(), /AVCP — Voice, kept together/);
  const tokenA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', tokenB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  async function api(route, token, method, body) {
    const response = await fetch(base + route, { method: method || 'GET', headers: Object.assign(token ? { Authorization: 'Bearer ' + token } : {}, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
    const data = await response.json(); return { status: response.status, data };
  }
  const a = await api('/api/profile', null, 'POST', { token: tokenA, displayName: 'Laptop' });
  const b = await api('/api/profile', null, 'POST', { token: tokenB, displayName: 'Android' });
  const tokenC = 'cccccccccccccccccccccccccccccccc';
  const c = await api('/api/profile', null, 'POST', { token: tokenC, displayName: 'Unpaired' });
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  const invitation = await api('/api/invitations', tokenA, 'POST', {});
  const pairing = await api('/api/pair', tokenB, 'POST', { code: invitation.data.code });
  assert.equal(pairing.status, 200);
  const contactsA = await api('/api/me', tokenA), contactsB = await api('/api/me', tokenB);
  assert.equal(contactsA.data.contacts[0].conversationId, contactsB.data.contacts[0].conversationId);
  const denied = await api('/api/me', 'dddddddddddddddddddddddddddddddd');
  assert.equal(denied.status, 401);
  assert.equal((await api('/api/call-history', 'dddddddddddddddddddddddddddddddd')).status, 401);

  async function lobby(token) {
    const ws = new WebSocket('ws://127.0.0.1:' + port);
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    const ready = nextMessage(ws, 'product-ready'); ws.send(JSON.stringify({ type: 'product-auth', token, lobby: true }));
    await ready; return ws;
  }
  socketA = await lobby(tokenA); socketB = await lobby(tokenB);
  const incomingP = nextMessage(socketB, 'call-incoming');
  const callResult = await api('/api/calls', tokenA, 'POST', { contactId: b.data.user.id, continuityEnabled: true });
  assert.equal(callResult.status, 201);
  const incoming = await incomingP;
  assert.equal(incoming.caller.displayName, 'Laptop');
  assert.equal(incoming.call.room, undefined);
  assert.equal(incoming.call.conversationId, callResult.data.call.conversationId);
  assert.equal(incoming.call.callerContinuity, true);

  const acceptedLocalP = nextMessage(socketB, 'call-accepted-local');
  const acceptedCallerP = nextMessage(socketA, 'call-accepted');
  socketB.send(JSON.stringify({ type: 'call-accept', callId: callResult.data.call.id, continuityEnabled: true }));
  const acceptedLocal = await acceptedLocalP, acceptedCaller = await acceptedCallerP;
  assert.equal(acceptedCaller.call.id, callResult.data.call.id);
  assert.equal(acceptedLocal.call.room, callResult.data.call.room);
  assert.equal(acceptedCaller.call.conversationId, contactsA.data.contacts[0].conversationId);
  assert.equal(acceptedLocal.call.conversationId, contactsB.data.contacts[0].conversationId);
  assert.equal(acceptedCaller.call.conversationId, acceptedLocal.call.conversationId);
  assert.equal(acceptedCaller.call.recipientContinuity, true);
  assert.equal(acceptedLocal.call.callerContinuity, true);

  async function callPeer(token) {
    const ws = new WebSocket('ws://127.0.0.1:' + port);
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    const ready = nextMessage(ws, 'product-ready'), joined = nextMessage(ws, 'joined');
    ws.send(JSON.stringify({ type: 'product-auth', token }));
    ws.send(JSON.stringify({ type: 'join', callId: callResult.data.call.id, room: callResult.data.call.room }));
    await ready; await joined; return ws;
  }
  callSocketA = await callPeer(tokenA);
  const peerJoined = nextMessage(callSocketA, 'peer-joined');
  callSocketB = await callPeer(tokenB); await peerJoined;
  const offerReceived = nextMessage(callSocketB, 'offer');
  callSocketA.send(JSON.stringify({ type: 'offer', sdp: { type: 'offer', sdp: 'test-description' } }));
  assert.equal((await offerReceived).sdp.sdp, 'test-description');

  const connectingA = nextMessage(socketA, 'call-live-state'), connectingB = nextMessage(socketB, 'call-live-state');
  callSocketA.send(JSON.stringify({ type: 'call-live', callId: callResult.data.call.id }));
  assert.equal((await connectingA).status, 'connecting'); assert.equal((await connectingB).status, 'connecting');
  const liveA = nextMessage(socketA, 'call-live-state'), liveB = nextMessage(socketB, 'call-live-state');
  callSocketB.send(JSON.stringify({ type: 'call-live', callId: callResult.data.call.id }));
  const activeA = await liveA, activeB = await liveB;
  assert.equal(activeA.status, 'active'); assert.equal(activeA.startedAt, activeB.startedAt);
  assert.ok(activeA.startedAt > 0);
  const busy = await api('/api/calls', tokenA, 'POST', { contactId: b.data.user.id });
  assert.equal(busy.status, 409);

  const conversationId = callResult.data.call.conversationId;
  const voiceId = 'recording-unique-1';
  const rawHeaders = { Authorization: 'Bearer ' + tokenA, 'Content-Type': 'audio/webm',
    'X-AVCP-Message-ID': voiceId, 'X-AVCP-Seq': '1', 'X-AVCP-Duration-Ms': '3000',
    'X-AVCP-Mime-Type': 'audio/webm', 'X-AVCP-Created-At': String(Date.now()) };
  const audioBytes = Buffer.from('persistent voice bytes');
  const uploaded = await fetch(base + '/api/conversations/' + conversationId + '/voice', { method: 'POST', headers: rawHeaders, body: audioBytes });
  assert.equal(uploaded.status, 201);
  const duplicated = await fetch(base + '/api/conversations/' + conversationId + '/voice', { method: 'POST', headers: rawHeaders, body: audioBytes });
  assert.equal(duplicated.status, 200);
  assert.equal((await duplicated.json()).duplicate, true);
  const conflict = await fetch(base + '/api/conversations/' + conversationId + '/voice', { method: 'POST', headers: rawHeaders, body: Buffer.from('different') });
  assert.equal(conflict.status, 409);
  const unauthorizedHeaders = Object.assign({}, rawHeaders, { Authorization: 'Bearer ' + tokenC, 'X-AVCP-Message-ID': 'unauthorized-chunk' });
  const unauthorizedUpload = await fetch(base + '/api/conversations/' + conversationId + '/voice', { method: 'POST', headers: unauthorizedHeaders, body: audioBytes });
  assert.equal(unauthorizedUpload.status, 403);

  const inbox = await api('/api/voice/inbox', tokenB);
  assert.equal(inbox.data.messages.length, 1);
  const audioResponse = await fetch(base + '/api/voice/messages/' + voiceId + '/audio', { headers: { Authorization: 'Bearer ' + tokenB } });
  assert.equal(Buffer.from(await audioResponse.arrayBuffer()).toString(), audioBytes.toString());
  const delivered = await api('/api/voice/messages/' + voiceId + '/delivered', tokenB, 'POST', {});
  assert.equal(delivered.data.message.state, 'delivered');
  const outbox = await api('/api/voice/outbox', tokenA);
  assert.equal(outbox.data.messages[0].state, 'delivered');
  const callEnded = nextMessage(socketB, 'call-ended');
  socketA.send(JSON.stringify({ type: 'call-end', callId: callResult.data.call.id, reason: 'ended' }));
  assert.equal((await callEnded).callId, callResult.data.call.id);
  const historyA = await api('/api/call-history', tokenA), historyB = await api('/api/call-history', tokenB);
  assert.equal(historyA.status, 200); assert.equal(historyB.status, 200);
  assert.equal(historyA.data.calls.length, 1); assert.equal(historyB.data.calls.length, 1);
  assert.equal(historyA.data.calls[0].id, historyB.data.calls[0].id);
  assert.equal(historyA.data.calls[0].outcome, 'completed');
  assert.ok(Number.isFinite(historyA.data.calls[0].durationMs));
  assert.equal(historyA.data.calls[0].durationMs, historyA.data.calls[0].endedAt - historyA.data.calls[0].startedAt);
  const repeatEnd = nextMessage(socketA, 'call-ended', 100);
  socketA.send(JSON.stringify({ type: 'call-end', callId: callResult.data.call.id, reason: 'ended' }));
  await assert.rejects(repeatEnd, /Timed out/);
  assert.equal((await api('/api/call-history', tokenA)).data.calls.length, 1);
  if (socketB) { const closed = new Promise(resolve => socketB.once('close', resolve)); socketB.close(); await closed; socketB = null; }
  if (callSocketB) { callSocketB.close(); callSocketB = null; }
  const unauthorizedAudio = await fetch(base + '/api/voice/messages/' + voiceId + '/audio', { headers: { Authorization: 'Bearer ' + tokenB } });
  assert.equal(unauthorizedAudio.status, 200);
  const unpairedAudio = await fetch(base + '/api/voice/messages/' + voiceId + '/audio', { headers: { Authorization: 'Bearer ' + tokenC } });
  assert.equal(unpairedAudio.status, 404);
});
