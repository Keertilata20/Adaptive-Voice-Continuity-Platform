'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'avcp-call-recovery-')); }
function waitMessage(socket, predicate, description, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off('message', onMessage); reject(new Error('Timed out waiting for ' + description)); }, timeoutMs);
    function onMessage(raw) {
      let message; try { message = JSON.parse(raw.toString()); } catch (_) { return; }
      if (!predicate(message)) return;
      clearTimeout(timer); socket.off('message', onMessage); resolve(message);
    }
    socket.on('message', onMessage);
  });
}
function waitType(socket, type, timeoutMs) { return waitMessage(socket, message => message.type === type, type, timeoutMs); }
async function waitForOutput(predicate, description, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for server output: ' + description);
}
async function openSocket(port) {
  const socket = new WebSocket('ws://127.0.0.1:' + port);
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  return socket;
}

test('product call sessions recover across refreshes, expire after grace, and end explicitly', async t => {
  const dir = tempDir(), sockets = [];
  const child = spawn(process.execPath, ['server/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, { PORT: '0', AVCP_DATA_FILE: path.join(dir, 'data.json'),
      AVCP_VOICE_DIR: path.join(dir, 'voice'), AVCP_RECONNECT_GRACE_MS: '1100' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  t.after(async () => {
    sockets.forEach(socket => { if (socket.readyState < WebSocket.CLOSING) socket.close(); });
    child.kill(); fs.rmSync(dir, { recursive: true, force: true });
  });
  const startup = Date.now();
  while (!/localhost:\d+/.test(output)) {
    if (child.exitCode !== null) throw new Error('Server exited: ' + output);
    if (Date.now() - startup > 5000) throw new Error('Server startup timed out: ' + output);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const port = Number(output.match(/localhost:(\d+)/)[1]), base = 'http://127.0.0.1:' + port;
  const tokenA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', tokenB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  async function api(route, token, method, body) {
    const response = await fetch(base + route, { method: method || 'GET', headers: Object.assign(
      { Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json() };
  }
  await api('/api/profile', tokenA, 'POST', { token: tokenA, displayName: 'Laptop' });
  const b = await api('/api/profile', tokenB, 'POST', { token: tokenB, displayName: 'Android' });
  const invite = await api('/api/invitations', tokenA, 'POST', {});
  await api('/api/pair', tokenB, 'POST', { code: invite.data.code });

  async function lobby(token) {
    const socket = await openSocket(port); sockets.push(socket);
    const ready = waitType(socket, 'product-ready');
    socket.send(JSON.stringify({ type: 'product-auth', token, lobby: true }));
    await ready; return socket;
  }
  async function mediaSocket(token, call) {
    const socket = await openSocket(port); sockets.push(socket);
    const ready = waitType(socket, 'product-ready'), joined = waitType(socket, 'joined');
    socket.send(JSON.stringify({ type: 'product-auth', token }));
    socket.send(JSON.stringify({ type: 'join', callId: call.id, room: call.room }));
    await Promise.all([ready, joined]); return socket;
  }
  async function createAndAccept(lobbyA, lobbyB) {
    const incomingP = waitType(lobbyB, 'call-incoming');
    const created = await api('/api/calls', tokenA, 'POST', { contactId: b.data.user.id });
    assert.equal(created.status, 201);
    const incoming = await incomingP;
    const callerAcceptedP = waitType(lobbyA, 'call-accepted');
    const recipientAcceptedP = waitType(lobbyB, 'call-accepted-local');
    lobbyB.send(JSON.stringify({ type: 'call-accept', callId: created.data.call.id }));
    await Promise.all([callerAcceptedP, recipientAcceptedP]);
    return created.data.call;
  }
  async function establishMediaPair(call) {
    const a = await mediaSocket(tokenA, call);
    const joinedB = waitType(a, 'peer-joined');
    const bMedia = await mediaSocket(tokenB, call);
    await joinedB; return [a, bMedia];
  }
  async function markMediaLive(lobbyA, lobbyB, mediaA, mediaB, call, status) {
    const predicate = message => message.type === 'call-live-state' && message.callId === call.id && message.status === status;
    const aState = waitMessage(lobbyA, predicate, 'call-live-state ' + status);
    const bState = waitMessage(lobbyB, predicate, 'call-live-state ' + status);
    mediaA.send(JSON.stringify({ type: 'call-live', callId: call.id }));
    if (status === 'connecting') { await Promise.all([aState, bState]); return; }
    mediaB.send(JSON.stringify({ type: 'call-live', callId: call.id }));
    await Promise.all([aState, bState]);
  }
  async function closeSocket(socket) {
    if (!socket || socket.readyState >= WebSocket.CLOSING) return;
    const closed = new Promise(resolve => socket.once('close', resolve));
    socket.close(); await closed;
  }

  const lobbyA = await lobby(tokenA), lobbyB = await lobby(tokenB);
  const call = await createAndAccept(lobbyA, lobbyB);
  let [mediaA, mediaB] = await establishMediaPair(call);
  await markMediaLive(lobbyA, lobbyB, mediaA, mediaB, call, 'connecting');
  const firstLiveA = waitMessage(lobbyA, message => message.type === 'call-live-state' && message.status === 'active', 'active server call state');
  const firstLiveB = waitMessage(lobbyB, message => message.type === 'call-live-state' && message.status === 'active', 'active server call state');
  mediaB.send(JSON.stringify({ type: 'call-live', callId: call.id }));
  const [startedA, startedB] = await Promise.all([firstLiveA, firstLiveB]);
  assert.equal(startedA.startedAt, startedB.startedAt);
  const recoveredA = await api('/api/calls/active', tokenA);
  const recoveredB = await api('/api/calls/active', tokenB);
  assert.equal(recoveredA.data.call.id, call.id);
  assert.equal(recoveredA.data.call.conversationId, call.conversationId);
  assert.equal(recoveredA.data.call.startedAt, startedA.startedAt);
  assert.equal(recoveredA.data.call.startedAt, recoveredB.data.call.startedAt);
  assert.equal(recoveredA.data.call.role, 'caller');
  assert.equal(recoveredB.data.call.role, 'recipient');
  assert.equal((await api('/api/calls', tokenA, 'POST', { contactId: b.data.user.id })).status, 409,
    'a recoverable call must retain the duplicate-call lock');

  // Simulate refresh overlap: the new socket rejoins before the old socket's close event.
  const oldMediaA = mediaA;
  const oldSocketClosed = new Promise(resolve => oldMediaA.once('close', resolve));
  const peerLeftA = waitType(mediaB, 'peer-left');
  const peerJoinedA = waitType(mediaB, 'peer-joined');
  const replacementA = await mediaSocket(tokenA, call);
  mediaA = replacementA;
  await Promise.all([peerLeftA, peerJoinedA]);
  await oldSocketClosed;
  lobbyA.send(JSON.stringify({ type: 'call-live', callId: call.id }));
  assert.equal((await api('/api/calls/active', tokenA)).data.call.id, call.id,
    'closing an old replaced socket must not end the newer call session');

  // One participant refreshes and returns before its deadline.
  const peerLeftForRefresh = waitType(mediaB, 'peer-left');
  const reconnectingNotice = waitType(lobbyB, 'call-reconnecting');
  await closeSocket(mediaA);
  await peerLeftForRefresh;
  const reconnectingA = await api('/api/calls/active', tokenA);
  assert.equal(reconnectingA.data.call.status, 'reconnecting');
  const peerJoinedOnRecovery = waitType(mediaB, 'peer-joined');
  mediaA = await mediaSocket(tokenA, reconnectingA.data.call);
  await peerJoinedOnRecovery;
  assert.equal((await api('/api/calls/active', tokenA)).data.call.id, call.id);
  await reconnectingNotice.catch(() => null);

  // Both participants refresh; the same call and conversation are restored.
  const peerLeftB = waitType(mediaA, 'peer-left');
  await closeSocket(mediaB); await peerLeftB;
  await closeSocket(mediaA);
  const bothA = await api('/api/calls/active', tokenA), bothB = await api('/api/calls/active', tokenB);
  assert.equal(bothA.data.call.id, call.id); assert.equal(bothB.data.call.id, call.id);
  assert.equal(bothA.data.call.conversationId, bothB.data.call.conversationId);
  const newJoinedA = waitType((mediaA = await mediaSocket(tokenA, bothA.data.call)), 'peer-joined');
  mediaB = await mediaSocket(tokenB, bothB.data.call);
  await newJoinedA;
  const stillReconnectingA = waitMessage(lobbyA, message => message.type === 'call-live-state' && message.status === 'reconnecting', 'reconnecting state after first media recovery');
  const stillReconnectingB = waitMessage(lobbyB, message => message.type === 'call-live-state' && message.status === 'reconnecting', 'reconnecting state after first media recovery');
  mediaA.send(JSON.stringify({ type: 'call-live', callId: call.id }));
  await Promise.all([stillReconnectingA, stillReconnectingB]);
  const reconnectLiveA = waitMessage(lobbyA, message => message.type === 'call-live-state' && message.status === 'active', 'recovered active state');
  const reconnectLiveB = waitMessage(lobbyB, message => message.type === 'call-live-state' && message.status === 'active', 'recovered active state');
  mediaB.send(JSON.stringify({ type: 'call-live', callId: call.id }));
  const [recoveredStateA, recoveredStateB] = await Promise.all([reconnectLiveA, reconnectLiveB]);
  assert.equal(recoveredStateA.startedAt, startedA.startedAt);
  assert.equal(recoveredStateB.startedAt, startedA.startedAt);

  // Grace expiry cleans the call and releases the lock.
  const peerLeftForExpiry = waitType(mediaB, 'peer-left');
  await closeSocket(mediaA); await peerLeftForExpiry;
  await new Promise(resolve => setTimeout(resolve, 1250));
  assert.equal((await api('/api/calls/active', tokenA)).data.call, null);
  assert.equal((await api('/api/calls/active', tokenB)).data.call, null);
  await waitForOutput(() => output.includes('"event":"call-ended"') && output.includes('"reason":"reconnect-timeout"'), 'reconnect timeout diagnostic');
  assert.match(output, new RegExp('\\[call-lifecycle\\].*"event":"reconnect-grace-started".*"callId":"' + call.id + '".*"participantRole":"caller"'));
  assert.match(output, new RegExp('\\[call-lifecycle\\].*"event":"participant-rejoined-signaling".*"callId":"' + call.id + '"'));
  assert.match(output, new RegExp('\\[call-lifecycle\\].*"event":"participant-media-connected".*"callId":"' + call.id + '".*"recovered":true'));
  assert.match(output, new RegExp('\\[call-lifecycle\\].*"event":"call-ended".*"callId":"' + call.id + '".*"outcome":"failed".*"reason":"reconnect-timeout"'));
  assert.match(output, new RegExp('\\[call-lifecycle\\].*"event":"stale-signaling-socket-close-ignored".*"callId":"' + call.id + '"'));

  // Explicit End Call is immediate and still notifies both devices.
  const nextCall = await createAndAccept(lobbyA, lobbyB);
  assert.equal(nextCall.status, 'ringing', 'grace expiry releases the call lock');
  [mediaA, mediaB] = await establishMediaPair(nextCall);
  await markMediaLive(lobbyA, lobbyB, mediaA, mediaB, nextCall, 'connecting');
  const activeNextA = waitMessage(lobbyA, message => message.type === 'call-live-state' && message.status === 'active', 'new active call state');
  const activeNextB = waitMessage(lobbyB, message => message.type === 'call-live-state' && message.status === 'active', 'new active call state');
  mediaB.send(JSON.stringify({ type: 'call-live', callId: nextCall.id }));
  await Promise.all([activeNextA, activeNextB]);
  const endedA = waitMessage(lobbyA, message => message.type === 'call-ended' && message.callId === nextCall.id, 'explicit end event for caller');
  const endedB = waitMessage(lobbyB, message => message.type === 'call-ended' && message.callId === nextCall.id, 'explicit end event for recipient');
  lobbyA.send(JSON.stringify({ type: 'call-end', callId: nextCall.id, reason: 'ended' }));
  assert.equal((await endedA).reason, 'ended'); assert.equal((await endedB).reason, 'ended');
  assert.equal((await api('/api/calls/active', tokenA)).data.call, null);
  assert.equal((await api('/api/calls/active', tokenB)).data.call, null);
  await waitForOutput(() => output.includes('"callId":"' + nextCall.id + '"') &&
    output.includes('"initiatedBy":"caller"'), 'explicit end reason diagnostic');
  assert.match(output, new RegExp('\\[call-lifecycle\\].*"event":"call-ended".*"callId":"' + nextCall.id + '".*"outcome":"completed".*"reason":"ended".*"initiatedBy":"caller"'));
});
