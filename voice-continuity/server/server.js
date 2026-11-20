'use strict';

// Static file server, WebSocket signaling relay, and transient voice-chunk relay.
// No adaptation logic or durable voice-message storage.
// Tunnel build: adds a ping/pong heartbeat so dead or idle sockets are detected.

const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const crypto = require('crypto');
const { createProductStore } = require('./product');
const { createVoiceStore } = require('./voice-store');

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const MAX_PEERS = 2;
const RELAY_TYPES = ['offer', 'answer', 'candidate', 'mode'];
const HEARTBEAT_MS = 25000;
const RECONNECT_GRACE_MS = Math.max(1000, Number(process.env.AVCP_RECONNECT_GRACE_MS) || 30000);
const MAX_VOICE_BYTES = 192 * 1024;
const ALLOWED_AUDIO_TYPES = ['audio/webm', 'audio/ogg', 'audio/mp4'];
const product = createProductStore(process.env.AVCP_DATA_FILE || path.join(__dirname, 'data.json'));
const productSockets = new Map();
const calls = new Map();
const voiceDirectory = process.env.AVCP_VOICE_DIR || path.join(__dirname, 'voice-messages');
const voiceStore = createVoiceStore(path.join(voiceDirectory, 'index.json'), voiceDirectory);

function isRecoverableCall(call) {
  return !!call && ['ringing', 'connecting', 'active', 'reconnecting'].includes(call.status);
}

function expireCallIfDue(call) {
  if (!isRecoverableCall(call)) return !isRecoverableCall(call);
  const now = Date.now();
  if (Array.from(call.reconnectDeadlines.values()).some(deadline => deadline <= now)) {
    endCall(call, 'reconnect-timeout');
    return true;
  }
  return false;
}

function callView(call, userId) {
  const peerId = userId === call.callerId ? call.recipientId : call.callerId;
  const peer = product.state.users[peerId];
  return { id: call.id, room: call.room, conversationId: call.conversationId,
    callerId: call.callerId, recipientId: call.recipientId,
    role: userId === call.callerId ? 'caller' : 'recipient', peer: product.publicUser(peer),
    callerContinuity: call.callerContinuity, recipientContinuity: call.recipientContinuity,
    continuityEnabled: call.callerContinuity === true && call.recipientContinuity === true,
    status: call.status, createdAt: call.createdAt, startedAt: call.startedAt || null,
    serverNow: Date.now(), reconnectGraceMs: RECONNECT_GRACE_MS };
}

function activeCallFor(userId) {
  for (const call of calls.values()) {
    expireCallIfDue(call);
    if (isRecoverableCall(call) && (call.callerId === userId || call.recipientId === userId)) return call;
  }
  return null;
}

function clearCallTimers(call) {
  clearTimeout(call.ringTimer);
  clearTimeout(call.connectTimer);
  clearTimeout(call.reconnectTimer);
  call.ringTimer = call.connectTimer = call.reconnectTimer = null;
}

function endCall(call, reason) {
  if (!call || !isRecoverableCall(call)) return false;
  clearCallTimers(call);
  const terminalStatus = ['missed', 'rejected', 'busy', 'cancelled'].includes(reason) ? reason : 'ended';
  call.status = terminalStatus;
  call.endedAt = Date.now();
  const outcome = reason === 'missed' ? 'missed' : reason === 'rejected' ? 'declined' :
    reason === 'busy' ? 'busy' : reason === 'cancelled' ? 'cancelled' :
      reason === 'connection-failed' || reason === 'reconnect-timeout' ? 'failed' :
        call.startedAt ? 'completed' : 'cancelled';
  product.recordCallHistory({ id: call.id, conversationId: call.conversationId,
    callerId: call.callerId, recipientId: call.recipientId, outcome,
    createdAt: call.createdAt, startedAt: call.startedAt, endedAt: call.endedAt,
    durationMs: call.startedAt ? call.endedAt - call.startedAt : null });
  const event = { type: 'call-ended', callId: call.id, reason: reason || 'ended' };
  sendJson(socketForUser(call.callerId), event);
  sendJson(socketForUser(call.recipientId), event);
  const roomPeers = rooms.get(call.room) || [];
  roomPeers.slice().forEach(function (peer) {
    sendJson(peer, event);
    leaveRoom(peer);
    try { peer.close(1000, 'Call ended'); } catch (_) {}
  });
  call.participantSockets.clear();
  calls.delete(call.id);
  return true;
}

function armReconnectExpiry(call) {
  clearTimeout(call.reconnectTimer);
  const deadlines = Array.from(call.reconnectDeadlines.values());
  if (!deadlines.length) { call.reconnectTimer = null; return; }
  const deadline = Math.min.apply(Math, deadlines);
  call.reconnectTimer = setTimeout(function () {
    if (!calls.has(call.id) || !isRecoverableCall(call)) return;
    const expired = Array.from(call.reconnectDeadlines.entries()).some(function (entry) { return entry[1] <= Date.now(); });
    if (expired) endCall(call, 'reconnect-timeout');
    else armReconnectExpiry(call);
  }, Math.max(0, deadline - Date.now()));
  call.reconnectTimer.unref();
}

function markCallParticipantDisconnected(ws) {
  const call = calls.get(ws.productCallId);
  if (!call || call.participantSockets.get(ws.userId) !== ws || !isRecoverableCall(call)) return;
  call.participantSockets.delete(ws.userId);
  call.liveParticipants.clear();
  call.status = 'reconnecting';
  const deadline = Date.now() + RECONNECT_GRACE_MS;
  call.reconnectDeadlines.set(ws.userId, deadline);
  armReconnectExpiry(call);
  const peerId = ws.userId === call.callerId ? call.recipientId : call.callerId;
  sendJson(socketForUser(peerId), { type: 'call-reconnecting', callId: call.id,
    reconnectUntil: deadline, startedAt: call.startedAt || null, serverNow: Date.now() });
}

function joinProductCall(ws, call) {
  const userId = ws.userId;
  const deadline = call.reconnectDeadlines.get(userId);
  if (expireCallIfDue(call) || (deadline && deadline <= Date.now())) {
    if (calls.has(call.id)) endCall(call, 'reconnect-timeout');
    sendJson(ws, { type: 'error', message: 'The call reconnect window expired.' });
    return;
  }
  const previous = call.participantSockets.get(userId);
  if (previous && previous !== ws) {
    call.liveParticipants.clear();
    call.status = 'reconnecting';
    call.reconnectDeadlines.set(userId, deadline || (Date.now() + RECONNECT_GRACE_MS));
    if (previous.room) leaveRoom(previous);
    previous.productCallId = null;
    try { previous.close(4001, 'Call session replaced'); } catch (_) {}
  }
  call.participantSockets.set(userId, ws);
  armReconnectExpiry(call);
  ws.productCallId = call.id;
  ws.callId = call.id;
  joinRoom(ws, call.room);
  sendJson(ws, { type: 'call-session', call: callView(call, userId) });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

function jsonResponse(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 16 * 1024) reject(new Error('Request too large')); });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch (_) { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}

function readRaw(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) { const error = new Error('Voice message exceeds the 192 KiB limit.'); error.statusCode = 413; reject(error); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function bearer(req) {
  const match = /^Bearer ([a-f0-9-]{32,40})$/i.exec(req.headers.authorization || '');
  return match && match[1];
}

function sendPresence(userId, isOnline) {
  const user = product.state.users[userId];
  if (!user) return;
  (user.contacts || []).forEach(contactId => sendJson(socketForUser(contactId), { type: 'presence', userId, online: isOnline }));
}

async function handleApi(req, res, pathname) {
  try {
    if (req.method === 'POST' && pathname === '/api/profile') {
      const body = await readJson(req);
      return jsonResponse(res, 200, { user: product.createUser(body.token, body.displayName) });
    }
    const token = bearer(req);
    if (!token || !product.getUser(token)) return jsonResponse(res, 401, { error: 'Device identity is not authorized.' });
    if (req.method === 'GET' && pathname === '/api/me') return jsonResponse(res, 200, product.me(token));
    if (req.method === 'GET' && pathname === '/api/call-history') {
      const user = product.getUser(token);
      return jsonResponse(res, 200, { calls: product.callHistoryFor(user.id) });
    }
    if (req.method === 'GET' && pathname === '/api/calls/active') {
      const user = product.getUser(token), call = activeCallFor(user.id);
      return jsonResponse(res, 200, { call: call ? callView(call, user.id) : null });
    }
    if (req.method === 'POST' && pathname === '/api/invitations') return jsonResponse(res, 201, product.createInvitation(token));
    if (req.method === 'DELETE' && pathname.indexOf('/api/invitations/') === 0) {
      const code = decodeURIComponent(pathname.slice('/api/invitations/'.length));
      const invite = product.state.invitations[code], owner = product.getUser(token);
      if (!invite || invite.ownerId !== owner.id) return jsonResponse(res, 404, { error: 'Invitation not found.' });
      delete product.state.invitations[code]; product.persist();
      return jsonResponse(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/pair') {
      const body = await readJson(req);
      const paired = product.pair(token, body.code);
      sendJson(socketForUser(paired.contact.id), { type: 'contact-added', contact: product.publicUser(product.getUser(token)) });
      return jsonResponse(res, 200, paired);
    }
    if (req.method === 'POST' && pathname === '/api/calls') {
      const body = await readJson(req), caller = product.getUser(token);
      const contact = product.getContact(caller, body.contactId);
      if (!contact) return jsonResponse(res, 403, { error: 'Pair with this person before calling.' });
      if (!productSockets.has(contact.id)) return jsonResponse(res, 409, { error: 'This contact is offline. Calls are available while both apps are open.' });
      const active = Array.from(calls.values()).find(c => !expireCallIfDue(c) && isRecoverableCall(c) && (c.callerId === caller.id || c.recipientId === caller.id || c.callerId === contact.id || c.recipientId === contact.id));
      if (active) return jsonResponse(res, 409, { error: 'One of you is already in a call.' });
      const call = { id: crypto.randomBytes(16).toString('hex'), room: crypto.randomBytes(24).toString('hex'), conversationId: product.conversationIdFor(caller.id, contact.id), callerId: caller.id, recipientId: contact.id, callerContinuity: body.continuityEnabled === true, recipientContinuity: false, status: 'ringing', createdAt: Date.now(), startedAt: null,
        participantSockets: new Map(), reconnectDeadlines: new Map(), liveParticipants: new Set(), ringTimer: null, connectTimer: null, reconnectTimer: null };
      calls.set(call.id, call);
      const recipientSocket = productSockets.get(contact.id);
      sendJson(recipientSocket, { type: 'call-incoming', call: { id: call.id, status: call.status,
        conversationId: call.conversationId, callerContinuity: call.callerContinuity,
        recipientContinuity: false }, caller: product.publicUser(caller) });
      call.ringTimer = setTimeout(() => { if (call.status === 'ringing') endCall(call, 'missed'); }, 30000).unref();
      call.connectTimer = setTimeout(() => { if (call.status === 'connecting') endCall(call, 'connection-failed'); }, 90000).unref();
      return jsonResponse(res, 201, { call: { id: call.id, room: call.room, conversationId: call.conversationId, continuityEnabled: call.callerContinuity, status: call.status, contact: product.publicUser(contact) } });
    }
    const inboxMatch = /^\/api\/voice\/(inbox|outbox)$/.exec(pathname);
    if (req.method === 'GET' && inboxMatch) {
      const role = inboxMatch[1] === 'inbox' ? 'inbox' : 'outbox';
      const messages = voiceStore.listFor(product.getUser(token).id, role).map(message => {
        const other = product.state.users[role === 'inbox' ? message.senderId : message.recipientId];
        return Object.assign(message, { otherUser: product.publicUser(other) });
      });
      return jsonResponse(res, 200, { messages });
    }
    const conversationVoice = /^\/api\/conversations\/([a-f0-9]{64})\/voice$/.exec(pathname);
    if (req.method === 'POST' && conversationVoice) {
      const sender = product.getUser(token), members = product.getConversationMembers(sender, conversationVoice[1]);
      if (!members) return jsonResponse(res, 403, { error: 'This device is not paired in that conversation.' });
      const id = req.headers['x-avcp-message-id'];
      const seq = Number(req.headers['x-avcp-seq']);
      const durationMs = Number(req.headers['x-avcp-duration-ms']);
      const createdAt = Number(req.headers['x-avcp-created-at']);
      const mimeType = String(req.headers['x-avcp-mime-type'] || '');
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || !Number.isInteger(seq) || seq < 1 ||
          !Number.isFinite(durationMs) || durationMs <= 0 || durationMs > 10000 ||
          !['audio/webm', 'audio/ogg', 'audio/mp4'].some(type => mimeType === type || mimeType.indexOf(type + ';') === 0)) {
        return jsonResponse(res, 400, { error: 'Invalid voice-message metadata.' });
      }
      const bytes = await readRaw(req, voiceStore.maxBytes);
      const receiver = members[0].id === sender.id ? members[1] : members[0];
      const stored = voiceStore.put({ id, conversationId: conversationVoice[1], senderId: sender.id,
        recipientId: receiver.id, seq, durationMs, mimeType, createdAt }, bytes);
      const message = Object.assign({}, stored.message, { otherUser: product.publicUser(receiver) });
      sendJson(socketForUser(receiver.id), { type: 'voice-available', message });
      sendJson(socketForUser(sender.id), { type: 'voice-status', message: stored.message });
      return jsonResponse(res, stored.duplicate ? 200 : 201, { message: stored.message, duplicate: stored.duplicate, retentionMs: voiceStore.retentionMs });
    }
    const audioMatch = /^\/api\/voice\/messages\/([a-zA-Z0-9_-]{1,128})\/audio$/.exec(pathname);
    const deliveredMatch = /^\/api\/voice\/messages\/([a-zA-Z0-9_-]{1,128})\/delivered$/.exec(pathname);
    const deleteMatch = /^\/api\/voice\/messages\/([a-zA-Z0-9_-]{1,128})$/.exec(pathname);
    if (req.method === 'GET' && audioMatch) {
      const message = voiceStore.get(audioMatch[1]), user = product.getUser(token);
      if (!message || (message.senderId !== user.id && message.recipientId !== user.id)) return jsonResponse(res, 404, { error: 'Voice message not found.' });
      const audioPath = voiceStore.getAudioPath(message.id);
      res.writeHead(200, { 'Content-Type': message.mimeType, 'Content-Length': message.size, 'Cache-Control': 'private, no-store' });
      fs.createReadStream(audioPath).pipe(res); return;
    }
    if (req.method === 'POST' && deliveredMatch) {
      const delivered = voiceStore.markDelivered(deliveredMatch[1], product.getUser(token).id);
      if (!delivered) return jsonResponse(res, 404, { error: 'Voice message not found for this recipient.' });
      sendJson(socketForUser(delivered.senderId), { type: 'voice-status', message: delivered });
      return jsonResponse(res, 200, { message: delivered });
    }
    if (req.method === 'DELETE' && deleteMatch) {
      if (!voiceStore.remove(deleteMatch[1], product.getUser(token).id)) return jsonResponse(res, 404, { error: 'Voice message not found.' });
      return jsonResponse(res, 200, { ok: true });
    }
    return jsonResponse(res, 404, { error: 'Not found' });
  } catch (err) {
    return jsonResponse(res, err.statusCode || 400, { error: err.message || 'Request failed.' });
  }
}

// ---------- Static file server ----------

const httpServer = http.createServer(function (req, res) {
  let urlPath;
  try {
    urlPath = decodeURIComponent(req.url.split('?')[0]);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad request');
    return;
  }
  if (urlPath.startsWith('/api/')) { handleApi(req, res, urlPath); return; }
  // Keep the existing communication runtime available to the React shell in
  // its persistent same-origin frame. Serve original client files directly;
  // the public root now serves the integrated React application.
  if (urlPath.startsWith('/__avcp_legacy/')) {
    const legacyPath = urlPath.slice('/__avcp_legacy'.length);
    const filePath = path.resolve(CLIENT_DIR, '.' + legacyPath);
    const relativePath = path.relative(CLIENT_DIR, filePath);
    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' }); res.end('Forbidden'); return;
    }
    fs.readFile(filePath, function (err, data) {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    });
    return;
  }
  // Compatibility route for links created during the foundation milestone.
  if (urlPath === '/foundation') urlPath = '/foundation/';
  if (urlPath.startsWith('/foundation/')) {
    const suffix = urlPath.slice('/foundation/'.length);
    let relativeBuildPath;
    if (!suffix || (req.headers.accept || '').includes('text/html') && !path.extname(suffix)) {
      relativeBuildPath = 'foundation/index.html';
    } else if (suffix.startsWith('assets/')) {
      relativeBuildPath = suffix;
    } else {
      relativeBuildPath = path.join('foundation', suffix);
    }
    const foundationDir = path.join(CLIENT_DIR, 'dist');
    const filePath = path.resolve(foundationDir, relativeBuildPath);
    const relativePath = path.relative(foundationDir, filePath);
    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }
    fs.readFile(filePath, function (err, data) {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      res.end(data);
    });
    return;
  }

  const distDir = path.join(CLIENT_DIR, 'dist');
  let filePath;
  if (urlPath.startsWith('/assets/')) {
    filePath = path.resolve(distDir, '.' + urlPath);
  } else if (urlPath === '/' || (req.headers.accept || '').includes('text/html') && !path.extname(urlPath)) {
    filePath = path.join(distDir, 'foundation', 'index.html');
  } else {
    // Retain original static resources such as the manifest and app icon.
    filePath = path.resolve(CLIENT_DIR, '.' + urlPath);
  }
  const staticRoot = urlPath.startsWith('/assets/') ? distDir : urlPath === '/' || (req.headers.accept || '').includes('text/html') && !path.extname(urlPath) ? distDir : CLIENT_DIR;
  const relativeStaticPath = path.relative(staticRoot, filePath);
  if (relativeStaticPath.startsWith('..') || path.isAbsolute(relativeStaticPath)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' }); res.end('Forbidden'); return;
  }

  fs.readFile(filePath, function (err, data) {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
});

// ---------- WebSocket signaling ----------

const wss = new WebSocket.Server({ server: httpServer, maxPayload: 320 * 1024 });
const rooms = new Map(); // roomId -> array of ws (max 2)

function sendJson(ws, obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function otherPeer(ws) {
  const peers = rooms.get(ws.room) || [];
  for (let i = 0; i < peers.length; i++) {
    if (peers[i] !== ws) return peers[i];
  }
  return null;
}

function handleVoiceChunk(ws, msg) {
  const target = otherPeer(ws);
  const payload = msg.payload;
  const chunkId = typeof msg.chunkId === 'string' ? msg.chunkId : msg.messageId;
  const attempt = Number.isInteger(msg.attempt) && msg.attempt > 0 ? msg.attempt : undefined;
  const voiceError = function (reason, notForwarded) {
    sendJson(ws, { type: 'voice-error', chunkId: chunkId, messageId: chunkId,
      attempt: attempt, notForwarded: notForwarded, message: reason });
  };
  if (!ws.room || (ws.productCallId && !ws.callId)) return;
  if (!target || target.readyState !== WebSocket.OPEN) {
    voiceError('Peer is not connected.', true);
    return;
  }
  if (typeof chunkId !== 'string' || chunkId.length > 128 ||
      !/^[a-zA-Z0-9_-]+$/.test(chunkId)) {
    voiceError('Invalid voice chunk ID.', true);
    return;
  }
  if (!payload || typeof payload !== 'object' ||
      !Number.isInteger(payload.seq) || payload.seq < 1 ||
      !Number.isFinite(payload.durationMs) || payload.durationMs <= 0 || payload.durationMs > 10000 ||
      typeof payload.mimeType !== 'string' ||
      !ALLOWED_AUDIO_TYPES.some(function (type) {
        return payload.mimeType === type || payload.mimeType.indexOf(type + ';') === 0;
      }) ||
      typeof payload.base64 !== 'string' || payload.base64.length > Math.ceil(MAX_VOICE_BYTES * 4 / 3) + 8 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.base64)) {
    voiceError('Invalid or oversized voice chunk.', true);
    return;
  }
  const data = Buffer.from(payload.base64, 'base64');
  if (!data.length || data.length > MAX_VOICE_BYTES || data.length !== payload.size) {
    voiceError('Voice chunk size validation failed.', true);
    return;
  }
  const forwarded = {
    type: 'voice-chunk',
    chunkId: chunkId,
    messageId: chunkId,
    attempt: attempt,
    payload: {
      seq: payload.seq,
      durationMs: payload.durationMs,
      mimeType: payload.mimeType,
      size: data.length,
      base64: payload.base64
    }
  };
  try {
    target.send(JSON.stringify(forwarded), function (err) {
      if (err) {
        voiceError('Could not forward the chunk to the peer.', false);
      } else {
        sendJson(ws, { type: 'voice-forwarded', chunkId: chunkId, messageId: chunkId,
          attempt: attempt });
      }
    });
  } catch (err) {
    voiceError('Could not forward the chunk to the peer.', false);
  }
}

function relayVoiceAck(ws, msg) {
  const chunkId = typeof msg.chunkId === 'string' ? msg.chunkId : msg.messageId;
  if (!ws.room || typeof chunkId !== 'string' || chunkId.length > 128) return;
  const target = otherPeer(ws);
  if (target) sendJson(target, { type: 'voice-ack', chunkId: chunkId, messageId: chunkId,
    attempt: Number.isInteger(msg.attempt) && msg.attempt > 0 ? msg.attempt : undefined });
}

function leaveRoom(ws) {
  if (!ws.room) return;
  const roomId = ws.room;
  const peers = rooms.get(roomId) || [];
  const remaining = peers.filter(function (p) { return p !== ws; });

  if (remaining.length === 0) {
    rooms.delete(roomId);
  } else {
    rooms.set(roomId, remaining);
  }
  ws.room = null;

  console.log('[room ' + roomId + '] peer left (' + remaining.length + '/' + MAX_PEERS + ')');
  remaining.forEach(function (p) { sendJson(p, { type: 'peer-left' }); });
}

function socketForUser(userId) { return productSockets.get(userId) || null; }

function handleProductMessage(ws, msg) {
  if (msg.type === 'product-auth') {
    if (ws.userId) { sendJson(ws, { type: 'product-error', message: 'This connection already has an identity.' }); ws.close(1008, 'Identity already set'); return; }
    const user = product.getUser(msg.token);
    if (!user) { sendJson(ws, { type: 'product-error', message: 'Device identity is not authorized.' }); ws.close(1008, 'Unauthorized'); return; }
    ws.userId = user.id;
    ws.deviceToken = msg.token;
    if (msg.lobby) productSockets.set(user.id, ws);
    sendJson(ws, { type: 'product-ready', user: product.publicUser(user), contacts: product.me(msg.token).contacts });
    (user.contacts || []).forEach(contactId => sendJson(ws, { type: 'presence', userId: contactId, online: productSockets.has(contactId) }));
    if (msg.lobby) sendPresence(user.id, true);
    return;
  }
  if (!ws.userId) return;
  if (msg.type === 'call-live') {
    const call = calls.get(String(msg.callId || ''));
    if (!call || expireCallIfDue(call) || !isRecoverableCall(call) || (ws.userId !== call.callerId && ws.userId !== call.recipientId)) return;
    if (call.participantSockets.get(ws.userId) !== ws) return;
    call.liveParticipants.add(ws.userId);
    call.reconnectDeadlines.delete(ws.userId);
    armReconnectExpiry(call);
    call.status = call.participantSockets.size === 2 && call.liveParticipants.size === 2 ? 'active' :
      (call.reconnectDeadlines.size ? 'reconnecting' : 'connecting');
    if (call.status === 'active' && !call.startedAt) call.startedAt = Date.now();
    const state = { type: 'call-live-state', callId: call.id, status: call.status,
      startedAt: call.startedAt, serverNow: Date.now() };
    sendJson(socketForUser(call.callerId), state);
    sendJson(socketForUser(call.recipientId), state);
    return;
  }
  if (msg.type === 'contact-added') return;
  if (msg.type === 'call-accept' || msg.type === 'call-reject' || msg.type === 'call-end') {
    const call = calls.get(String(msg.callId || ''));
    if (!call || (ws.userId !== call.callerId && ws.userId !== call.recipientId)) return;
    if (msg.type === 'call-accept' && ws.userId === call.recipientId && call.status === 'ringing') {
      clearTimeout(call.ringTimer); call.ringTimer = null;
      call.status = 'connecting';
      call.recipientContinuity = msg.continuityEnabled === true;
      sendJson(socketForUser(call.callerId), { type: 'call-accepted', call: { id: call.id,
        status: call.status, conversationId: call.conversationId,
        callerContinuity: call.callerContinuity, recipientContinuity: call.recipientContinuity } });
      sendJson(ws, { type: 'call-accepted-local', call: { id: call.id, status: call.status,
        room: call.room, conversationId: call.conversationId,
        callerContinuity: call.callerContinuity, recipientContinuity: call.recipientContinuity } });
    } else if (msg.type === 'call-reject' && ws.userId === call.recipientId && call.status === 'ringing') {
      const reason = msg.reason === 'busy' ? 'busy' : 'rejected';
      endCall(call, reason);
    } else if (msg.type === 'call-end') {
      endCall(call, msg.reason || 'ended');
    }
    return;
  }
  if (msg.type === 'join') {
    const call = calls.get(String(msg.callId || ''));
    if (!call || call.room !== msg.room || !isRecoverableCall(call) ||
        (ws.userId !== call.callerId && ws.userId !== call.recipientId)) {
      sendJson(ws, { type: 'error', message: 'This call is no longer available.' });
      return;
    }
    joinProductCall(ws, call);
    return;
  }
}

function joinRoom(ws, requestedRoom) {
  if (ws.room) return;
  const roomId = typeof requestedRoom === 'string' ? requestedRoom.trim() : '';
  if (!roomId || roomId.length > 64) { sendJson(ws, { type: 'error', message: 'Invalid room.' }); return; }
  if (Array.from(calls.values()).some(call => call.room === roomId && ['ringing', 'connecting', 'active'].includes(call.status)) && !ws.productCallId) {
    sendJson(ws, { type: 'error', message: 'This room belongs to an authorized AVCP call.' }); return;
  }
  const peers = rooms.get(roomId) || [];
  if (peers.length >= MAX_PEERS) { sendJson(ws, { type: 'room-full' }); return; }
  peers.push(ws); rooms.set(roomId, peers); ws.room = roomId;
  sendJson(ws, { type: 'joined', peers: peers.length - 1 });
  if (peers.length === 2) sendJson(peers[0], { type: 'peer-joined' });
}

wss.on('connection', function (ws) {
  ws.room = null;
  ws.isAlive = true;

  ws.on('pong', function () { ws.isAlive = true; });

  ws.on('message', function (raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      return; // ignore malformed messages
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'product-auth' || msg.type === 'call-accept' || msg.type === 'call-reject' || msg.type === 'call-end' || msg.type === 'call-live') { handleProductMessage(ws, msg); return; }
    if (msg.type === 'join') {
      // Product calls require identity and an accepted call. Legacy research rooms remain available.
      if (msg.callId) { handleProductMessage(ws, msg); return; }
      joinRoom(ws, msg.room); return;
    }

    if (RELAY_TYPES.indexOf(msg.type) !== -1) {
      if (!ws.room) return;
      const target = otherPeer(ws);
      if (target) sendJson(target, msg);
      return;
    }

    if (msg.type === 'voice-chunk') {
      handleVoiceChunk(ws, msg);
      return;
    }
    if (msg.type === 'voice-ack') {
      relayVoiceAck(ws, msg);
    }
  });

  ws.on('close', function () {
    leaveRoom(ws);
    markCallParticipantDisconnected(ws);
    if (ws.userId && productSockets.get(ws.userId) === ws) { productSockets.delete(ws.userId); sendPresence(ws.userId, false); }
  });
  ws.on('error', function (err) { console.log('WebSocket error: ' + err.message); });
});

// Heartbeat: ping every client; terminate any that did not answer the last ping.
// terminate() fires 'close', which runs leaveRoom() and notifies the other peer.
const heartbeat = setInterval(function () {
  wss.clients.forEach(function (ws) {
    if (ws.isAlive === false) {
      ws.terminate();
      return;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) { /* socket closing; ignore */ }
  });
}, HEARTBEAT_MS);

wss.on('close', function () { clearInterval(heartbeat); });

httpServer.listen(PORT, function () {
  console.log('Signaling + static server running at http://localhost:' + httpServer.address().port);
});
