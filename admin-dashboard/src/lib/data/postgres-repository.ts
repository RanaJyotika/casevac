/**
 * PostgreSQL implementation of CasevacRepository (CASEVAC_DATA_SOURCE=backend).
 *
 * Tables: db/migrations/0001_admin_tables.sql. Connects as the app role
 * (DATABASE_URL), which can read and write every admin table but can only
 * insert into the audit log.
 *
 * Transactions run SERIALIZABLE and are retried on serialisation failures and
 * deadlocks, so services see the same one-at-a-time behaviour as the JSON demo
 * store (check-then-write logic stays correct under concurrent requests).
 * Constraint violations surface as errors, as they do in the JSON store.
 */
import pg from "pg";
import type {
  AdminPasskey,
  AuditEvent,
  DatabaseSnapshot,
  IdentityCredential,
  MedicalTeam,
  MobileLoginAccount,
  NfcCard,
  PersonRecord,
  SequenceKey,
  SoldierDetails,
  StaffDetails,
} from "../domain/types";
import { describeTarget, poolFor } from "./pg-pool";
import type { CasevacRepository, RepositoryWriter } from "./repository";

/* ------------------------------ Helpers ------------------------------ */

interface Queryable {
  query<R extends pg.QueryResultRow>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
}

type Timestamp = Date | string | null;

const iso = (value: Timestamp): string | null => (value == null ? null : new Date(value).toISOString());
const isoRequired = (value: Timestamp): string => new Date(value as Date | string).toISOString();

function insertSql(table: string, columns: readonly string[]): string {
  return `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`;
}

/** UPDATE … WHERE <first column> = $1 (the first column is the primary key). */
function updateSql(table: string, columns: readonly string[]): string {
  const sets = columns.slice(1).map((c, i) => `${c} = $${i + 2}`);
  return `UPDATE ${table} SET ${sets.join(", ")} WHERE ${columns[0]} = $1`;
}

async function updateOne(db: Queryable, sql: string, values: unknown[], label: string): Promise<void> {
  const result = await db.query(sql, values);
  if (result.rowCount === 0) throw new Error(`Cannot update missing ${label}`);
}

/* ------------------------------- Person ------------------------------ */

const PERSON_COLUMNS = [
  "id", "display_id", "category", "full_name", "service_number", "rank", "unit",
  "contact_phone", "status", "registered_at", "updated_at", "registered_by", "soldier", "staff",
] as const;

interface PersonRow {
  id: string;
  display_id: string;
  category: PersonRecord["category"];
  full_name: string;
  service_number: string;
  rank: string;
  unit: string;
  contact_phone: string;
  status: PersonRecord["status"];
  registered_at: Timestamp;
  updated_at: Timestamp;
  registered_by: string;
  soldier: SoldierDetails | null;
  staff: StaffDetails | null;
}

function personFromRow(r: PersonRow): PersonRecord {
  const base = {
    id: r.id,
    displayId: r.display_id,
    fullName: r.full_name,
    serviceNumber: r.service_number,
    rank: r.rank,
    unit: r.unit,
    contactPhone: r.contact_phone,
    status: r.status,
    registeredAt: isoRequired(r.registered_at),
    updatedAt: isoRequired(r.updated_at),
    registeredBy: r.registered_by,
  };
  return r.category === "SOLDIER"
    ? { ...base, category: "SOLDIER", soldier: r.soldier as SoldierDetails }
    : { ...base, category: r.category, staff: r.staff as StaffDetails };
}

function personValues(p: PersonRecord): unknown[] {
  return [
    p.id, p.displayId, p.category, p.fullName, p.serviceNumber, p.rank, p.unit,
    p.contactPhone, p.status, p.registeredAt, p.updatedAt, p.registeredBy,
    p.category === "SOLDIER" ? JSON.stringify(p.soldier) : null,
    p.category === "SOLDIER" ? null : JSON.stringify(p.staff),
  ];
}

/* ----------------------------- Credential ---------------------------- */

const CREDENTIAL_COLUMNS = [
  "id", "person_id", "method", "format_version", "key_id", "token", "payload", "version", "status",
  "issued_at", "issued_by", "wristband_issued_at", "wristband_issued_by", "revoked_at", "revoked_by",
  "revocation_reason", "replaced_by_credential_id", "print_count", "last_printed_at",
] as const;

interface CredentialRow {
  id: string;
  person_id: string;
  method: IdentityCredential["method"];
  format_version: number;
  key_id: string | null;
  token: string;
  payload: string;
  version: number;
  status: IdentityCredential["status"];
  issued_at: Timestamp;
  issued_by: string;
  wristband_issued_at: Timestamp;
  wristband_issued_by: string | null;
  revoked_at: Timestamp;
  revoked_by: string | null;
  revocation_reason: string | null;
  replaced_by_credential_id: string | null;
  print_count: number;
  last_printed_at: Timestamp;
}

function credentialFromRow(r: CredentialRow): IdentityCredential {
  return {
    id: r.id,
    personId: r.person_id,
    method: r.method,
    formatVersion: r.format_version as IdentityCredential["formatVersion"],
    ...(r.key_id ? { keyId: r.key_id } : {}),
    token: r.token,
    payload: r.payload,
    version: r.version,
    status: r.status,
    issuedAt: isoRequired(r.issued_at),
    issuedBy: r.issued_by,
    wristbandIssuedAt: iso(r.wristband_issued_at),
    wristbandIssuedBy: r.wristband_issued_by,
    revokedAt: iso(r.revoked_at),
    revokedBy: r.revoked_by,
    revocationReason: r.revocation_reason,
    replacedByCredentialId: r.replaced_by_credential_id,
    printCount: r.print_count,
    lastPrintedAt: iso(r.last_printed_at),
  };
}

function credentialValues(c: IdentityCredential): unknown[] {
  return [
    c.id, c.personId, c.method, c.formatVersion, c.keyId ?? null, c.token, c.payload, c.version, c.status,
    c.issuedAt, c.issuedBy, c.wristbandIssuedAt, c.wristbandIssuedBy, c.revokedAt, c.revokedBy,
    c.revocationReason, c.replacedByCredentialId, c.printCount, c.lastPrintedAt,
  ];
}

/* -------------------------------- Team ------------------------------- */

const TEAM_COLUMNS = [
  "id", "team_code", "name", "unit", "description", "leader_id", "status", "created_at", "updated_at",
] as const;

const TEAM_SELECT = `
  SELECT t.*,
         ARRAY(SELECT m.person_id::text FROM team_member m WHERE m.team_id = t.id ORDER BY m.position) AS member_ids
  FROM medical_team t`;

interface TeamRow {
  id: string;
  team_code: string;
  name: string;
  unit: string;
  description: string;
  leader_id: string | null;
  status: MedicalTeam["status"];
  created_at: Timestamp;
  updated_at: Timestamp;
  member_ids: string[];
}

function teamFromRow(r: TeamRow): MedicalTeam {
  return {
    id: r.id,
    teamCode: r.team_code,
    name: r.name,
    unit: r.unit,
    description: r.description,
    leaderId: r.leader_id,
    memberIds: r.member_ids,
    status: r.status,
    createdAt: isoRequired(r.created_at),
    updatedAt: isoRequired(r.updated_at),
  };
}

function teamValues(t: MedicalTeam): unknown[] {
  return [t.id, t.teamCode, t.name, t.unit, t.description, t.leaderId, t.status, t.createdAt, t.updatedAt];
}

async function writeTeamMembers(db: Queryable, team: MedicalTeam): Promise<void> {
  await db.query("DELETE FROM team_member WHERE team_id = $1", [team.id]);
  if (team.memberIds.length === 0) return;
  await db.query(
    `INSERT INTO team_member (team_id, person_id, position)
     SELECT $1, m.person_id, m.position FROM unnest($2::uuid[]) WITH ORDINALITY AS m(person_id, position)`,
    [team.id, team.memberIds],
  );
}

/* --------------------------- Mobile account -------------------------- */

const ACCOUNT_COLUMNS = [
  "id", "person_id", "user_id", "password_hash", "password_salt", "password_vault", "status", "station",
  "last_station", "issued_at", "issued_by", "first_login_at", "last_online_login_at", "last_offline_login_at",
  "online_login_count", "offline_login_count", "last_device", "revoked_at", "revoked_by", "revocation_reason",
  "password_changed_at",
] as const;

interface AccountRow {
  id: string;
  person_id: string;
  user_id: string;
  password_hash: string;
  password_salt: string;
  password_vault: string | null;
  status: MobileLoginAccount["status"];
  station: MobileLoginAccount["station"];
  last_station: MobileLoginAccount["lastStation"];
  issued_at: Timestamp;
  issued_by: string;
  first_login_at: Timestamp;
  last_online_login_at: Timestamp;
  last_offline_login_at: Timestamp;
  online_login_count: number;
  offline_login_count: number;
  last_device: string | null;
  revoked_at: Timestamp;
  revoked_by: string | null;
  revocation_reason: string | null;
  password_changed_at: Timestamp;
}

function accountFromRow(r: AccountRow): MobileLoginAccount {
  return {
    id: r.id,
    personId: r.person_id,
    userId: r.user_id,
    passwordHash: r.password_hash,
    passwordSalt: r.password_salt,
    passwordVault: r.password_vault,
    status: r.status,
    station: r.station,
    lastStation: r.last_station,
    issuedAt: isoRequired(r.issued_at),
    issuedBy: r.issued_by,
    firstLoginAt: iso(r.first_login_at),
    lastOnlineLoginAt: iso(r.last_online_login_at),
    lastOfflineLoginAt: iso(r.last_offline_login_at),
    onlineLoginCount: r.online_login_count,
    offlineLoginCount: r.offline_login_count,
    lastDevice: r.last_device,
    revokedAt: iso(r.revoked_at),
    revokedBy: r.revoked_by,
    revocationReason: r.revocation_reason,
    passwordChangedAt: iso(r.password_changed_at),
  };
}

function accountValues(a: MobileLoginAccount): unknown[] {
  return [
    a.id, a.personId, a.userId, a.passwordHash, a.passwordSalt, a.passwordVault ?? null, a.status,
    a.station ?? null, a.lastStation ?? null, a.issuedAt, a.issuedBy, a.firstLoginAt, a.lastOnlineLoginAt,
    a.lastOfflineLoginAt, a.onlineLoginCount, a.offlineLoginCount, a.lastDevice, a.revokedAt, a.revokedBy,
    a.revocationReason, a.passwordChangedAt ?? null,
  ];
}

/* ------------------------------ Passkey ------------------------------ */

const PASSKEY_COLUMNS = [
  "id", "admin_id", "public_key", "algorithm", "sign_count", "label", "created_at", "last_used_at",
] as const;

interface PasskeyRow {
  id: string;
  admin_id: string;
  public_key: string;
  algorithm: number;
  sign_count: string | number; // bigint arrives as a string
  label: string;
  created_at: Timestamp;
  last_used_at: Timestamp;
}

function passkeyFromRow(r: PasskeyRow): AdminPasskey {
  return {
    id: r.id,
    adminId: r.admin_id,
    publicKey: r.public_key,
    algorithm: r.algorithm,
    signCount: Number(r.sign_count),
    label: r.label,
    createdAt: isoRequired(r.created_at),
    lastUsedAt: iso(r.last_used_at),
  };
}

function passkeyValues(k: AdminPasskey): unknown[] {
  return [k.id, k.adminId, k.publicKey, k.algorithm, k.signCount, k.label, k.createdAt, k.lastUsedAt];
}

/* ------------------------------ NFC card ----------------------------- */

const NFC_CARD_COLUMNS = [
  "id", "uid", "person_id", "credential_id", "credential_version", "key_version", "status",
  "prepared_at", "prepared_by", "issued_at", "issued_by", "revoked_at", "revoked_by",
  "revocation_reason", "replaced_by_card_id",
] as const;

interface NfcCardRow {
  id: string;
  uid: string;
  person_id: string;
  credential_id: string;
  credential_version: number;
  key_version: number;
  status: NfcCard["status"];
  prepared_at: Timestamp;
  prepared_by: string;
  issued_at: Timestamp;
  issued_by: string | null;
  revoked_at: Timestamp;
  revoked_by: string | null;
  revocation_reason: string | null;
  replaced_by_card_id: string | null;
}

function nfcCardFromRow(r: NfcCardRow): NfcCard {
  return {
    id: r.id,
    uid: r.uid,
    personId: r.person_id,
    credentialId: r.credential_id,
    credentialVersion: Number(r.credential_version),
    keyVersion: Number(r.key_version),
    status: r.status,
    preparedAt: isoRequired(r.prepared_at),
    preparedBy: r.prepared_by,
    issuedAt: iso(r.issued_at),
    issuedBy: r.issued_by,
    revokedAt: iso(r.revoked_at),
    revokedBy: r.revoked_by,
    revocationReason: r.revocation_reason,
    replacedByCardId: r.replaced_by_card_id,
  };
}

function nfcCardValues(c: NfcCard): unknown[] {
  return [
    c.id, c.uid, c.personId, c.credentialId, c.credentialVersion, c.keyVersion, c.status,
    c.preparedAt, c.preparedBy, c.issuedAt, c.issuedBy, c.revokedAt, c.revokedBy,
    c.revocationReason, c.replacedByCardId,
  ];
}

/* ------------------------------- Audit ------------------------------- */

const AUDIT_COLUMNS = ["id", "at", "actor_id", "action", "entity_type", "entity_id", "summary"] as const;

interface AuditRow {
  id: string;
  at: Timestamp;
  actor_id: string;
  action: AuditEvent["action"];
  entity_type: AuditEvent["entityType"];
  entity_id: string | null;
  summary: string;
}

function auditFromRow(r: AuditRow): AuditEvent {
  return {
    id: r.id,
    at: isoRequired(r.at),
    actorId: r.actor_id,
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id,
    summary: r.summary,
  };
}

function auditValues(e: AuditEvent): unknown[] {
  return [e.id, e.at, e.actorId, e.action, e.entityType, e.entityId, e.summary];
}

/* ---------------------- Reads and writes on one connection ---------------------- */

const SEQUENCE_KEYS: readonly SequenceKey[] = ["SOLDIER", "MEDIC", "DOCTOR", "STAFF", "TEAM"];

class PgStore implements RepositoryWriter {
  constructor(private readonly db: Queryable) {}

  async listPersons() {
    const { rows } = await this.db.query<PersonRow>("SELECT * FROM person ORDER BY registered_at, id");
    return rows.map(personFromRow);
  }
  async getPerson(id: string) {
    const { rows } = await this.db.query<PersonRow>("SELECT * FROM person WHERE id = $1", [id]);
    return rows[0] ? personFromRow(rows[0]) : null;
  }
  async findPersonByServiceNumber(serviceNumber: string) {
    const { rows } = await this.db.query<PersonRow>("SELECT * FROM person WHERE service_number = $1", [
      serviceNumber.trim().toUpperCase(),
    ]);
    return rows[0] ? personFromRow(rows[0]) : null;
  }

  async listCredentials() {
    const { rows } = await this.db.query<CredentialRow>("SELECT * FROM identity_credential ORDER BY issued_at, id");
    return rows.map(credentialFromRow);
  }
  async getCredential(id: string) {
    const { rows } = await this.db.query<CredentialRow>("SELECT * FROM identity_credential WHERE id = $1", [id]);
    return rows[0] ? credentialFromRow(rows[0]) : null;
  }
  async findCredentialByToken(token: string) {
    const { rows } = await this.db.query<CredentialRow>("SELECT * FROM identity_credential WHERE token = $1", [token]);
    return rows[0] ? credentialFromRow(rows[0]) : null;
  }

  async listTeams() {
    const { rows } = await this.db.query<TeamRow>(`${TEAM_SELECT} ORDER BY t.created_at, t.id`);
    return rows.map(teamFromRow);
  }
  async getTeam(id: string) {
    const { rows } = await this.db.query<TeamRow>(`${TEAM_SELECT} WHERE t.id = $1`, [id]);
    return rows[0] ? teamFromRow(rows[0]) : null;
  }

  async listMobileAccounts() {
    const { rows } = await this.db.query<AccountRow>("SELECT * FROM mobile_login_account ORDER BY issued_at, id");
    return rows.map(accountFromRow);
  }
  async findMobileAccountByUserId(userId: string) {
    // Prefer the live account; fall back to the newest revoked one.
    const { rows } = await this.db.query<AccountRow>(
      `SELECT * FROM mobile_login_account WHERE user_id = $1
       ORDER BY (status <> 'REVOKED') DESC, issued_at DESC, id DESC LIMIT 1`,
      [userId.trim().toUpperCase()],
    );
    return rows[0] ? accountFromRow(rows[0]) : null;
  }

  async listAdminPasskeys(adminId: string) {
    const { rows } = await this.db.query<PasskeyRow>(
      "SELECT * FROM admin_passkey WHERE admin_id = $1 ORDER BY created_at, id",
      [adminId],
    );
    return rows.map(passkeyFromRow);
  }

  async listNfcCards() {
    const { rows } = await this.db.query<NfcCardRow>("SELECT * FROM nfc_card ORDER BY prepared_at, id");
    return rows.map(nfcCardFromRow);
  }
  async getNfcCard(id: string) {
    const { rows } = await this.db.query<NfcCardRow>("SELECT * FROM nfc_card WHERE id = $1", [id]);
    return rows[0] ? nfcCardFromRow(rows[0]) : null;
  }

  async listAuditEvents(limit: number) {
    const { rows } = await this.db.query<AuditRow>(
      `SELECT ${AUDIT_COLUMNS.join(", ")} FROM audit_event ORDER BY seq DESC LIMIT $1`,
      [Math.max(0, Math.floor(limit))],
    );
    return rows.map(auditFromRow);
  }

  async nextSequence(key: SequenceKey) {
    const { rows } = await this.db.query<{ value: number }>(
      "UPDATE display_counter SET value = value + 1 WHERE key = $1 RETURNING value",
      [key],
    );
    if (!rows[0]) throw new Error(`Unknown sequence key: ${key}`);
    return rows[0].value;
  }

  async insertPerson(person: PersonRecord) {
    await this.db.query(insertSql("person", PERSON_COLUMNS), personValues(person));
  }
  async updatePerson(person: PersonRecord) {
    await updateOne(this.db, updateSql("person", PERSON_COLUMNS), personValues(person), "person");
  }

  async insertCredential(credential: IdentityCredential) {
    await this.db.query(insertSql("identity_credential", CREDENTIAL_COLUMNS), credentialValues(credential));
  }
  async updateCredential(credential: IdentityCredential) {
    await updateOne(this.db, updateSql("identity_credential", CREDENTIAL_COLUMNS), credentialValues(credential), "credential");
  }

  async insertTeam(team: MedicalTeam) {
    await this.db.query(insertSql("medical_team", TEAM_COLUMNS), teamValues(team));
    await writeTeamMembers(this.db, team);
  }
  async updateTeam(team: MedicalTeam) {
    await updateOne(this.db, updateSql("medical_team", TEAM_COLUMNS), teamValues(team), "team");
    await writeTeamMembers(this.db, team);
  }

  async insertMobileAccount(account: MobileLoginAccount) {
    await this.db.query(insertSql("mobile_login_account", ACCOUNT_COLUMNS), accountValues(account));
  }
  async updateMobileAccount(account: MobileLoginAccount) {
    await updateOne(this.db, updateSql("mobile_login_account", ACCOUNT_COLUMNS), accountValues(account), "mobile account");
  }

  async insertAdminPasskey(passkey: AdminPasskey) {
    await this.db.query(insertSql("admin_passkey", PASSKEY_COLUMNS), passkeyValues(passkey));
  }
  async updateAdminPasskey(passkey: AdminPasskey) {
    await updateOne(this.db, updateSql("admin_passkey", PASSKEY_COLUMNS), passkeyValues(passkey), "passkey");
  }

  async insertNfcCard(card: NfcCard) {
    await this.db.query(insertSql("nfc_card", NFC_CARD_COLUMNS), nfcCardValues(card));
  }
  async updateNfcCard(card: NfcCard) {
    await updateOne(this.db, updateSql("nfc_card", NFC_CARD_COLUMNS), nfcCardValues(card), "NFC card");
  }

  async appendAudit(event: AuditEvent) {
    await this.db.query(insertSql("audit_event", AUDIT_COLUMNS), auditValues(event));
  }

  /* --------- Whole-store copy, used by `npm run db:import` only --------- */

  async countRecords(): Promise<number> {
    const { rows } = await this.db.query<{ n: string }>(`
      SELECT (SELECT count(*) FROM person) + (SELECT count(*) FROM identity_credential)
           + (SELECT count(*) FROM medical_team) + (SELECT count(*) FROM mobile_login_account)
           + (SELECT count(*) FROM admin_passkey) + (SELECT count(*) FROM nfc_card)
           + (SELECT count(*) FROM audit_event) AS n`);
    return Number(rows[0].n);
  }

  async setCounter(key: SequenceKey, value: number) {
    await this.db.query("UPDATE display_counter SET value = $2 WHERE key = $1", [key, value]);
  }

  async listAllAdminPasskeys() {
    const { rows } = await this.db.query<PasskeyRow>("SELECT * FROM admin_passkey ORDER BY created_at, id");
    return rows.map(passkeyFromRow);
  }

  async listAllAuditEvents() {
    const { rows } = await this.db.query<AuditRow>(
      `SELECT ${AUDIT_COLUMNS.join(", ")} FROM audit_event ORDER BY seq`,
    );
    return rows.map(auditFromRow);
  }

  async counters(): Promise<Record<SequenceKey, number>> {
    const { rows } = await this.db.query<{ key: SequenceKey; value: number }>("SELECT key, value FROM display_counter");
    const result = { SOLDIER: 0, MEDIC: 0, DOCTOR: 0, STAFF: 0, TEAM: 0 };
    for (const r of rows) result[r.key] = r.value;
    return result;
  }
}

/* ------------------------------ Repository ------------------------------ */

const RETRYABLE = new Set(["40001", "40P01"]); // serialization_failure, deadlock_detected
const MAX_ATTEMPTS = 10;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class PostgresRepository implements CasevacRepository {
  readonly kind = "backend" as const;
  readonly description: string;
  private readonly pool: pg.Pool;
  private readonly reader: PgStore;

  constructor(connectionString: string) {
    this.pool = poolFor(connectionString);
    this.reader = new PgStore(this.pool);
    this.description = describeTarget(connectionString);
  }

  listPersons() { return this.reader.listPersons(); }
  getPerson(id: string) { return this.reader.getPerson(id); }
  findPersonByServiceNumber(sn: string) { return this.reader.findPersonByServiceNumber(sn); }
  listCredentials() { return this.reader.listCredentials(); }
  getCredential(id: string) { return this.reader.getCredential(id); }
  findCredentialByToken(token: string) { return this.reader.findCredentialByToken(token); }
  listTeams() { return this.reader.listTeams(); }
  getTeam(id: string) { return this.reader.getTeam(id); }
  listMobileAccounts() { return this.reader.listMobileAccounts(); }
  findMobileAccountByUserId(userId: string) { return this.reader.findMobileAccountByUserId(userId); }
  listAdminPasskeys(adminId: string) { return this.reader.listAdminPasskeys(adminId); }
  listAuditEvents(limit: number) { return this.reader.listAuditEvents(limit); }
  listNfcCards() { return this.reader.listNfcCards(); }
  getNfcCard(id: string) { return this.reader.getNfcCard(id); }

  async transaction<T>(work: (tx: RepositoryWriter) => Promise<T>): Promise<T> {
    return this.run(store => work(store));
  }

  /** Runs `work` in a SERIALIZABLE transaction, retrying conflicts. */
  private async run<T>(work: (store: PgStore) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
        const result = await work(new PgStore(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        const code = (error as { code?: string }).code;
        if (code && RETRYABLE.has(code) && attempt < MAX_ATTEMPTS) {
          await sleep(Math.random() * 20 * attempt);
          continue;
        }
        throw error;
      } finally {
        client.release();
      }
    }
  }

  async resetAll(): Promise<void> {
    throw new Error("Erasing all records is only available in the demo data store.");
  }

  /**
   * Copies a whole JSON demo snapshot in one transaction. Refuses when the
   * database already holds records, so it can never mix two data sets.
   */
  async importSnapshot(snapshot: DatabaseSnapshot): Promise<void> {
    await this.run(async store => {
      const existing = await store.countRecords();
      if (existing > 0) {
        throw new Error(`The database already holds ${existing} records. Import only into an empty database.`);
      }
      for (const person of snapshot.persons) await store.insertPerson(person);
      for (const credential of snapshot.credentials) await store.insertCredential(credential);
      for (const team of snapshot.teams) await store.insertTeam(team);
      for (const account of snapshot.mobileAccounts) await store.insertMobileAccount(account);
      for (const passkey of snapshot.adminPasskeys) await store.insertAdminPasskey(passkey);
      for (const card of snapshot.nfcCards ?? []) await store.insertNfcCard(card);
      for (const event of snapshot.auditLog) await store.appendAudit(event);
      for (const key of SEQUENCE_KEYS) await store.setCounter(key, snapshot.counters[key] ?? 0);
    });
  }

  /** Reads everything back in snapshot form (import verification). */
  async exportSnapshot(): Promise<DatabaseSnapshot> {
    return this.run(async store => ({
      schemaVersion: 1,
      counters: await store.counters(),
      persons: await store.listPersons(),
      credentials: await store.listCredentials(),
      teams: await store.listTeams(),
      mobileAccounts: await store.listMobileAccounts(),
      adminPasskeys: await store.listAllAdminPasskeys(),
      nfcCards: await store.listNfcCards(),
      auditLog: await store.listAllAuditEvents(),
    }));
  }
}
