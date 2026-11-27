-- 0002 — Sync: tablets (devices) and the clinical event log.
--
-- Field data arrives from tablets as signed, append-only events (see the
-- "CASEVAC Data Schema & Sync Design" doc and src/lib/sync/). The server only
-- stores events; it never edits or merges them. Projections for dashboards
-- come in a later migration.

SET LOCAL search_path = casevac;

-- One row per tablet. The tablet makes its own UUID and Ed25519 key pair and
-- registers both at an online sign-in.
CREATE TABLE device (
  device_id          uuid PRIMARY KEY,
  public_key         bytea NOT NULL UNIQUE CHECK (octet_length(public_key) = 32),  -- raw Ed25519
  unit               text NOT NULL,                     -- unit of the medic who last signed in on it
  label              text,                              -- e.g. "Samsung SM-X200 (android 34)"
  registered_by      text NOT NULL,                     -- user ID, e.g. MED-00001
  registered_at      timestamptz NOT NULL DEFAULT now(),
  last_signed_in_by  text,
  last_seen_at       timestamptz,
  revoked_at         timestamptz,
  revoked_by         text,
  revocation_reason  text
);
CREATE INDEX device_unit ON device (unit);

-- Append-only clinical events. Envelope fields mirror the tablet's; the
-- signature covers all of them (canonical JSON, see src/lib/sync/canonical.ts).
CREATE TABLE event (
  server_seq    bigint GENERATED ALWAYS AS IDENTITY UNIQUE,   -- pull cursor
  event_id      uuid PRIMARY KEY,
  casualty_id   uuid NOT NULL,
  episode_id    uuid,
  type          text NOT NULL CHECK (type ~ '^[a-z][a-z_]*\.[a-z][a-z_]*$'),
  schema_v      integer NOT NULL CHECK (schema_v BETWEEN 1 AND 1000),
  payload       jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  supersedes    uuid[] NOT NULL DEFAULT '{}',
  author_id     text NOT NULL,
  facility      text NOT NULL CHECK (facility IN ('RAP', 'ADS', 'FSC')),
  device_id     uuid NOT NULL REFERENCES device (device_id),  -- the tablet that wrote and signed it
  device_seq    bigint NOT NULL CHECK (device_seq >= 1),
  recorded_at   timestamptz NOT NULL,                         -- tablet clock; audit only
  signature     bytea NOT NULL CHECK (octet_length(signature) = 64),
  received_at   timestamptz NOT NULL DEFAULT now(),
  received_via  uuid NOT NULL REFERENCES device (device_id),  -- the tablet that pushed it
  UNIQUE (device_id, device_seq)
);
CREATE INDEX event_casualty ON event (casualty_id, server_seq);
CREATE INDEX event_episode ON event (episode_id, server_seq) WHERE episode_id IS NOT NULL;
CREATE INDEX event_received_via ON event (received_via);

-- The app may add events and read them, never change or delete them.
DO $$
DECLARE grantee_name text;
BEGIN
  FOR grantee_name IN
    SELECT DISTINCT grantee FROM information_schema.role_table_grants
    WHERE table_schema = 'casevac' AND table_name = 'event'
      AND privilege_type IN ('UPDATE', 'DELETE') AND grantee <> current_user
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE ON casevac.event FROM %I', grantee_name);
  END LOOP;
END $$;
