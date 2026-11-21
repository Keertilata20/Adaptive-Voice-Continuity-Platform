'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_BYTES = 192 * 1024;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const date = value => new Date(Number(value));
function createPostgresVoiceStore(pool, audioDirectory, options = {}) {
  const retentionMs = options.retentionMs || RETENTION_MS;
  function audioPath(key) {
    if (typeof key !== 'string' || !ID_PATTERN.test(key)) throw new Error('Invalid audio storage key.');
    return path.join(audioDirectory, key + '.audio');
  }
  function publicMessage(row) {
    return { id: row.id, conversationId: row.conversation_id, senderId: row.sender_id, recipientId: row.recipient_id,
      seq: row.seq, durationMs: row.duration_ms, mimeType: row.mime_type, size: row.byte_size,
      digest: row.digest, state: row.state, acceptedAt: new Date(row.accepted_at).getTime(),
      createdAt: new Date(row.created_at).getTime(), deliveredAt: row.delivered_at ? new Date(row.delivered_at).getTime() : null,
      expiresAt: new Date(row.expires_at).getTime() };
  }
  async function purge(now = Date.now()) {
    const expired = await pool.query('SELECT id,audio_storage_key FROM product_voice_messages WHERE expires_at <= $1', [date(now)]);
    for (const row of expired.rows) {
      const original=audioPath(row.audio_storage_key), staged=original+'.expiry-pending'; let moved=false;
      try { fs.renameSync(original,staged); moved=true; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      try {
        await pool.query('DELETE FROM product_voice_messages WHERE id=$1 AND expires_at <= $2', [row.id, date(now)]);
        if (moved) fs.unlinkSync(staged);
      } catch (error) {
        if (moved) { try { fs.renameSync(staged,original); } catch (_) {} }
        throw error;
      }
    }
  }
  async function put(input, bytes) {
    if (!ID_PATTERN.test(input.id)) throw new Error('Invalid message ID.');
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES) throw new Error('Voice message must be between 1 byte and 192 KiB.');
    await purge();
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    const client = await pool.connect(); let wroteFile = false, commitAttempted = false;
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['voice:' + input.id]);
      const existing = await client.query('SELECT * FROM product_voice_messages WHERE id=$1 FOR UPDATE', [input.id]);
      if (existing.rowCount) {
        const row = existing.rows[0];
        if (row.conversation_id !== input.conversationId || row.sender_id !== input.senderId || row.recipient_id !== input.recipientId ||
            row.seq !== input.seq || row.duration_ms !== input.durationMs || row.mime_type !== input.mimeType || row.digest.trim() !== digest) {
          const error = new Error('Message ID already exists with different content.'); error.statusCode = 409; throw error;
        }
        await client.query('COMMIT');
        return { message: publicMessage(row), duplicate: true };
      }
      const membership = await client.query(`SELECT 1 FROM product_pairings WHERE conversation_id=$1
        AND ((identity_a=$2 AND identity_b=$3) OR (identity_a=$3 AND identity_b=$2))`,
      [input.conversationId,input.senderId,input.recipientId]);
      if (!membership.rowCount) throw Object.assign(new Error('Voice message participants do not own this conversation.'), { statusCode: 403 });
      const createdAt = Number.isFinite(input.createdAt) ? Math.max(Date.now() - retentionMs, Math.min(Date.now() + 60000, input.createdAt)) : Date.now();
      const key = input.id, target = audioPath(key);
      fs.mkdirSync(audioDirectory, { recursive: true });
      const fd = fs.openSync(target, 'wx', 0o600); wroteFile = true;
      try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      const inserted = await client.query(`INSERT INTO product_voice_messages
        (id,conversation_id,sender_id,recipient_id,seq,duration_ms,mime_type,byte_size,digest,audio_storage_key,state,created_at,accepted_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'accepted',$11,now(),now()+($12 * interval '1 millisecond')) RETURNING *`,
      [input.id,input.conversationId,input.senderId,input.recipientId,input.seq,input.durationMs,input.mimeType,bytes.length,digest,key,date(createdAt),retentionMs]);
      commitAttempted = true;
      await client.query('COMMIT');
      return { message: publicMessage(inserted.rows[0]), duplicate: false };
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch (_) {}
      if (wroteFile) {
        let committed=false, outcomeKnown=!commitAttempted;
        if(commitAttempted){
          try {
            const confirmed=await pool.query('SELECT * FROM product_voice_messages WHERE id=$1',[input.id]);
            outcomeKnown=true;
            committed=!!confirmed.rowCount && confirmed.rows[0].digest.trim()===digest && confirmed.rows[0].audio_storage_key===input.id;
            if(committed)return{message:publicMessage(confirmed.rows[0]),duplicate:false};
          } catch (_) { /* Preserve the audio file if COMMIT outcome cannot be confirmed. */ }
        }
        if(outcomeKnown&&!committed){try{fs.unlinkSync(audioPath(input.id));}catch(_) {}}
      }
      throw error;
    } finally { client.release(); }
  }
  async function listFor(userId, role) {
    await purge();
    const column = role === 'inbox' ? 'recipient_id' : 'sender_id';
    const result = await pool.query(`SELECT * FROM product_voice_messages WHERE ${column}=$1 ORDER BY accepted_at`, [userId]);
    return result.rows.map(publicMessage);
  }
  async function get(id) {
    await purge(); const result = await pool.query('SELECT * FROM product_voice_messages WHERE id=$1', [id]);
    return result.rows[0] ? publicMessage(result.rows[0]) : null;
  }
  async function getAudioPath(id) {
    const result = await pool.query('SELECT audio_storage_key FROM product_voice_messages WHERE id=$1', [id]);
    return result.rows[0] ? audioPath(result.rows[0].audio_storage_key) : null;
  }
  async function markDelivered(id, userId) {
    await purge();
    const result = await pool.query(`UPDATE product_voice_messages SET state='delivered',delivered_at=COALESCE(delivered_at,now())
      WHERE id=$1 AND recipient_id=$2 RETURNING *`, [id,userId]);
    return result.rows[0] ? publicMessage(result.rows[0]) : null;
  }
  async function remove(id, userId) {
    await purge();
    const result = await pool.query('SELECT audio_storage_key FROM product_voice_messages WHERE id=$1 AND (sender_id=$2 OR recipient_id=$2)', [id,userId]);
    if (!result.rowCount) return false;
    const original = audioPath(result.rows[0].audio_storage_key), staged = original + '.delete-pending';
    let moved = false;
    try { fs.renameSync(original, staged); moved = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    try {
      await pool.query('DELETE FROM product_voice_messages WHERE id=$1 AND (sender_id=$2 OR recipient_id=$2)', [id,userId]);
      if (moved) fs.unlinkSync(staged);
      return true;
    } catch (error) {
      if (moved) { try { fs.renameSync(staged, original); } catch (_) {} }
      throw error;
    }
  }
  async function messageFor(id, userId) {
    const result = await pool.query('SELECT * FROM product_voice_messages WHERE id=$1 AND (sender_id=$2 OR recipient_id=$2)', [id,userId]);
    return result.rows[0] ? publicMessage(result.rows[0]) : null;
  }
  return { put, listFor, get, getAudioPath, markDelivered, remove, purge, messageFor, maxBytes: MAX_BYTES, retentionMs };
}

module.exports = { createPostgresVoiceStore, MAX_BYTES, RETENTION_MS };
