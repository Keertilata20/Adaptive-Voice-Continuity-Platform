# Product data in PostgreSQL

## Storage boundaries

When `DATABASE_URL` is configured, the Node server uses PostgreSQL for product identities, contacts/pairings, invitations, conversations, completed call history, and voice-message metadata. Verified account credentials and sessions remain in their existing PostgreSQL tables. Guest identities stay separate: the imported guest bearer credential is stored as a SHA-256 hash in `product_identities`, and it is never linked to a registered account. The voice audio remains in `AVCP_VOICE_DIR` as files; PostgreSQL stores its safe storage key, size and digest.

Without `DATABASE_URL`, the server retains the legacy JSON/file repositories for local compatibility. Do not remove `DATABASE_URL` or point the running application at stale JSON after it has accepted PostgreSQL writes.

Active calls, WebSocket presence and live signaling remain in process memory. AVCP must stay a single server instance. Stop new calls and wait for all active calls to end before running the importer or restarting during cutover.

If a call-history insert fails after a call ends, the server logs the record ID and retries with bounded backoff while that process remains alive. That retry queue is process-local; it is not a durable journal across a simultaneous server crash. Keep PostgreSQL healthy and verify call history during operational monitoring.

## Schema

Migration `002-product-principals.sql` is additive. It leaves migration 001 unchanged and adds `product_identities`, `product_invitations`, product conversation participants and pairings, product call history, product voice metadata, and `product_import_ledger`. Existing IDs and deterministic conversation hashes are preserved. Unknown legacy pairing/conversation timestamps remain NULL rather than being fabricated. Foreign keys use product identity IDs so guest and account principals can both participate.

## Import procedure

Configure `DATABASE_URL`, `AVCP_DATA_FILE`, and `AVCP_VOICE_DIR` to point to the exact local database and source files you intend to import. Do not start a second server against the same source files. First stop AVCP after the call list is empty, then:

```powershell
npm run db:migrate
npm run db:import-product
npm run db:import-product -- --apply
```

The first importer invocation is read-only preflight. It validates the JSON, reciprocal contact relationships, IDs, references, expiry values, and each unexpired audio file's size and SHA-256 digest. It writes a machine-readable report but no database rows or source-file changes. If preflight stops on an error, review the source before proceeding; the tool does not repair asymmetrical pairings or missing references.

The `--apply` invocation creates a uniquely named backup under `server/migration-backups/`, copies `data.json`, the complete voice directory, and verifies hashes for both JSON files and every `.audio` file. On Windows it removes inherited backup ACLs and grants access to the current user, SYSTEM and local Administrators. It then imports identities, relationships, calls and eligible voice metadata in one database transaction. Audio bytes remain in their original directory. Expired invitations and messages are excluded; expired audio files and unrelated/orphan files are preserved in the source and backup. Original message expiry timestamps are retained.

The machine-readable report is written to `server/product-import-report.json` (or `AVCP_IMPORT_REPORT`). It records snapshot hash, source counts, import counts, destination table counts, backup path/hash, and excluded/retained counts. The importer also records the source snapshot in `product_import_ledger`. A repeat with the exact same snapshot is a no-op. Any validation, ID, ownership or conflicting-record error aborts the transaction; the source and backup remain intact.

Backups and reports are ignored by Git. Treat backups as sensitive because the original legacy JSON includes guest bearer tokens. The new PostgreSQL identity table stores only hashes of those tokens.

## Cutover and recovery

After a clean import report, start one server with the same `DATABASE_URL` and `AVCP_VOICE_DIR`; configured PostgreSQL repositories become the only product write authority. Verify guest sign-in, account sign-in, pairings, calls, history, and voice send/receive before resuming normal use. Retain the source files and verified backup unchanged.

Before the application accepts PostgreSQL product writes, recovery can return to the previous release and source stores. After PostgreSQL writes begin, the original JSON is stale. Do not unset `DATABASE_URL` as a rollback. Stop the server and either restore a coordinated database plus audio backup or use a reviewed reconciliation/export process that preserves every post-cutover write. The importer is additive and does not overwrite the original stores.

The current server still uses process-local active calls and sockets, so this cutover does not enable multiple instances. Call-history and voice-message retention remains seven days for voice items; there is no claim of permanent audio storage.
