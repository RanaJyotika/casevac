-- 0004 — Medics can change their own app password.
--
-- When a medic sets their own password on the tablet, the dashboard records
-- when, and drops its encrypted copy (password_vault): a password the medic
-- chose is theirs alone. Admins can still reset it (a new generated password).

SET LOCAL search_path = casevac;

ALTER TABLE mobile_login_account ADD COLUMN password_changed_at timestamptz;
