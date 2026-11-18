'use strict';

// Small persistent product service for guest identities, pairing and call state.
// Audio and research/evaluation data remain outside this service.
const fs = require('fs');
const crypto = require('crypto');

function conversationIdFor(firstId, secondId) {
  return crypto.createHash('sha256').update([firstId, secondId].sort().join(':')).digest('hex');
}

function createProductStore(filename) {
  let state = { users: {}, tokens: {}, invitations: {}, calls: {} };
  try {
    state = Object.assign(state, JSON.parse(fs.readFileSync(filename, 'utf8')));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  function persist() {
    fs.mkdirSync(require('path').dirname(filename), { recursive: true });
    const temp = filename + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(temp, filename);
  }
  const id = () => crypto.randomBytes(16).toString('hex');
  const safeUser = user => ({ id: user.id, displayName: user.displayName, createdAt: user.createdAt });
  function userForToken(token) { const uid = state.tokens[token]; return uid && state.users[uid]; }
  function contactsFor(user) {
    return (user.contacts || []).map(uid => state.users[uid]).filter(Boolean).map(contact =>
      Object.assign(safeUser(contact), { conversationId: conversationIdFor(user.id, contact.id) }));
  }
  function createUser(token, displayName) {
    if (typeof token !== 'string' || !/^[a-f0-9-]{32,40}$/i.test(token)) throw new Error('Invalid device credential');
    let user = userForToken(token);
    const name = String(displayName || '').trim().slice(0, 48);
    if (!name) throw new Error('Choose a display name first.');
    if (!user) {
      user = { id: id(), displayName: name, createdAt: Date.now(), contacts: [] };
      state.users[user.id] = user;
      state.tokens[token] = user.id;
    } else user.displayName = name;
    persist();
    return safeUser(user);
  }
  function me(token) {
    const user = userForToken(token);
    if (!user) return null;
    return { user: safeUser(user), contacts: contactsFor(user) };
  }
  function createInvitation(token) {
    const owner = userForToken(token);
    if (!owner) throw new Error('Sign in again to create an invitation.');
    const code = crypto.randomBytes(12).toString('base64url');
    state.invitations[code] = { code, ownerId: owner.id, createdAt: Date.now(), expiresAt: Date.now() + 30 * 60 * 1000 };
    persist();
    return { code, expiresAt: state.invitations[code].expiresAt };
  }
  function pair(token, code) {
    const user = userForToken(token), invite = state.invitations[String(code || '')];
    if (!user) throw new Error('Sign in again to pair a contact.');
    if (!invite || invite.expiresAt < Date.now() || invite.ownerId === user.id) throw new Error('That invitation is invalid, expired, or belongs to this device.');
    const owner = state.users[invite.ownerId];
    if (!owner) throw new Error('The invitation owner is unavailable.');
    user.contacts = user.contacts || [];
    owner.contacts = owner.contacts || [];
    if (!user.contacts.includes(owner.id)) user.contacts.push(owner.id);
    if (!owner.contacts.includes(user.id)) owner.contacts.push(user.id);
    delete state.invitations[invite.code];
    persist();
    return { user: safeUser(user), contact: safeUser(owner), contacts: contactsFor(user) };
  }
  function getUser(token) { return userForToken(token) || null; }
  function getContact(owner, contactId) {
    if (!owner || !(owner.contacts || []).includes(contactId)) return null;
    return state.users[contactId] || null;
  }
  function getConversationMembers(user, conversationId) {
    if (!user) return null;
    for (const contactId of (user.contacts || [])) {
      if (conversationIdFor(user.id, contactId) === conversationId && state.users[contactId]) {
        return [user, state.users[contactId]];
      }
    }
    return null;
  }
  function publicUser(user) { return user && safeUser(user); }
  return { createUser, me, createInvitation, pair, getUser, getContact,
    getConversationMembers, conversationIdFor, publicUser, state, persist };
}

module.exports = { createProductStore };
