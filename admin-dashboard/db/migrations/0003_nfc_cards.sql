-- 0003 — NFC patient cards (MIFARE DESFire EV3), roadmap Phase 2.
--
-- One row per card written at the issuing desk. The card carries the
-- soldier's signed credential (same text as the QR) and a record log tablets
-- append to. Keys are never stored here: each card's keys are derived from
-- master keys (server environment) and the card UID.
-- See CasevacMobile/CASEVAC_DOCS/NFC_CARD_FORMAT.md.

SET LOCAL search_path = casevac;

CREATE TABLE nfc_card (
  id                   uuid PRIMARY KEY,
  uid                  text NOT NULL CHECK (uid ~ '^[0-9A-F]{14}$'),   -- 7-byte UID, hex
  person_id            uuid NOT NULL REFERENCES person (id),
  credential_id        uuid NOT NULL REFERENCES identity_credential (id),
  credential_version   integer NOT NULL CHECK (credential_version >= 1),
  key_version          smallint NOT NULL CHECK (key_version BETWEEN 1 AND 255),
  status               text NOT NULL CHECK (status IN ('PENDING', 'ACTIVE', 'REPLACED', 'REVOKED')),
  prepared_at          timestamptz NOT NULL,
  prepared_by          text NOT NULL,
  issued_at            timestamptz,
  issued_by            text,
  revoked_at           timestamptz,
  revoked_by           text,
  revocation_reason    text,
  replaced_by_card_id  uuid REFERENCES nfc_card (id) DEFERRABLE INITIALLY DEFERRED,
  CHECK (status <> 'ACTIVE' OR (issued_at IS NOT NULL AND issued_by IS NOT NULL))
);
CREATE INDEX nfc_card_person ON nfc_card (person_id);
CREATE INDEX nfc_card_uid ON nfc_card (uid);
-- At most one active card per physical card and per soldier.
CREATE UNIQUE INDEX nfc_card_one_active_uid ON nfc_card (uid) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX nfc_card_one_active_person ON nfc_card (person_id) WHERE status = 'ACTIVE';

-- Card actions are audited like QR actions.
ALTER TABLE audit_event DROP CONSTRAINT audit_event_entity_type_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_entity_type_check
  CHECK (entity_type IN ('PERSON', 'CREDENTIAL', 'TEAM', 'SYSTEM', 'MOBILE_LOGIN', 'NFC_CARD'));
