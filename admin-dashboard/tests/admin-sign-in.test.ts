import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { attemptAdminSignIn, MAX_SIGN_IN_FAILURES, resetAdminSignInLimitForTesting } from "@/lib/auth/admin-sign-in";

const GOOD = "correct-horse-battery";
const NOW = Date.parse("2026-01-01T10:00:00Z");

beforeEach(() => {
  vi.stubEnv("DEMO_ADMIN_ID", "ADM-TEST-01");
  vi.stubEnv("DEMO_ADMIN_PASSWORD", GOOD);
  resetAdminSignInLimitForTesting();
});
afterEach(() => vi.unstubAllEnvs());

const failTimes = (n: number, id = "ADM-TEST-01") => {
  for (let i = 0; i < n; i++) attemptAdminSignIn(id, `wrong-${i}`, NOW);
};

test("the right password signs in and clears earlier mistakes", () => {
  failTimes(MAX_SIGN_IN_FAILURES - 1);
  expect(attemptAdminSignIn("adm-test-01", GOOD, NOW)).toMatchObject({ ok: true, actor: { id: "ADM-TEST-01" } });
  failTimes(MAX_SIGN_IN_FAILURES - 1);
  expect(attemptAdminSignIn("ADM-TEST-01", GOOD, NOW).ok).toBe(true);
});

test("after too many wrong passwords even the right one is refused, until the wait is over", () => {
  failTimes(MAX_SIGN_IN_FAILURES);
  const blocked = attemptAdminSignIn("ADM-TEST-01", GOOD, NOW + 1000);
  expect(blocked).toEqual({ ok: false, message: expect.stringContaining("Too many") });
  expect(attemptAdminSignIn("ADM-TEST-01", GOOD, NOW + 5 * 60 * 1000).ok).toBe(true);
});

test("changing the ID does not get around the limit", () => {
  for (let i = 0; i < MAX_SIGN_IN_FAILURES; i++) failTimes(1, `ADM-${i}`);
  expect(attemptAdminSignIn("ADM-TEST-01", GOOD, NOW).ok).toBe(false);
});
