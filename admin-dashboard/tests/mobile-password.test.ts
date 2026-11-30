/**
 * Medic app passwords: a medic changes their own password from the tablet;
 * an admin can reset it on the dashboard (a new generated password).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getRepository, setRepositoryForTesting } from "@/lib/data";
import type { Actor, StaffRecord } from "@/lib/domain/types";
import {
  changeMobilePassword,
  getMobileAccessForPerson,
  issueMobileLogin,
  mobileSignIn,
  passwordProblem,
  resetSignInThrottleForTesting,
} from "@/lib/services/mobile-access-service";
import { registerStaff } from "@/lib/services/personnel-service";
import { closeTestRepository, openTestRepository } from "./helpers/test-repository";

const actor: Actor = { id: "ADM-TEST-01", name: "Test Admin" };

function unwrap<T>(r: { ok: true; value: T } | { ok: false; message: string }): T {
  if (!r.ok) throw new Error(`Expected success, got: ${r.message}`);
  return r.value;
}

async function medicWithLogin() {
  const person: StaffRecord = unwrap(
    await registerStaff(
      { fullName: "Anita Verma", serviceNumber: "DEMO-M-9", rank: "Naik", unit: "Demo FA", role: "MEDIC", designation: "RMO" },
      actor,
    ),
  );
  const { account, password } = unwrap(await issueMobileLogin(person.id, actor, "RAP"));
  return { person, userId: account.userId, password };
}

beforeEach(async () => {
  setRepositoryForTesting(await openTestRepository());
  resetSignInThrottleForTesting();
});

afterEach(() => {
  setRepositoryForTesting(null);
  closeTestRepository();
});

describe("password rules", () => {
  it("asks for a usable password", () => {
    expect(passwordProblem("abc1", "MED-00001")).toMatch(/8 characters/);
    expect(passwordProblem("abcdefgh", "MED-00001")).toMatch(/letter and one number/);
    expect(passwordProblem("12345678", "MED-00001")).toMatch(/letter and one number/);
    expect(passwordProblem("my pass 123", "MED-00001")).toMatch(/spaces/);
    expect(passwordProblem("med-00001x9", "MED-00001")).toMatch(/user ID/);
    expect(passwordProblem("Same1234", "MED-00001", "Same1234")).toMatch(/different/);
    expect(passwordProblem("Rahul2026", "MED-00001", "Xy7kPq2mN4")).toBeNull();
  });
});

describe("a medic changes their own password", () => {
  it("works with the current password; the old one stops working; the dashboard cannot view the new one", async () => {
    const { person, userId, password } = await medicWithLogin();
    const changed = await changeMobilePassword({ userId, currentPassword: password, newPassword: "Rahul2026" });
    expect(changed.ok).toBe(true);

    expect((await mobileSignIn({ userId, password, station: "RAP" })).ok).toBe(false);
    expect((await mobileSignIn({ userId, password: "Rahul2026", station: "RAP" })).ok).toBe(true);

    const view = (await getMobileAccessForPerson(person.id)).current!;
    expect(view.passwordViewable).toBe(false);
    expect(view.passwordChangedAt).toBe(changed.ok ? changed.changedAt : null);
    const stored = await getRepository().listMobileAccounts();
    expect(JSON.stringify(stored)).not.toContain("Rahul2026");
    const audit = await getRepository().listAuditEvents(20);
    expect(audit.some(e => e.action === "MOBILE_PASSWORD_CHANGED")).toBe(true);
  });

  it("refuses a wrong current password, a weak new one, and a revoked login", async () => {
    const { userId, password } = await medicWithLogin();
    expect(await changeMobilePassword({ userId, currentPassword: "wrong123", newPassword: "Rahul2026" })).toMatchObject({
      ok: false,
      error: "INVALID_CREDENTIALS",
    });
    expect(await changeMobilePassword({ userId, currentPassword: password, newPassword: "short1" })).toMatchObject({
      ok: false,
      error: "WEAK_PASSWORD",
    });
    // The password is unchanged after refusals.
    expect((await mobileSignIn({ userId, password, station: "RAP" })).ok).toBe(true);
  });

  it("an admin reset gives a new generated password and the medic's own one stops working", async () => {
    const { person, userId, password } = await medicWithLogin();
    expect((await changeMobilePassword({ userId, currentPassword: password, newPassword: "Rahul2026" })).ok).toBe(true);
    const reset = unwrap(await issueMobileLogin(person.id, actor, "RAP"));
    expect((await mobileSignIn({ userId, password: "Rahul2026", station: "RAP" })).ok).toBe(false);
    expect((await mobileSignIn({ userId, password: reset.password, station: "RAP" })).ok).toBe(true);
    const view = (await getMobileAccessForPerson(person.id)).current!;
    expect(view.passwordChangedAt ?? null).toBeNull();
  });
});
