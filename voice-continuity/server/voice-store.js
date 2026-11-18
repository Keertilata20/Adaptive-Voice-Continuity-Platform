'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_BYTES = 192 * 1024;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

function createVoiceStore(indexFile, audioDirectory, options) {
  options = options || {};
  const retentionMs = options.retentionMs || RETENTION_MS;
  let index = { messages: {} };
  try { index = Object.assign(index, JSON.parse(fs.readFileSync(indexFile, 'utf8'))); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }

  function persist() {
    fs.mkdirSync(path.dirname(indexFile), { recursive: true });
    fs.mkdirSync(audioDirectory, { recursive: true });
    const temp = indexFile + '.tmp';
    writeDurably(temp, Buffer.from(JSON.stringify(index, null, 2)));
    fs.renameSync(temp, indexFile);
  }
  function writeDurably(filename, bytes) {
    const fd = fs.openSync(filename, 'w', 0o600);
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
  }
  function audioPath(id) {
    if (!ID_PATTERN.test(id)) throw new Error('Invalid message ID.');
    return path.join(audioDirectory, id + '.audio');
  }
  function publicMessage(message) {
    const result = Object.assign({}, message);
    delete result.file;
    return result;
  }
  function purge(now) {
    now = now || Date.now();
    let changed = false;
    Object.keys(index.messages).forEach(id => {
      const message = index.messages[id];
      if (message.expiresAt > now) return;
      try { fs.unlinkSync(audioPath(id)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      delete index.messages[id]; changed = true;
    });
    if (changed) persist();
  }
  function put(input, bytes) {
    if (!ID_PATTERN.test(input.id)) throw new Error('Invalid message ID.');
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES) throw new Error('Voice message must be between 1 byte and 192 KiB.');
    purge();
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    const existing = index.messages[input.id];
    if (existing) {
      if (existing.conversationId !== input.conversationId || existing.senderId !== input.senderId || existing.digest !== digest) {
        const error = new Error('Message ID already exists with different content.'); error.statusCode = 409; throw error;
      }
      return { message: publicMessage(existing), duplicate: true };
    }
    const now = Date.now();
    const record = {
      id: input.id, conversationId: input.conversationId,
      senderId: input.senderId, recipientId: input.recipientId,
      seq: input.seq, durationMs: input.durationMs, mimeType: input.mimeType,
      size: bytes.length, digest, state: 'accepted', acceptedAt: now,
      createdAt: Number.isFinite(input.createdAt) ? Math.max(now - retentionMs, Math.min(now + 60000, input.createdAt)) : now,
      deliveredAt: null, expiresAt: now + retentionMs, file: input.id + '.audio'
    };
    fs.mkdirSync(audioDirectory, { recursive: true });
    const temp = audioPath(input.id) + '.tmp';
    try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    writeDurably(temp, bytes);
    fs.renameSync(temp, audioPath(input.id));
    index.messages[input.id] = record;
    try { persist(); }
    catch (error) {
      delete index.messages[input.id];
      try { fs.unlinkSync(audioPath(input.id)); } catch (_) {}
      throw error;
    }
    return { message: publicMessage(record), duplicate: false };
  }
  function listFor(userId, role) {
    purge();
    return Object.values(index.messages).filter(message => role === 'inbox' ? message.recipientId === userId : message.senderId === userId)
      .sort((a, b) => a.acceptedAt - b.acceptedAt).map(publicMessage);
  }
  function get(id) { purge(); const message = index.messages[id]; return message ? publicMessage(message) : null; }
  function getAudioPath(id) { const message = get(id); return message ? audioPath(message.id) : null; }
  function markDelivered(id, userId) {
    purge(); const message = index.messages[id];
    if (!message || message.recipientId !== userId) return null;
    if (message.state !== 'delivered') { message.state = 'delivered'; message.deliveredAt = Date.now(); persist(); }
    return publicMessage(message);
  }
  function remove(id, userId) {
    purge(); const message = index.messages[id];
    if (!message || (message.senderId !== userId && message.recipientId !== userId)) return false;
    delete index.messages[id]; persist();
    try { fs.unlinkSync(audioPath(id)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return true;
  }
  purge();
  return { put, listFor, get, getAudioPath, markDelivered, remove, purge, maxBytes: MAX_BYTES, retentionMs };
}

module.exports = { createVoiceStore, MAX_BYTES, RETENTION_MS };
