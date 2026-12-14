/**
 * Changing the signed-in medic's own password. The base server decides; only
 * after it agrees is the copy saved on this tablet refreshed, by signing in
 * once with the new password.
 *
 * Expected endpoint (admin dashboard, not built yet):
 *   POST /api/mobile/auth/password { userId, currentPassword, newPassword }
 *   → { ok: true } | { ok: false, error, message }
 */
import { SERVER_TIMEOUT_MS, SERVER_URL } from '../../config';
import type { Clinician } from '../../types';
import { signIn } from './signIn';

export const PASSWORD_MIN = 8;

export type PasswordChangeResult =
  | { kind: 'ok' }
  | { kind: 'rejected'; message: string }
  | { kind: 'unreachable' }
  /** The server answered but has no such function. */
  | { kind: 'unsupported' };

export interface PasswordErrors {
  current?: string;
  next?: string;
  again?: string;
}

export function checkNewPassword(
  current: string,
  next: string,
  again: string,
): PasswordErrors {
  const errors: PasswordErrors = {};
  if (!current) {
    errors.current = 'Enter your current password.';
  }
  if (next.length < PASSWORD_MIN) {
    errors.next = `Use at least ${PASSWORD_MIN} characters.`;
  } else if (next === current) {
    errors.next = 'Choose a password different from the current one.';
  }
  if (again !== next) {
    errors.again = 'The two new passwords are not the same.';
  }
  return errors;
}

export async function changePassword(
  clinician: Clinician,
  currentPassword: string,
  newPassword: string,
): Promise<PasswordChangeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SERVER_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${SERVER_URL}/api/mobile/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: clinician.id,
        currentPassword,
        newPassword,
      }),
      signal: controller.signal,
    });
  } catch {
    return { kind: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
  let body: { ok?: unknown; message?: unknown } | null = null;
  try {
    body = await res.json();
  } catch {
    return { kind: 'unsupported' };
  }
  if (res.ok && body?.ok === true) {
    try {
      await signIn(clinician.id, newPassword, undefined, clinician.station);
    } catch {
      // Changed on the server; the copy refreshes at the next online sign-in.
    }
    return { kind: 'ok' };
  }
  return body?.ok === false && typeof body.message === 'string'
    ? { kind: 'rejected', message: body.message }
    : { kind: 'unsupported' };
}
