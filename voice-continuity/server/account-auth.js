'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);

const SESSION_COOKIE = 'avcp_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error('Enter a valid email address.'), { statusCode: 400 });
  return email;
}

function validatePassword(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128) throw Object.assign(new Error('Use a password between 12 and 128 characters.'), { statusCode: 400 });
  return value;
}

function hashToken(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function newToken() { return crypto.randomBytes(32).toString('base64url'); }
function publicUser(row) { return { id: row.id, email: row.email, displayName: row.display_name, emailVerified: !!row.email_verified_at }; }

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64, SCRYPT);
  return 'scrypt$' + SCRYPT.N + '$' + SCRYPT.r + '$' + SCRYPT.p + '$' + salt.toString('base64url') + '$' + Buffer.from(key).toString('base64url');
}

async function verifyPassword(password, encoded) {
  const [algorithm, n, r, p, saltText, hashText] = String(encoded || '').split('$');
  if (algorithm !== 'scrypt' || Number(n) !== SCRYPT.N || Number(r) !== SCRYPT.r || Number(p) !== SCRYPT.p) return false;
  try {
    const expected = Buffer.from(hashText, 'base64url');
    const actual = Buffer.from(await scrypt(password, Buffer.from(saltText, 'base64url'), expected.length, SCRYPT));
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (_) { return false; }
}

function cookieValue(header, name) {
  for (const piece of String(header || '').split(';')) {
    const pair = piece.trim().split('=');
    if (pair.shift() === name) { try { return decodeURIComponent(pair.join('=')); } catch (_) { return null; } }
  }
  return null;
}

function createAccountAuth(pool, mailer, options = {}) {
  if (!pool) throw new Error('PostgreSQL is required for account authentication.');
  const env = options.env || process.env;
  const configuredUrl = new URL(env.APP_BASE_URL || 'http://localhost:3000');
  if (configuredUrl.username || configuredUrl.password || configuredUrl.search || configuredUrl.hash || (configuredUrl.pathname && configuredUrl.pathname !== '/')) throw new Error('APP_BASE_URL must contain only the AVCP origin.');
  if (env.NODE_ENV === 'production' && configuredUrl.protocol !== 'https:') throw new Error('APP_BASE_URL must use HTTPS in production.');
  const appUrl = configuredUrl.origin;

  async function issueSession(userId, client = pool) {
    const token = newToken(), expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await client.query('INSERT INTO user_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)', [hashToken(token), userId, expiresAt]);
    return { token, expiresAt };
  }
  function verificationUrl(token) { return appUrl + '/?verify=' + encodeURIComponent(token); }
  function resetUrl(token) { return appUrl + '/?reset=' + encodeURIComponent(token); }

  return {
    async register({ email: rawEmail, password: rawPassword, displayName: rawName }) {
      const email = normalizeEmail(rawEmail), password = validatePassword(rawPassword);
      const displayName = typeof rawName === 'string' ? rawName.trim().slice(0, 48) : '';
      if (!displayName) throw Object.assign(new Error('Enter a display name.'), { statusCode: 400 });
      const passwordHash = await hashPassword(password), token = newToken(), client = await pool.connect();
      let user;
      try {
        await client.query('BEGIN');
        const result = await client.query('INSERT INTO users(email,password_hash,display_name) VALUES($1,$2,$3) RETURNING *', [email, passwordHash, displayName]);
        user = result.rows[0];
        await client.query('INSERT INTO email_verification_tokens(token_hash,user_id,expires_at) VALUES($1,$2,$3)', [hashToken(token), user.id, new Date(Date.now() + VERIFY_TTL_MS)]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') throw Object.assign(new Error('An account already exists for this email address.'), { statusCode: 409 });
        throw error;
      } finally { client.release(); }
      try { await mailer.sendVerification(email, verificationUrl(token)); }
      catch (error) { throw Object.assign(new Error('Your account was created, but the verification email could not be sent. Check SMTP settings or request another email.'), { statusCode: 503, accountCreated: true }); }
      return { user: publicUser(user), verificationUrl: env.NODE_ENV === 'production' ? undefined : (env.AVCP_EXPOSE_DEV_EMAIL_LINKS === 'true' ? verificationUrl(token) : undefined) };
    },

    async login({ email: rawEmail, password }) {
      const email = normalizeEmail(rawEmail);
      if (typeof password !== 'string' || password.length > 128) throw new Error('Email or password is incorrect.');
      const result = await pool.query('SELECT * FROM users WHERE lower(email)=lower($1)', [email]);
      const user = result.rows[0];
      if (!user || !(await verifyPassword(password, user.password_hash))) throw Object.assign(new Error('Email or password is incorrect.'), { statusCode: 401 });
      if (!user.email_verified_at) throw Object.assign(new Error('Verify your email before signing in. Check your inbox for the verification link.'), { statusCode: 403, unverified: true, email: user.email });
      const session = await issueSession(user.id);
      return { user: publicUser(user), ...session };
    },

    async verifyEmail(token) {
      if (typeof token !== 'string' || token.length < 32 || token.length > 128) throw Object.assign(new Error('This verification link is invalid or expired.'), { statusCode: 400 });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query('SELECT t.user_id,t.expires_at,t.consumed_at,u.* FROM email_verification_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1 FOR UPDATE OF t,u', [hashToken(token)]);
        const row = found.rows[0];
        if (!row || row.consumed_at || new Date(row.expires_at).getTime() < Date.now()) throw Object.assign(new Error('This verification link is invalid or expired.'), { statusCode: 400 });
        await client.query('UPDATE email_verification_tokens SET consumed_at=now() WHERE token_hash=$1', [hashToken(token)]);
        await client.query('UPDATE users SET email_verified_at=COALESCE(email_verified_at,now()),updated_at=now() WHERE id=$1', [row.user_id]);
        const session = await issueSession(row.user_id, client);
        const userResult = await client.query('SELECT * FROM users WHERE id=$1', [row.user_id]);
        await client.query('COMMIT');
        return { user: publicUser(userResult.rows[0]), ...session };
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },

    async requestPasswordReset(rawEmail) {
      let email;
      try { email = normalizeEmail(rawEmail); } catch (_) { return { accepted: true }; }
      const found = await pool.query('SELECT id FROM users WHERE lower(email)=lower($1) AND email_verified_at IS NOT NULL', [email]);
      if (!found.rowCount) return { accepted: true };
      const token = newToken(), client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('UPDATE password_reset_tokens SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL', [found.rows[0].id]);
        await client.query('INSERT INTO password_reset_tokens(token_hash,user_id,expires_at) VALUES($1,$2,$3)', [hashToken(token), found.rows[0].id, new Date(Date.now() + RESET_TTL_MS)]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      try { await mailer.sendPasswordReset(email, resetUrl(token)); }
      catch (error) { console.error('[email] Password reset delivery failed: ' + error.message); }
      return { accepted: true, resetUrl: env.NODE_ENV === 'production' ? undefined : (env.AVCP_EXPOSE_DEV_EMAIL_LINKS === 'true' ? resetUrl(token) : undefined) };
    },

    async resetPassword(token, rawPassword) {
      const passwordHash = await hashPassword(validatePassword(rawPassword));
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query('SELECT user_id,expires_at,consumed_at FROM password_reset_tokens WHERE token_hash=$1 FOR UPDATE', [hashToken(String(token || ''))]);
        const row = result.rows[0];
        if (!row || row.consumed_at || new Date(row.expires_at).getTime() < Date.now()) throw Object.assign(new Error('This password reset link is invalid or expired.'), { statusCode: 400 });
        await client.query('UPDATE password_reset_tokens SET consumed_at=now() WHERE token_hash=$1', [hashToken(String(token))]);
        await client.query('UPDATE users SET password_hash=$1,updated_at=now() WHERE id=$2', [passwordHash, row.user_id]);
        await client.query('UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [row.user_id]);
        await client.query('COMMIT');
        return { ok: true, userId: row.user_id };
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },

    async resendVerification(rawEmail) {
      let email; try { email = normalizeEmail(rawEmail); } catch (_) { return { accepted: true }; }
      const found = await pool.query('SELECT id,email_verified_at FROM users WHERE lower(email)=lower($1)', [email]);
      if (!found.rowCount || found.rows[0].email_verified_at) return { accepted: true };
      const token = newToken(), client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('UPDATE email_verification_tokens SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL', [found.rows[0].id]);
        await client.query('INSERT INTO email_verification_tokens(token_hash,user_id,expires_at) VALUES($1,$2,$3)', [hashToken(token), found.rows[0].id, new Date(Date.now() + VERIFY_TTL_MS)]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      await mailer.sendVerification(email, verificationUrl(token));
      return { accepted: true, verificationUrl: env.NODE_ENV === 'production' ? undefined : (env.AVCP_EXPOSE_DEV_EMAIL_LINKS === 'true' ? verificationUrl(token) : undefined) };
    },

    async sessionFromToken(token) {
      if (!token || token.length > 128) return null;
      const result = await pool.query('SELECT u.* FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.email_verified_at IS NOT NULL', [hashToken(token)]);
      return result.rows[0] ? publicUser(result.rows[0]) : null;
    },
    async sessionFromRequest(req) { return this.sessionFromToken(cookieValue(req.headers.cookie, SESSION_COOKIE)); },
    async updateDisplayName(userId, value) {
      const name = typeof value === 'string' ? value.trim().slice(0, 48) : '';
      if (!name) throw Object.assign(new Error('Enter a display name.'), { statusCode: 400 });
      const result = await pool.query('UPDATE users SET display_name=$1,updated_at=now() WHERE id=$2 AND email_verified_at IS NOT NULL RETURNING *', [name, userId]);
      if (!result.rowCount) throw Object.assign(new Error('The account could not be found.'), { statusCode: 404 });
      return publicUser(result.rows[0]);
    },
    async revokeSession(token) { if (token) await pool.query('UPDATE user_sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL', [hashToken(token)]); },
    cookie(token, expiresAt, secure) { return SESSION_COOKIE + '=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000)) + (secure ? '; Secure' : ''); },
    clearCookie(secure) { return SESSION_COOKIE + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' + (secure ? '; Secure' : ''); },
    tokenFromRequest(req) { return cookieValue(req.headers.cookie, SESSION_COOKIE); },
  };
}

module.exports = { createAccountAuth, hashPassword, verifyPassword, normalizeEmail, validatePassword, hashToken, SESSION_COOKIE };
