'use strict';

// Static file server, WebSocket signaling relay, and transient voice-chunk relay.
// No adaptation logic or durable voice-message storage.
// Tunnel build: adds a ping/pong heartbeat so dead or idle sockets are detected.

const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PORT = process.env.PORT || 3000;
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const MAX_PEERS = 2;
const RELAY_TYPES = ['offer', 'answer', 'candidate', 'mode'];
const HEARTBEAT_MS = 25000;
const MAX_VOICE_BYTES = 192 * 1024;
const ALLOWED_AUDIO_TYPES = ['audio/webm', 'audio/ogg', 'audio/mp4'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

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
  if (urlPath === '/') urlPath = '/index.html';

  const filePath = path.normalize(path.join(CLIENT_DIR, urlPath));
  if (filePath.indexOf(CLIENT_DIR) !== 0) {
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
});

// ---------- WebSocket signaling ----------

const wss = new WebSocket.Server({ server: httpServer, maxPayload: 320 * 1024 });
const rooms = new Map(); // roomId -> array of ws (max 2)

function sendJson(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) {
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
  if (!ws.room) return;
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

    if (msg.type === 'join') {
      if (ws.room) return; // already in a room
      const roomId = typeof msg.room === 'string' ? msg.room.trim() : '';
      if (!roomId || roomId.length > 64) {
        sendJson(ws, { type: 'error', message: 'Invalid room name' });
        return;
      }
      const peers = rooms.get(roomId) || [];
      if (peers.length >= MAX_PEERS) {
        sendJson(ws, { type: 'room-full' });
        return;
      }

      peers.push(ws);
      rooms.set(roomId, peers);
      ws.room = roomId;
      console.log('[room ' + roomId + '] peer joined (' + peers.length + '/' + MAX_PEERS + ')');

      sendJson(ws, { type: 'joined', peers: peers.length - 1 });

      // The peer who was already waiting is told to create the offer.
      if (peers.length === 2) {
        const waiting = peers[0];
        sendJson(waiting, { type: 'peer-joined' });
      }
      return;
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

  ws.on('close', function () { leaveRoom(ws); });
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
  console.log('Signaling + static server running at http://localhost:' + PORT);
});
