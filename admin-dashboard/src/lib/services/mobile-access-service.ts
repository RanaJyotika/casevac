/**
 * Mobile app sign-in accounts for clinical staff (medics, doctors, team leaders).
 *
 * Flow agreed with the client:
 *  1. Admin generates a user ID + password on the dashboard and hands them to
 *     the medic. The password is shown once and stored only as a scrypt hash.
 *  2. The medic signs in on the tablet while it is online at base camp. The
 *     server verifies the password, marks the account ACTIVATED and returns the
 *     medic's profile. The tablet keeps a hashed copy for offline sign-in.
 *  3. Later sign-ins work offline from the tablet's copy. When the tablet next
 *     reaches the server it reports offline sign-ins and learns about revoked
 *     accounts (see syncMobileDevice).
 *  4. Every successful online sign-in also returns the tablet's provisioning:
 *     the patient identity directory (incl. revoked / replaced wristbands) and
 *     the public QR-signing key. Wristband QR codes carry only random IDs and
 *     a signature, so patient details reach a tablet only through this
 *     password-authenticated download — a stray scan reveals nothing.
 *
 * DEMO SECURITY LEVEL: no device enrolment, no MFA, in-memory rate limiting.
 */
import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { sealPassword } from "../crypto/login-vault";
import { buildTransferKeyFile, type TransferKeyFile } from "../crypto/transfer-key";
import { buildTabletCardKeys, type TabletCardKeysFile } from "../crypto/card-keys";
import { getRepository, type RepositoryWriter } from "../data";
import { newInternalId } from "../domain/ids";
import { ROLE_DEFINITIONS } from "../domain/roles";
import { registerDeviceAtSignIn, type DeviceStatus } from "../sync/sync-service";
import {
  LOGIN_STATION_LABEL,
  isLoginStation,
  type Actor,
  type LoginStation,
  type MobileLoginAccount,
  type PersonRecord,
  type StaffRecord,
} from "../domain/types";
import { validateReason } from "../domain/validation";
import { fail, invalid, nowIso, ok, runTransaction, type ServiceResult } from "./common";
import {
  buildIdentityDirectory,
  buildTrustedIssuerKeys,
  type IdentityDirectory,
  type TrustedIssuerKeys,
} from "./directory-service";

/* ------------------------------ Hashing ------------------------------ */

const SCRYPT_KEYLEN = 32;

export function hashPassword(password: string, salt = randomBytes(16).toString("base64url")) {
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN).toString("base64url");
  return { hash, salt };
}

function passwordMatches(account: MobileLoginAccount, password: string): boolean {
  const expected = Buffer.from(account.passwordHash, "base64url");
  const actual = scryptSync(password, account.passwordSalt, SCRYPT_KEYLEN);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** No 0/O, 1/l/I: the password is read aloud or copied by hand. */
const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
const PASSWORD_LENGTH = 10;

export function generatePassword(): string {
  let out = "";
  for (let i = 0; i < PASSWORD_LENGTH; i++) out += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  return out;
}

/* --------------------------- Own password ---------------------------- */

/**
 * Rules for a password a medic chooses on the tablet (the app checks the
 * same rules before sending). Returns a message, or null when acceptable.
 */
export function passwordProblem(password: string, userId: string, current?: string): string | null {
  if (password.length < 8) return "Use at least 8 characters.";
  if (password.length > 64) return "Use at most 64 characters.";
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return "Use at least one letter and one number.";
  if (/\s/.test(password)) return "Do not use spaces.";
  if (password.toUpperCase().includes(userId.toUpperCase())) return "Do not use your user ID in the password.";
  if (current !== undefined && password === current) return "Choose a password different from the current one.";
  return null;
}

/* ----------------------------- Eligibility ---------------------------- */

/** Only staff whose role may record casualty care get a mobile sign-in. */
export function mobileAccessProblem(person: PersonRecord): string | null {
  if (person.category === "SOLDIER") return "Soldiers are patients and do not sign in to the medic app.";
  const role = ROLE_DEFINITIONS[person.staff.role];
  if (!role.permissions.includes("clinical.record")) {
    return `${role.label} has no mobile app permissions, so no sign-in can be issued.`;
  }
  if (person.status !== "ACTIVE") return "Reactivate this person before issuing a mobile sign-in.";
  return null;
}

/* ------------------------- Admin: issue / revoke ------------------------ */

export interface IssuedMobileLogin {
  account: MobileLoginAccount;
  /** Plaintext — return to the admin once, never store or log it. */
  password: string;
}

async function liveAccountFor(tx: RepositoryWriter, personId: string) {
  return (await tx.listMobileAccounts()).find(a => a.personId === personId && a.status !== "REVOKED") ?? null;
}

/**
 * Generates a new user ID + password for a login station (RAP or ADS). If the
 * person already has a live account it is revoked first (password reset):
 * any tablet holding the old copy drops it the next time it reaches the
 * server. Without a station the credentials work at either station.
 */
export async function issueMobileLogin(
  personId: string,
  actor: Actor,
  station: LoginStation | null = null,
): Promise<ServiceResult<IssuedMobileLogin>> {
  if (station !== null && !isLoginStation(station)) {
    return invalid({ station: "Select the login station: RAP or ADS." });
  }
  return runTransaction(actor, async (tx, audit) => {
    const person = await tx.getPerson(personId);
    if (!person) return fail("Personnel record not found.");
    const problem = mobileAccessProblem(person);
    if (problem) return fail(problem);

    const now = nowIso();
    const previous = await liveAccountFor(tx, personId);
    if (previous) {
      await tx.updateMobileAccount({
        ...previous,
        status: "REVOKED",
        revokedAt: now,
        revokedBy: actor.id,
        revocationReason: "Password reset",
      });
    }

    const password = generatePassword();
    const { hash, salt } = hashPassword(password);
    const accountId = newInternalId();
    const account: MobileLoginAccount = {
      id: accountId,
      personId,
      userId: person.displayId.toUpperCase(),
      passwordHash: hash,
      passwordSalt: salt,
      passwordVault: sealPassword(password, accountId),
      status: "PENDING_FIRST_LOGIN",
      station,
      lastStation: null,
      issuedAt: now,
      issuedBy: actor.id,
      firstLoginAt: null,
      lastOnlineLoginAt: null,
      lastOfflineLoginAt: null,
      onlineLoginCount: 0,
      offlineLoginCount: 0,
      lastDevice: null,
      revokedAt: null,
      revokedBy: null,
      revocationReason: null,
    };
    await tx.insertMobileAccount(account);
    await audit(
      previous ? "MOBILE_LOGIN_RESET" : "MOBILE_LOGIN_ISSUED",
      "MOBILE_LOGIN",
      account.id,
      `${previous ? "Reset" : "Issued"} mobile sign-in ${account.userId} for ${person.displayId} (station: ${station ?? "any"})`,
    );
    return ok({ account, password });
  });
}

export async function revokeMobileLogin(personId: string, reason: string, actor: Actor): Promise<ServiceResult<MobileLoginAccount>> {
  const r = validateReason(reason);
  if (!r.ok) return invalid(r.errors);
  return runTransaction(actor, async (tx, audit) => {
    const current = await liveAccountFor(tx, personId);
    if (!current) return fail("There is no active mobile sign-in to revoke.");
    const revoked: MobileLoginAccount = {
      ...current,
      status: "REVOKED",
      revokedAt: nowIso(),
      revokedBy: actor.id,
      revocationReason: r.value,
    };
    await tx.updateMobileAccount(revoked);
    await audit("MOBILE_LOGIN_REVOKED", "MOBILE_LOGIN", current.id, `Revoked mobile sign-in ${current.userId}`);
    return ok(revoked);
  });
}

/* ------------------------------ Queries ------------------------------ */

/** Account fields safe to show on the dashboard (no hash, salt or encrypted password). */
export type MobileAccountView = Omit<MobileLoginAccount, "passwordHash" | "passwordSalt" | "passwordVault"> & {
  /** An encrypted copy exists, so the admin can view it after verifying. */
  passwordViewable: boolean;
};

function toView(account: MobileLoginAccount): MobileAccountView {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { passwordHash, passwordSalt, passwordVault, ...rest } = account;
  return { ...rest, passwordViewable: Boolean(passwordVault) };
}

export async function getMobileAccessForPerson(personId: string): Promise<{
  current: MobileAccountView | null;
  history: MobileAccountView[];
}> {
  const accounts = (await getRepository().listMobileAccounts())
    .filter(a => a.personId === personId)
    .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
  const current = accounts.find(a => a.status !== "REVOKED") ?? null;
  return { current: current ? toView(current) : null, history: accounts.map(toView) };
}

/** Live (non-revoked) account per person, for list pages. */
export async function listLiveMobileAccounts(): Promise<Map<string, MobileAccountView>> {
  const accounts = await getRepository().listMobileAccounts();
  return new Map(accounts.filter(a => a.status !== "REVOKED").map(a => [a.personId, toView(a)]));
}

/* --------------------------- Tablet: sign in --------------------------- */

/** Profile returned to the tablet and cached there for offline sign-in. */
export interface MobileProfile {
  accountId: string;
  userId: string;
  personId: string;
  displayId: string;
  fullName: string;
  rank: string;
  unit: string;
  category: StaffRecord["category"];
  role: StaffRecord["staff"]["role"];
  roleLabel: string;
  designation: string;
  permissions: string[];
  teams: { teamCode: string; name: string; leader: boolean }[];
  issuedAt: string;
  /** Station the credentials are issued for; null = either station. */
  station: LoginStation | null;
}

export type MobileSignInError =
  | "INVALID_CREDENTIALS"
  | "ACCOUNT_DISABLED"
  | "WRONG_STATION"
  | "RATE_LIMITED"
  | "BAD_REQUEST";

/** What a tablet needs to verify and resolve wristband QR codes offline. */
export interface MobileProvisioning {
  directory: IdentityDirectory;
  /** Null when the dashboard has no QR signing key configured. */
  trustedKeys: TrustedIssuerKeys | null;
  /**
   * Unit key for tablet-to-tablet casualty handover (QR / Bluetooth).
   * Null when not configured — tablets then cannot exchange records.
   */
  transferKey: TransferKeyFile | null;
  /**
   * NFC patient card read + append master keys (never keys 0 or 1). Null
   * when not configured — tablets then cannot open patient cards.
   */
  cardKeys: TabletCardKeysFile | null;
}

/** Everything a tablet needs offline: directory, trusted keys, unit and card keys. */
export async function buildMobileProvisioning(): Promise<MobileProvisioning> {
  return {
    directory: await buildIdentityDirectory(),
    trustedKeys: buildTrustedIssuerKeys(),
    transferKey: buildTransferKeyFile(),
    cardKeys: buildTabletCardKeys(),
  };
}

/**
 * Fingerprint of provisioning content, ignoring generation times, so a
 * tablet that already holds this exact content is not sent it again.
 */
export function provisioningVersion(p: MobileProvisioning): string {
  const content = JSON.stringify(p, (key, value) => (key === "generatedAt" ? undefined : value));
  return createHash("sha256").update(content).digest("base64url");
}

export type MobileSignInResult =
  | {
      ok: true;
      profile: MobileProfile;
      firstLogin: boolean;
      serverTime: string;
      provisioning: MobileProvisioning;
      /**
       * The tablet's sync registration, when it sent deviceId + devicePublicKey:
       * REGISTERED / UPDATED = it may push and pull; KEY_MISMATCH / REVOKED /
       * INVALID = it may not; SYNC_UNAVAILABLE = the server runs without
       * PostgreSQL. Absent for older app versions.
       */
      device?: { deviceId: string; status: DeviceStatus };
    }
  | { ok: false; error: MobileSignInError; message: string };

export interface OfflineLoginReport {
  accountId: string;
  count: number;
  /** ISO time of the most recent offline sign-in. */
  lastAt: string | null;
}

export interface MobileSignInInput {
  userId: string;
  password: string;
  /**
   * Station picked on the tablet's login screen (RAP / ADS). Older app
   * versions do not send it; they are not checked.
   */
  station?: string;
  device?: string;
  /** Offline sign-ins on this tablet since its last contact with the server. */
  offlineLogins?: OfflineLoginReport[];
  /** The tablet's own UUID (lower-case), for sync. */
  deviceId?: string;
  /** The tablet's raw Ed25519 public key, base64url (43 chars), for sync. */
  devicePublicKey?: string;
}

/* Simple per-user-ID throttle (in-process; good enough for a demo server). */
const FAILURE_WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 8;
const failures = new Map<string, number[]>();

function isThrottled(userId: string, now = Date.now()): boolean {
  const recent = (failures.get(userId) ?? []).filter(t => now - t < FAILURE_WINDOW_MS);
  failures.set(userId, recent);
  return recent.length >= MAX_FAILURES;
}

function recordFailure(userId: string) {
  failures.set(userId, [...(failures.get(userId) ?? []), Date.now()]);
}

/** Test helper. */
export function resetSignInThrottleForTesting() {
  failures.clear();
}

const INVALID = {
  ok: false as const,
  error: "INVALID_CREDENTIALS" as const,
  message: "User ID or password not recognised.",
};

function cleanDevice(device: string | undefined): string | null {
  const text = (device ?? "").replace(/[^\w .()/:-]/g, "").trim().slice(0, 80);
  return text || null;
}

function applyOfflineReports(account: MobileLoginAccount, reports: OfflineLoginReport[] | undefined): MobileLoginAccount {
  let next = account;
  for (const report of reports ?? []) {
    if (report.accountId !== account.id) continue;
    const count = Number.isInteger(report.count) && report.count > 0 ? Math.min(report.count, 10_000) : 0;
    if (!count) continue;
    const lastAt = report.lastAt && !Number.isNaN(Date.parse(report.lastAt)) ? new Date(report.lastAt).toISOString() : null;
    next = {
      ...next,
      offlineLoginCount: next.offlineLoginCount + count,
      lastOfflineLoginAt:
        lastAt && (!next.lastOfflineLoginAt || lastAt > next.lastOfflineLoginAt) ? lastAt : next.lastOfflineLoginAt,
    };
  }
  return next;
}

export interface ChangePasswordInput {
  userId: string;
  currentPassword: string;
  newPassword: string;
}

export type ChangePasswordResult =
  | { ok: true; changedAt: string }
  | { ok: false; error: "INVALID_CREDENTIALS" | "ACCOUNT_DISABLED" | "WEAK_PASSWORD" | "RATE_LIMITED" | "BAD_REQUEST"; message: string };

/**
 * A medic sets their own app password (online, from the tablet). The current
 * password proves who they are, like a sign-in. The dashboard's viewable copy
 * is dropped: only the medic knows a password they chose. An admin can still
 * reset it (issueMobileLogin).
 */
export async function changeMobilePassword(input: ChangePasswordInput): Promise<ChangePasswordResult> {
  const userId = (input.userId ?? "").trim().toUpperCase();
  const current = input.currentPassword ?? "";
  const next = input.newPassword ?? "";
  if (!userId || !current || !next || userId.length > 40 || current.length > 200 || next.length > 200) {
    return { ok: false, error: "BAD_REQUEST", message: "Enter your user ID, current password and new password." };
  }
  if (isThrottled(userId)) {
    return { ok: false, error: "RATE_LIMITED", message: "Too many failed attempts. Wait a few minutes and try again." };
  }
  const weak = passwordProblem(next, userId, current);
  if (weak) return { ok: false, error: "WEAK_PASSWORD", message: weak };

  type Outcome = { kind: "invalid" } | { kind: "disabled" } | { kind: "changed"; at: string };
  const result = await runTransaction<Outcome>({ id: userId, name: "Medic app" }, async (tx, audit) => {
    const account = await tx.findMobileAccountByUserId(userId);
    if (!account || !passwordMatches(account, current)) {
      if (account) await audit("MOBILE_LOGIN_FAILED", "MOBILE_LOGIN", account.id, `Failed password change for ${userId}`);
      return ok({ kind: "invalid" });
    }
    const person = await tx.getPerson(account.personId);
    if (account.status === "REVOKED" || !person || mobileAccessProblem(person)) return ok({ kind: "disabled" });
    const at = nowIso();
    const { hash, salt } = hashPassword(next);
    await tx.updateMobileAccount({ ...account, passwordHash: hash, passwordSalt: salt, passwordVault: null, passwordChangedAt: at });
    await audit("MOBILE_PASSWORD_CHANGED", "MOBILE_LOGIN", account.id, `Medic changed own app password for ${userId}`);
    return ok({ kind: "changed", at });
  });
  if (!result.ok || result.value.kind === "invalid") {
    recordFailure(userId);
    return { ok: false, error: "INVALID_CREDENTIALS", message: "Current password not recognised." };
  }
  if (result.value.kind === "disabled") {
    return {
      ok: false,
      error: "ACCOUNT_DISABLED",
      message: "This sign-in has been revoked or the account is inactive. Contact your unit registrar.",
    };
  }
  return { ok: true, changedAt: result.value.at };
}

export async function mobileSignIn(input: MobileSignInInput): Promise<MobileSignInResult> {
  const userId = (input.userId ?? "").trim().toUpperCase();
  const password = input.password ?? "";
  if (!userId || !password || userId.length > 40 || password.length > 200) {
    return { ok: false, error: "BAD_REQUEST", message: "Enter a user ID and password." };
  }
  const station = input.station === undefined || input.station === "" ? null : input.station;
  if (station !== null && !isLoginStation(station)) {
    return { ok: false, error: "BAD_REQUEST", message: "Select the login station: RAP or ADS." };
  }
  if (isThrottled(userId)) {
    return { ok: false, error: "RATE_LIMITED", message: "Too many failed attempts. Wait a few minutes and try again." };
  }

  const systemActor: Actor = { id: userId, name: "Medic app" };
  // Failures still commit (so the failed attempt is audited), hence a union
  // inside an ok() rather than a rolled-back fail().
  type Outcome =
    | { kind: "invalid" }
    | { kind: "disabled" }
    | { kind: "wrong-station"; issued: LoginStation }
    | { kind: "signed-in"; profile: MobileProfile; firstLogin: boolean };
  const result = await runTransaction<Outcome>(systemActor, async (tx, audit) => {
    const account = await tx.findMobileAccountByUserId(userId);
    if (!account || !passwordMatches(account, password)) {
      if (account) await audit("MOBILE_LOGIN_FAILED", "MOBILE_LOGIN", account.id, `Failed mobile sign-in for ${userId}`);
      return ok({ kind: "invalid" });
    }
    const person = await tx.getPerson(account.personId);
    if (account.status === "REVOKED" || !person || mobileAccessProblem(person)) {
      return ok({ kind: "disabled" });
    }
    if (station && account.station && station !== account.station) {
      await audit(
        "MOBILE_LOGIN_FAILED",
        "MOBILE_LOGIN",
        account.id,
        `Mobile sign-in for ${userId} refused: issued for ${account.station}, tablet selected ${station}`,
      );
      return ok({ kind: "wrong-station", issued: account.station });
    }
    const staff = person as StaffRecord;
    const now = nowIso();
    const firstLogin = account.status === "PENDING_FIRST_LOGIN";
    const updated: MobileLoginAccount = {
      ...applyOfflineReports(account, input.offlineLogins),
      status: "ACTIVATED",
      firstLoginAt: account.firstLoginAt ?? now,
      lastOnlineLoginAt: now,
      onlineLoginCount: account.onlineLoginCount + 1,
      lastDevice: cleanDevice(input.device) ?? account.lastDevice,
      lastStation: station ?? account.lastStation ?? null,
    };
    await tx.updateMobileAccount(updated);
    const at = station ? ` at ${station}` : "";
    await audit(
      firstLogin ? "MOBILE_LOGIN_ACTIVATED" : "MOBILE_LOGIN_ONLINE",
      "MOBILE_LOGIN",
      account.id,
      firstLogin
        ? `First mobile sign-in for ${userId}${at}; offline copy saved on tablet`
        : `Online mobile sign-in for ${userId}${at}`,
    );

    const role = ROLE_DEFINITIONS[staff.staff.role];
    const teams = (await tx.listTeams())
      .filter(t => t.status === "ACTIVE" && t.memberIds.includes(staff.id))
      .map(t => ({ teamCode: t.teamCode, name: t.name, leader: t.leaderId === staff.id }));
    return ok({
      kind: "signed-in",
      firstLogin,
      profile: {
        accountId: account.id,
        userId: account.userId,
        personId: staff.id,
        displayId: staff.displayId,
        fullName: staff.fullName,
        rank: staff.rank,
        unit: staff.unit,
        category: staff.category,
        role: staff.staff.role,
        roleLabel: role.label,
        designation: staff.staff.designation,
        permissions: role.permissions.filter(p => p.startsWith("clinical.")),
        teams,
        issuedAt: account.issuedAt,
        station: account.station ?? null,
      },
    });
  });

  const outcome: Outcome = result.ok ? result.value : { kind: "invalid" };
  if (outcome.kind === "invalid") {
    recordFailure(userId);
    return INVALID;
  }
  if (outcome.kind === "disabled") {
    return {
      ok: false,
      error: "ACCOUNT_DISABLED",
      message: "This sign-in has been revoked or the account is inactive. Contact your unit registrar.",
    };
  }
  if (outcome.kind === "wrong-station") {
    return {
      ok: false,
      error: "WRONG_STATION",
      message: `This user ID is issued for ${LOGIN_STATION_LABEL[outcome.issued]}. Select ${outcome.issued} as the login station, or ask your unit registrar to issue a login for this station.`,
    };
  }
  const device = await registerDeviceAtSignIn(
    { deviceId: input.deviceId, devicePublicKey: input.devicePublicKey },
    { userId, unit: outcome.profile.unit },
    cleanDevice(input.device),
  );
  const provisioning = await buildMobileProvisioning();
  await runTransaction({ id: userId, name: "Medic app" }, async (_tx, audit) => {
    if (device?.status === "REGISTERED") {
      await audit(
        "MOBILE_DEVICE_REGISTERED",
        "MOBILE_LOGIN",
        outcome.profile.accountId,
        `Registered tablet ${device.deviceId} for sync at ${userId}'s sign-in (unit ${outcome.profile.unit})`,
      );
    }
    await audit(
      "DIRECTORY_EXPORTED",
      "MOBILE_LOGIN",
      outcome.profile.accountId,
      `Sent identity directory to ${userId}'s tablet (${provisioning.directory.patients.length} patients, ${provisioning.directory.credentials.length} credentials, ${provisioning.directory.staff.length} clinical staff)`,
    );
    return ok(null);
  });
  return {
    ok: true,
    profile: outcome.profile,
    firstLogin: outcome.firstLogin,
    serverTime: nowIso(),
    provisioning,
    ...(device ? { device } : {}),
  };
}

/* --------------------------- Tablet: sync --------------------------- */

export interface DeviceSyncInput {
  device?: string;
  accounts: { accountId: string; userId: string; offlineLogins?: Omit<OfflineLoginReport, "accountId"> }[];
}

export interface DeviceSyncResult {
  accounts: { accountId: string; status: "VALID" | "REVOKED" }[];
}

/**
 * Called by a tablet whenever it reaches the server: reports offline sign-ins
 * and learns which cached accounts were revoked (so it can delete them).
 * Accounts are identified by their random internal ID, which only a tablet
 * that completed an online sign-in knows.
 */
export async function syncMobileDevice(input: DeviceSyncInput): Promise<DeviceSyncResult> {
  const items = (input.accounts ?? []).slice(0, 50);
  if (items.length === 0) return { accounts: [] };
  const actor: Actor = { id: "MOBILE-SYNC", name: "Medic app" };
  const result = await runTransaction<DeviceSyncResult>(actor, async tx => {
    const all = await tx.listMobileAccounts();
    const out: DeviceSyncResult["accounts"] = [];
    for (const item of items) {
      const account = all.find(a => a.id === item.accountId && a.userId === (item.userId ?? "").trim().toUpperCase());
      if (!account) {
        out.push({ accountId: item.accountId, status: "REVOKED" });
        continue;
      }
      const person = await tx.getPerson(account.personId);
      const valid = account.status !== "REVOKED" && !!person && !mobileAccessProblem(person);
      if (valid && item.offlineLogins) {
        const updated = applyOfflineReports(account, [{ accountId: account.id, ...item.offlineLogins }]);
        if (updated !== account) await tx.updateMobileAccount(updated);
      }
      out.push({ accountId: item.accountId, status: valid ? "VALID" : "REVOKED" });
    }
    return ok({ accounts: out });
  });
  return result.ok ? result.value : { accounts: [] };
}
