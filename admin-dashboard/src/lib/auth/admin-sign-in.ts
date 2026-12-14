/**
 * Dashboard sign-in with a limit on wrong passwords, so the password cannot
 * be guessed by trying many. There is one administrator account, so there is
 * one counter: the ID typed does not matter, and the answer does not reveal
 * whether an ID exists. In-process, like the tablet sign-in limit.
 */
import type { Actor } from "../domain/types";
import { verifyDemoCredentials } from "./session";

const FAILURE_WINDOW_MS = 5 * 60 * 1000;
export const MAX_SIGN_IN_FAILURES = 8;
let failures: number[] = [];

export type AdminSignInResult = { ok: true; actor: Actor } | { ok: false; message: string };

export function attemptAdminSignIn(id: string, password: string, now = Date.now()): AdminSignInResult {
  failures = failures.filter(t => now - t < FAILURE_WINDOW_MS);
  if (failures.length >= MAX_SIGN_IN_FAILURES) {
    return { ok: false, message: "Too many wrong sign-in attempts. Wait a few minutes and try again." };
  }
  const actor = verifyDemoCredentials(id, password);
  if (!actor) {
    failures.push(now);
    return { ok: false, message: "Administrator ID or password not recognised." };
  }
  failures = [];
  return { ok: true, actor };
}

/** Test helper. */
export function resetAdminSignInLimitForTesting(): void {
  failures = [];
}
