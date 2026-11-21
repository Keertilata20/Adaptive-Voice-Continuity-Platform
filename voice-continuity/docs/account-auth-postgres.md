# AVCP account and PostgreSQL foundation

This milestone adds verified email/password accounts and a versioned PostgreSQL schema without replacing the existing calling engine.

## Current boundaries

- `users`, sessions, verification tokens and reset tokens are stored in PostgreSQL. Passwords use Node.js `scrypt`; only SHA-256 hashes of random session and email-action tokens are stored.
- A successful sign-in or email verification places an opaque session in an `HttpOnly`, `SameSite=Strict` cookie. Browser JavaScript cannot read it. Production cookies are `Secure` by default; local HTTP can use an insecure development cookie.
- The legacy communication runtime receives no password or session token. Same-origin REST requests and its same-origin WebSocket use the browser-managed cookie. The server maps the account UUID to the existing product identity, so contacts and call history can be shared across devices on the same server.
- PostgreSQL migration `001-account-foundation.sql` defines account, device, conversation, pairing, call and voice-message tables. The existing guest pairing/call-history and voice metadata services still use their existing JSON/file stores in this phase; the relational tables for those product records are not yet the active repositories. That is a remaining migration task, not a claim that those records are already in PostgreSQL.
- Existing guest identities remain in the guest store. There is deliberately no endpoint that accepts a guest token to claim an account. Those bearer tokens were stored in local storage and cannot prove the account owner; a safe import needs a separate, explicit ownership-confirmation flow. Until then, a user may continue using the old guest identity on that browser or pair the registered account as a new identity. Existing data is not deleted.
- The legacy `server/data.json` and `server/voice-messages/` stores remain server-local and are not multi-server safe. Do not run multiple AVCP server instances against them.

## Local PostgreSQL and email capture

The Node server reads environment variables directly; it does not load a `.env` file. Use PowerShell variables in the server terminal or your process manager. Example local development services (Docker Desktop must be running):

```powershell
docker run --name avcp-postgres -e POSTGRES_USER=avcp -e POSTGRES_PASSWORD=local-only-change-me -e POSTGRES_DB=avcp -p 5432:5432 -v avcp_pgdata:/var/lib/postgresql/data -d postgres:17-alpine
docker run --name avcp-mailpit -p 1025:1025 -p 8025:8025 -d axllent/mailpit
$env:DATABASE_URL = 'postgres://avcp:local-only-change-me@127.0.0.1:5432/avcp'
$env:APP_BASE_URL = 'http://localhost:3000'
$env:SMTP_HOST = '127.0.0.1'
$env:SMTP_PORT = '1025'
$env:SMTP_SECURE = 'false'
$env:MAIL_FROM = 'AVCP Local <no-reply@localhost>'
$env:AVCP_ALLOW_GUEST_IDENTITIES = 'true'
npm run db:migrate
npm start
```

Open Mailpit at `http://localhost:8025` to inspect verification and reset messages. These containers run locally; they do not create cloud services or incur hosting charges. If SMTP is not configured, account registration cannot deliver verification mail. The account record remains unverified and the UI offers a resend action after SMTP is configured.

Useful variables:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string; required for account endpoints and migrations. |
| `PGSSL=true` | Enable PostgreSQL TLS. `PGSSL_REJECT_UNAUTHORIZED=false` is available only for providers whose CA cannot be validated; prefer validated TLS. |
| `PG_POOL_MAX` | Maximum PostgreSQL pool size (default 10). |
| `APP_BASE_URL` | Public origin inserted into verification and reset links. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` | SMTP transport settings. |
| `SMTP_USER`, `SMTP_PASSWORD` | Optional SMTP credentials; never expose these to the browser. |
| `MAIL_FROM` | Sender address accepted by the mail service. |
| `AVCP_COOKIE_SECURE` | Force `Secure` cookies. Production already defaults to secure cookies. |
| `AVCP_EXPOSE_DEV_EMAIL_LINKS=true` | Include action links in local API responses for development only; production suppresses them. Prefer Mailpit. |
| `AVCP_ALLOW_GUEST_IDENTITIES` | Guest identity compatibility. Local development defaults to enabled; production defaults to disabled unless explicitly enabled. |
| `AVCP_ALLOW_LEGACY_RESEARCH_ROOMS=true` | Optional public production exception for unauthenticated research rooms; leave unset to require an authenticated product session. |
| `AVCP_DATA_FILE`, `AVCP_VOICE_DIR` | Existing guest/product JSON and audio-file locations. |

## Migration behavior

Run `npm run db:migrate` after setting `DATABASE_URL`. Migrations are ordered SQL files under `server/migrations/`, guarded by a PostgreSQL advisory lock, recorded by filename, and applied one file per transaction. Re-running is safe. There are no destructive down migrations; rollback means restore a database backup or apply a reviewed forward correction. PostgreSQL 13 or later is recommended for built-in `gen_random_uuid()`.

The initial schema uses UUID account identities and text IDs for conversations, calls and voice messages so legacy identifiers can be preserved during a later import. It includes foreign keys, uniqueness checks and inbox/history indexes. Audio bytes remain outside PostgreSQL.

## Authentication flow

```mermaid
sequenceDiagram
  participant Browser
  participant AVCP as Node server
  participant DB as PostgreSQL
  participant Mail as SMTP / Mailpit
  Browser->>AVCP: Register email, password, display name
  AVCP->>DB: Store scrypt hash + hashed, expiring verification token
  AVCP->>Mail: Send verification link
  Mail-->>Browser: User opens same-origin AVCP link
  Browser->>AVCP: Redeem one-time token
  AVCP->>DB: Mark email verified + create session row
  AVCP-->>Browser: HttpOnly session cookie
  Browser->>AVCP: REST and WebSocket requests with cookie
  AVCP->>DB: Resolve verified, unexpired, non-revoked session
```

## Remaining before an external beta

1. Move account pairing, conversations, call history and voice-message metadata from the current file stores to the relational tables, including an audited import and consistency checks.
2. Complete a safe, peer-confirmed legacy guest-data claim process; copied guest bearer tokens must not be sufficient.
3. Add database-backed integration tests for registration, verification, login, reset, revocation, ownership boundaries and migration behavior, then run them against a supported PostgreSQL version.
4. Review rate limiting for distributed deployments, configure email deliverability, and complete production security review, backup/restore, retention and operational monitoring.
5. Test account sign-in, pairing, calling, voice delivery and call history across two physical devices and a stable HTTPS hostname.

Automated browser/server tests are not a substitute for physical-device verification. No production deployment is performed by this milestone.
