/**
 * A medic replaces the generated app password with one they can remember.
 *
 * Needs the base server (online): the dashboard checks the current password,
 * applies the same rules as below, and stores the new one. This tablet's
 * offline copy is then updated, so the new password also works offline here.
 * Other tablets keep accepting the OLD password offline until the medic signs
 * in online there once (an online sign-in always uses the server's password).
 */
import { getDefaultAuthDeps, type AuthDeps } from './signIn';

/** Same rules as the dashboard (mobile-access-service.ts passwordProblem). */
export function passwordProblem(
  password: string,
  userId: string,
  current?: string,
): string | null {
  if (password.length < 8) {
    return 'Use at least 8 characters.';
  }
  if (password.length > 64) {
    return 'Use at most 64 characters.';
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Use at least one letter and one number.';
  }
  if (/\s/.test(password)) {
    return 'Do not use spaces.';
  }
  if (password.toUpperCase().includes(userId.toUpperCase())) {
    return 'Do not use your user ID in the password.';
  }
  if (current !== undefined && password === current) {
    return 'Choose a password different from the current one.';
  }
  return null;
}

export const PASSWORD_RULES =
  'At least 8 characters, with a letter and a number. No spaces, and not your user ID.';

export type ChangePasswordResult =
  | { ok: true }
  | {
      ok: false;
      message: string;
      /** Which field the message belongs to, if any. */
      field?: 'current' | 'next' | 'confirm';
    };

export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
  confirmPassword: string,
  deps: AuthDeps = getDefaultAuthDeps(),
): Promise<ChangePasswordResult> {
  if (!currentPassword) {
    return { ok: false, field: 'current', message: 'Enter your current password.' };
  }
  const problem = passwordProblem(newPassword, userId, currentPassword);
  if (problem) {
    return { ok: false, field: 'next', message: problem };
  }
  if (newPassword !== confirmPassword) {
    return { ok: false, field: 'confirm', message: 'The two new passwords do not match.' };
  }
  if (!deps.server.changePassword) {
    return { ok: false, message: 'This app version cannot change passwords.' };
  }
  const result = await deps.server.changePassword(userId, currentPassword, newPassword);
  if (result.kind === 'unreachable') {
    return {
      ok: false,
      message:
        'Changing your password needs the base server. Try again when the status shows Online.',
    };
  }
  if (result.kind === 'rejected') {
    return {
      ok: false,
      field: result.error === 'INVALID_CREDENTIALS' ? 'current' : result.error === 'WEAK_PASSWORD' ? 'next' : undefined,
      message: result.message,
    };
  }
  try {
    await deps.store.updatePassword(userId, newPassword);
  } catch {
    // The server has the new password; the next online sign-in refreshes this copy.
  }
  return { ok: true };
}
