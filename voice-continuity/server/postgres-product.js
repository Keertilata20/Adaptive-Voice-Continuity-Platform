'use strict';

const crypto = require('node:crypto');

function conversationIdFor(firstId, secondId) {
  return crypto.createHash('sha256').update([firstId, secondId].sort().join(':')).digest('hex');
}
function tokenHash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function safeUser(row) { return row ? { id: row.id, displayName: row.display_name === undefined ? row.displayName : row.display_name,
  createdAt: row.created_at === undefined ? row.createdAt : new Date(row.created_at).getTime() } : null; }
const date = value => new Date(Number(value));

function createPostgresProductStore(pool) {
  if (!pool) throw new Error('PostgreSQL is required for the product repository.');

  async function getUserById(id) {
    const result = await pool.query('SELECT id,display_name,created_at FROM product_identities WHERE id=$1', [id]);
    return result.rows[0] || null;
  }
  async function publicById(id) { return safeUser(await getUserById(id)); }
  async function getUser(token) {
    if (typeof token !== 'string') return null;
    const result = await pool.query('SELECT id,display_name,created_at FROM product_identities WHERE kind=\'guest\' AND guest_token_hash=$1', [tokenHash(token)]);
    return result.rows[0] || null;
  }
  async function ensureAccountUser(accountId, displayName) {
    if (typeof accountId !== 'string' || !/^[0-9a-f-]{36}$/i.test(accountId)) throw new Error('Invalid account identity.');
    const name = String(displayName || '').trim().slice(0, 48);
    if (!name) throw new Error('Choose a display name first.');
    const result = await pool.query(`INSERT INTO product_identities(id,kind,account_user_id,display_name,created_at)
      SELECT id,'account',id,$2,created_at FROM users WHERE id=$1
      ON CONFLICT(id) DO UPDATE SET display_name=EXCLUDED.display_name
        WHERE product_identities.kind='account' AND product_identities.account_user_id=EXCLUDED.account_user_id
      RETURNING id,display_name,created_at`, [accountId, name]);
    if (!result.rowCount) throw new Error('Account identity was not found.');
    return safeUser(result.rows[0]);
  }
  async function createUser(token, displayName) {
    if (typeof token !== 'string' || !/^[a-f0-9-]{32,40}$/i.test(token)) throw new Error('Invalid device credential');
    const name = String(displayName || '').trim().slice(0, 48);
    if (!name) throw new Error('Choose a display name first.');
    const hash = tokenHash(token);
    const found = await pool.query('SELECT id FROM product_identities WHERE kind=\'guest\' AND guest_token_hash=$1', [hash]);
    const id = found.rowCount ? found.rows[0].id : crypto.randomBytes(16).toString('hex');
    const result = await pool.query(`INSERT INTO product_identities(id,kind,guest_token_hash,display_name,created_at)
      VALUES($1,'guest',$2,$3,now()) ON CONFLICT(guest_token_hash) DO UPDATE SET display_name=EXCLUDED.display_name
      RETURNING id,display_name,created_at`, [id, hash, name]);
    return safeUser(result.rows[0]);
  }
  async function contactsFor(user) {
    if (!user) return [];
    const result = await pool.query(`SELECT i.id,i.display_name,i.created_at,p.conversation_id
      FROM product_pairings p JOIN product_identities i
        ON i.id=CASE WHEN p.identity_a=$1 THEN p.identity_b ELSE p.identity_a END
      WHERE p.identity_a=$1 OR p.identity_b=$1 ORDER BY i.created_at,i.id`, [user.id]);
    return result.rows.map(row => Object.assign(safeUser(row), { conversationId: row.conversation_id }));
  }
  async function meByIdentity(user) { return user ? { user: safeUser(user), contacts: await contactsFor(user) } : null; }
  async function me(token) { return meByIdentity(await getUser(token)); }
  async function meByUserId(id) { return meByIdentity(await getUserById(id)); }
  async function createInvitationFor(owner) {
    if (!owner) throw new Error('Sign in again to create an invitation.');
    const code = crypto.randomBytes(12).toString('base64url'), createdAt = Date.now(), expiresAt = createdAt + 30 * 60 * 1000;
    await pool.query('INSERT INTO product_invitations(code_hash,owner_id,created_at,expires_at) VALUES($1,$2,$3,$4)',
      [tokenHash(code), owner.id, date(createdAt), date(expiresAt)]);
    return { code, expiresAt };
  }
  async function createInvitation(token) { return createInvitationFor(await getUser(token)); }
  async function deleteInvitation(code, ownerId) {
    const result = await pool.query('DELETE FROM product_invitations WHERE code_hash=$1 AND owner_id=$2 AND expires_at>now() RETURNING code_hash', [tokenHash(String(code || '')), ownerId]);
    return !!result.rowCount;
  }
  async function pairFor(user, code) {
    if (!user) throw new Error('Sign in again to pair a contact.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(`SELECT code_hash,owner_id,created_at,expires_at FROM product_invitations
        WHERE code_hash=$1 AND consumed_at IS NULL FOR UPDATE`, [tokenHash(String(code || ''))]);
      const invite = result.rows[0];
      if (!invite || new Date(invite.expires_at).getTime() < Date.now() || invite.owner_id === user.id) {
        throw new Error('That invitation is invalid, expired, or belongs to this device.');
      }
      const ownerResult = await client.query('SELECT id,display_name,created_at FROM product_identities WHERE id=$1', [invite.owner_id]);
      const owner = ownerResult.rows[0];
      if (!owner) throw new Error('The invitation owner is unavailable.');
      const [a, b] = [user.id, owner.id].sort();
      const conversationId = conversationIdFor(a, b), createdAt = new Date();
      await client.query('INSERT INTO product_conversations(id,created_at) VALUES($1,$2) ON CONFLICT(id) DO NOTHING', [conversationId, createdAt]);
      await client.query('INSERT INTO product_conversation_participants(conversation_id,identity_id,joined_at) VALUES($1,$2,$3),($1,$4,$3) ON CONFLICT DO NOTHING', [conversationId, a, createdAt, b]);
      await client.query('INSERT INTO product_pairings(identity_a,identity_b,conversation_id,created_at) VALUES($1,$2,$3,$4) ON CONFLICT(identity_a,identity_b) DO NOTHING', [a, b, conversationId, createdAt]);
      await client.query('UPDATE product_invitations SET consumed_at=now() WHERE code_hash=$1', [invite.code_hash]);
      await client.query('COMMIT');
      const contact = safeUser(owner);
      return { user: safeUser(user), contact, contacts: await contactsFor(user) };
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  async function pair(token, code) { return pairFor(await getUser(token), code); }
  async function getContact(owner, contactId) {
    if (!owner) return null;
    const result = await pool.query(`SELECT i.* FROM product_pairings p JOIN product_identities i
      ON i.id=CASE WHEN p.identity_a=$1 THEN p.identity_b ELSE p.identity_a END
      WHERE (p.identity_a=$1 OR p.identity_b=$1) AND i.id=$2`, [owner.id, contactId]);
    return result.rows[0] || null;
  }
  async function getConversationMembers(user, conversationId) {
    if (!user) return null;
    const result = await pool.query(`SELECT i.id,i.display_name,i.created_at FROM product_conversations c
      JOIN product_conversation_participants mine ON mine.conversation_id=c.id AND mine.identity_id=$2
      JOIN product_conversation_participants other ON other.conversation_id=c.id AND other.identity_id<>$2
      JOIN product_identities i ON i.id=other.identity_id
      JOIN product_pairings p ON p.conversation_id=c.id
      WHERE c.id=$1`, [conversationId, user.id]);
    return result.rowCount === 1 ? [user, result.rows[0]] : null;
  }
  async function recordCallHistory(record) {
    if (!record || typeof record.id !== 'string' || !/^[a-f0-9]{32}$/.test(record.id) ||
        typeof record.conversationId !== 'string' || !/^[a-f0-9]{64}$/.test(record.conversationId)) throw new Error('Invalid call history record.');
    const [identityA, identityB] = [record.callerId, record.recipientId].sort();
    const membership = await pool.query('SELECT 1 FROM product_pairings WHERE conversation_id=$1 AND identity_a=$2 AND identity_b=$3',
      [record.conversationId, identityA, identityB]);
    if (!membership.rowCount) throw new Error('Call history participants do not own this conversation.');
    const result = await pool.query(`INSERT INTO product_call_history(id,conversation_id,caller_id,recipient_id,outcome,created_at,started_at,ended_at,duration_ms)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING RETURNING *`, [record.id, record.conversationId,
      record.callerId, record.recipientId, record.outcome, date(record.createdAt), record.startedAt ? date(record.startedAt) : null,
      date(record.endedAt), Number.isFinite(record.durationMs) && record.startedAt ? Math.max(0, record.durationMs) : null]);
    if (result.rowCount) return { record, duplicate: false };
    const existing = await pool.query('SELECT * FROM product_call_history WHERE id=$1', [record.id]);
    const row = existing.rows[0];
    if (!row || row.conversation_id !== record.conversationId || row.caller_id !== record.callerId || row.recipient_id !== record.recipientId ||
        row.outcome !== record.outcome || new Date(row.created_at).getTime() !== Number(record.createdAt) ||
        (row.started_at ? new Date(row.started_at).getTime() : null) !== (record.startedAt || null) ||
        new Date(row.ended_at).getTime() !== Number(record.endedAt) ||
        (row.duration_ms === null ? null : Number(row.duration_ms)) !== (Number.isFinite(record.durationMs) && record.startedAt ? Math.max(0,record.durationMs) : null)) {
      throw new Error('Call history ID conflicts with an existing record.');
    }
    return { record: row, duplicate: true };
  }
  async function callHistoryFor(userId) {
    const result = await pool.query(`SELECT c.*,i.id AS peer_id,i.display_name AS peer_name,i.created_at AS peer_created_at
      FROM product_call_history c JOIN product_identities i ON i.id=CASE WHEN c.caller_id=$1 THEN c.recipient_id ELSE c.caller_id END
      WHERE c.caller_id=$1 OR c.recipient_id=$1 ORDER BY c.ended_at DESC`, [userId]);
    return result.rows.map(row => ({ id: row.id, conversationId: row.conversation_id, callerId: row.caller_id,
      recipientId: row.recipient_id, outcome: row.outcome, createdAt: new Date(row.created_at).getTime(),
      startedAt: row.started_at ? new Date(row.started_at).getTime() : null, endedAt: new Date(row.ended_at).getTime(),
      durationMs: row.duration_ms === null ? null : Number(row.duration_ms), peer: { id: row.peer_id, displayName: row.peer_name, createdAt: new Date(row.peer_created_at).getTime() } }));
  }
  return { createUser, ensureAccountUser, me, meByUserId, createInvitation, createInvitationFor, deleteInvitation,
    pair, pairFor, getUser, getUserById, getContact, getConversationMembers, conversationIdFor,
    recordCallHistory, callHistoryFor, publicUser: safeUser, contactsFor };
}

module.exports = { createPostgresProductStore, conversationIdFor, tokenHash, safeUser };
