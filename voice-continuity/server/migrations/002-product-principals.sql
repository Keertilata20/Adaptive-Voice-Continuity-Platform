CREATE TABLE product_identities (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('guest','account')),
  account_user_id uuid UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
  guest_token_hash char(64) UNIQUE,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL,
  CHECK ((kind = 'guest' AND account_user_id IS NULL AND guest_token_hash IS NOT NULL) OR
         (kind = 'account' AND account_user_id IS NOT NULL AND guest_token_hash IS NULL))
);

CREATE TABLE product_invitations (
  code_hash char(64) PRIMARY KEY,
  owner_id text NOT NULL REFERENCES product_identities(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX product_invitations_owner ON product_invitations(owner_id, expires_at);

CREATE TABLE product_conversations (
  id text PRIMARY KEY,
  created_at timestamptz
);
CREATE TABLE product_conversation_participants (
  conversation_id text NOT NULL REFERENCES product_conversations(id) ON DELETE RESTRICT,
  identity_id text NOT NULL REFERENCES product_identities(id) ON DELETE RESTRICT,
  joined_at timestamptz,
  PRIMARY KEY (conversation_id, identity_id)
);
CREATE INDEX product_conversation_identity ON product_conversation_participants(identity_id, conversation_id);

CREATE TABLE product_pairings (
  identity_a text NOT NULL REFERENCES product_identities(id) ON DELETE RESTRICT,
  identity_b text NOT NULL REFERENCES product_identities(id) ON DELETE RESTRICT,
  conversation_id text NOT NULL UNIQUE REFERENCES product_conversations(id) ON DELETE RESTRICT,
  created_at timestamptz,
  PRIMARY KEY (identity_a, identity_b),
  CHECK (identity_a COLLATE "C" < identity_b COLLATE "C")
);
CREATE INDEX product_pairings_b ON product_pairings(identity_b, identity_a);

CREATE TABLE product_call_history (
  id text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES product_conversations(id) ON DELETE RESTRICT,
  caller_id text NOT NULL REFERENCES product_identities(id) ON DELETE RESTRICT,
  recipient_id text NOT NULL REFERENCES product_identities(id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK (outcome IN ('completed','missed','declined','busy','cancelled','failed')),
  created_at timestamptz NOT NULL,
  started_at timestamptz,
  ended_at timestamptz NOT NULL,
  duration_ms bigint CHECK (duration_ms IS NULL OR duration_ms >= 0),
  CHECK (caller_id <> recipient_id),
  CHECK ((started_at IS NULL AND duration_ms IS NULL) OR started_at IS NOT NULL),
  CHECK (ended_at >= created_at),
  CHECK (started_at IS NULL OR started_at >= created_at),
  CHECK (started_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX product_call_history_caller ON product_call_history(caller_id, ended_at DESC);
CREATE INDEX product_call_history_recipient ON product_call_history(recipient_id, ended_at DESC);

CREATE TABLE product_voice_messages (
  id text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES product_conversations(id) ON DELETE RESTRICT,
  sender_id text NOT NULL REFERENCES product_identities(id) ON DELETE RESTRICT,
  recipient_id text NOT NULL REFERENCES product_identities(id) ON DELETE RESTRICT,
  seq integer NOT NULL CHECK (seq > 0),
  duration_ms integer NOT NULL CHECK (duration_ms > 0),
  mime_type text NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size > 0),
  digest char(64) NOT NULL,
  audio_storage_key text NOT NULL UNIQUE,
  state text NOT NULL CHECK (state IN ('accepted','delivered')),
  created_at timestamptz NOT NULL,
  accepted_at timestamptz NOT NULL,
  delivered_at timestamptz,
  expires_at timestamptz NOT NULL,
  CHECK (sender_id <> recipient_id),
  CHECK (expires_at > accepted_at),
  CHECK ((state = 'accepted' AND delivered_at IS NULL) OR (state = 'delivered' AND delivered_at IS NOT NULL))
);
CREATE INDEX product_voice_inbox ON product_voice_messages(recipient_id, accepted_at DESC);
CREATE INDEX product_voice_outbox ON product_voice_messages(sender_id, accepted_at DESC);
CREATE INDEX product_voice_expiry ON product_voice_messages(expires_at);

CREATE TABLE product_import_ledger (
  source_key text NOT NULL,
  snapshot_sha256 char(64) NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  report jsonb NOT NULL,
  PRIMARY KEY (source_key, snapshot_sha256)
);
