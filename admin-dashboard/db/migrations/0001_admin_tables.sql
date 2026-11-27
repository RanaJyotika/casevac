-- 0001 — Admin tables.
--
-- One table per collection of today's DatabaseSnapshot
-- (src/lib/domain/types.ts), so a PostgreSQL repository can implement
-- CasevacRepository with the same behaviour as the JSON demo store:
--   persons → person · credentials → identity_credential
--   teams → medical_team + team_member · mobileAccounts → mobile_login_account
--   adminPasskeys → admin_passkey · auditLog → audit_event
--   counters → display_counter
-- Timestamps are timestamptz (the app reads and writes ISO-8601 strings).
-- Field data (casualties, events, transfers) comes in a later migration.

SET LOCAL search_path = casevac;

CREATE TABLE person (
  id              uuid PRIMARY KEY,
  display_id      text NOT NULL UNIQUE,                 -- PAT-00001, MED-00001 …
  category        text NOT NULL CHECK (category IN ('SOLDIER', 'MEDIC', 'DOCTOR', 'STAFF')),
  full_name       text NOT NULL,
  service_number  text NOT NULL UNIQUE,                 -- stored trimmed and upper-case
  rank            text NOT NULL,
  unit            text NOT NULL,
  contact_phone   text NOT NULL DEFAULT '',
  status          text NOT NULL CHECK (status IN ('ACTIVE', 'INACTIVE')),
  registered_at   timestamptz NOT NULL,
  updated_at      timestamptz NOT NULL,
  registered_by   text NOT NULL,
  soldier         jsonb,                                -- SoldierDetails (category SOLDIER)
  staff           jsonb,                                -- StaffDetails (MEDIC, DOCTOR, STAFF)
  CONSTRAINT person_details_match_category CHECK (
    (category = 'SOLDIER' AND soldier IS NOT NULL AND staff IS NULL)
    OR (category <> 'SOLDIER' AND staff IS NOT NULL AND soldier IS NULL)
  )
);
CREATE INDEX person_category ON person (category);

CREATE TABLE identity_credential (
  id                         uuid PRIMARY KEY,           -- carried in v2 QR payloads
  person_id                  uuid NOT NULL REFERENCES person (id) DEFERRABLE INITIALLY DEFERRED,
  method                     text NOT NULL CHECK (method IN ('QR', 'NFC')),
  format_version             smallint NOT NULL CHECK (format_version IN (1, 2)),
  key_id                     text,                       -- issuer key for v2; null on legacy v1
  token                      text NOT NULL UNIQUE,
  payload                    text NOT NULL,              -- exact QR content
  version                    integer NOT NULL CHECK (version >= 1),
  status                     text NOT NULL CHECK (status IN ('ACTIVE', 'REVOKED', 'REPLACED')),
  issued_at                  timestamptz NOT NULL,
  issued_by                  text NOT NULL,
  wristband_issued_at        timestamptz,
  wristband_issued_by        text,
  revoked_at                 timestamptz,
  revoked_by                 text,
  revocation_reason          text,
  replaced_by_credential_id  uuid REFERENCES identity_credential (id) DEFERRABLE INITIALLY DEFERRED,
  print_count                integer NOT NULL DEFAULT 0 CHECK (print_count >= 0),
  last_printed_at            timestamptz
);
CREATE INDEX identity_credential_person ON identity_credential (person_id);
-- At most one ACTIVE credential per person (same rule as the JSON store).
CREATE UNIQUE INDEX identity_credential_one_active
  ON identity_credential (person_id) WHERE status = 'ACTIVE';

CREATE TABLE medical_team (
  id           uuid PRIMARY KEY,
  team_code    text NOT NULL UNIQUE,                      -- TEAM-001 …
  name         text NOT NULL,
  unit         text NOT NULL,
  description  text NOT NULL DEFAULT '',
  leader_id    uuid REFERENCES person (id) DEFERRABLE INITIALLY DEFERRED,
  status       text NOT NULL CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_at   timestamptz NOT NULL,
  updated_at   timestamptz NOT NULL
);

-- MedicalTeam.memberIds, in order.
CREATE TABLE team_member (
  team_id    uuid NOT NULL REFERENCES medical_team (id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  person_id  uuid NOT NULL REFERENCES person (id) DEFERRABLE INITIALLY DEFERRED,
  position   integer NOT NULL,
  PRIMARY KEY (team_id, person_id)
);
CREATE INDEX team_member_person ON team_member (person_id);

CREATE TABLE mobile_login_account (
  id                     uuid PRIMARY KEY,
  person_id              uuid NOT NULL REFERENCES person (id) DEFERRABLE INITIALLY DEFERRED,
  user_id                text NOT NULL,                  -- MED-00001, upper-case
  password_hash          text NOT NULL,                  -- scrypt
  password_salt          text NOT NULL,
  password_vault         text,                           -- AES-256-GCM copy; dashboard only
  status                 text NOT NULL CHECK (status IN ('PENDING_FIRST_LOGIN', 'ACTIVATED', 'REVOKED')),
  station                text CHECK (station IN ('RAP', 'ADS')),
  last_station           text CHECK (last_station IN ('RAP', 'ADS')),
  issued_at              timestamptz NOT NULL,
  issued_by              text NOT NULL,
  first_login_at         timestamptz,
  last_online_login_at   timestamptz,
  last_offline_login_at  timestamptz,
  online_login_count     integer NOT NULL DEFAULT 0 CHECK (online_login_count >= 0),
  offline_login_count    integer NOT NULL DEFAULT 0 CHECK (offline_login_count >= 0),
  last_device            text,
  revoked_at             timestamptz,
  revoked_by             text,
  revocation_reason      text
);
-- A user ID, and a person, can each have only one live (non-revoked) account.
CREATE UNIQUE INDEX mobile_login_account_live_user_id
  ON mobile_login_account (user_id) WHERE status <> 'REVOKED';
CREATE UNIQUE INDEX mobile_login_account_live_person
  ON mobile_login_account (person_id) WHERE status <> 'REVOKED';
CREATE INDEX mobile_login_account_user_id ON mobile_login_account (user_id, issued_at);

CREATE TABLE admin_passkey (
  id            text PRIMARY KEY,                         -- WebAuthn credential ID, base64url
  admin_id      text NOT NULL,
  public_key    text NOT NULL,                            -- SPKI DER, base64url
  algorithm     integer NOT NULL,                         -- COSE: -7, -257, -8
  sign_count    bigint NOT NULL DEFAULT 0,
  label         text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL,
  last_used_at  timestamptz
);
CREATE INDEX admin_passkey_admin ON admin_passkey (admin_id);

CREATE TABLE audit_event (
  seq          bigint GENERATED ALWAYS AS IDENTITY UNIQUE, -- insertion order
  id           uuid PRIMARY KEY,
  at           timestamptz NOT NULL,
  actor_id     text NOT NULL,
  action       text NOT NULL,
  entity_type  text NOT NULL CHECK (entity_type IN ('PERSON', 'CREDENTIAL', 'TEAM', 'SYSTEM', 'MOBILE_LOGIN')),
  entity_id    text,
  summary      text NOT NULL                              -- IDs only; no medical details
);

-- Display-ID counters (DatabaseSnapshot.counters). A row per key, updated
-- inside the caller's transaction, so a rolled-back registration does not
-- skip a number (a SEQUENCE would).
CREATE TABLE display_counter (
  key    text PRIMARY KEY CHECK (key IN ('SOLDIER', 'MEDIC', 'DOCTOR', 'STAFF', 'TEAM')),
  value  integer NOT NULL DEFAULT 0 CHECK (value >= 0)
);
INSERT INTO display_counter (key) VALUES ('SOLDIER'), ('MEDIC'), ('DOCTOR'), ('STAFF'), ('TEAM');

-- The audit log is append-only for the app: take back UPDATE and DELETE from
-- every role that got them through the schema's default privileges.
DO $$
DECLARE grantee_name text;
BEGIN
  FOR grantee_name IN
    SELECT DISTINCT grantee FROM information_schema.role_table_grants
    WHERE table_schema = 'casevac' AND table_name = 'audit_event'
      AND privilege_type IN ('UPDATE', 'DELETE') AND grantee <> current_user
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE ON casevac.audit_event FROM %I', grantee_name);
  END LOOP;
END $$;
