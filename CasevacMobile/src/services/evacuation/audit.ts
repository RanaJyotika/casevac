/**
 * Corrections to saved records.
 *
 * Only the medic who recorded a form may correct it, and a correction is
 * never silent: the record keeps who changed it last and when. A record is
 * never erased — "Delete" marks it entered in error, with a reason. It then
 * leaves the lists and counts but stays on the tablet (and goes to the base
 * server marked), and can be restored.
 */
import { canonicalJson } from '../sync/protocol';

/** The shared user ID of every emergency (not signed in) session. */
export const EMERGENCY_USER_ID = 'EMERGENCY';

/** Present only on a record that was changed after it was first saved. */
export interface RecordEdit {
  editedAt?: string;
  editedBy?: string;
}

/** Why a record was marked entered in error ("deleted"). */
export interface EnteredInError {
  at: string;
  by: string;
  reason: string;
}

/** The edit stamp of a stored record; no keys at all when never edited. */
export function readEdit(raw: Record<string, unknown>): RecordEdit {
  return typeof raw.editedAt === 'string' && typeof raw.editedBy === 'string'
    ? { editedAt: raw.editedAt, editedBy: raw.editedBy }
    : {};
}

export function readEnteredInError(value: unknown): EnteredInError | null {
  const v = value as Partial<EnteredInError> | null | undefined;
  return v && typeof v.at === 'string' && typeof v.by === 'string'
    ? { at: v.at, by: v.by, reason: typeof v.reason === 'string' ? v.reason : '' }
    : null;
}

/**
 * `next` stamped with who changed it — or `old` itself when nothing in it
 * changed, so saving a step again untouched is not recorded as an edit.
 */
export function stampEdit<T extends RecordEdit & { recordedBy: string }>(
  old: T,
  next: T,
  editedBy: string = old.recordedBy,
): T {
  return canonicalJson(old) === canonicalJson(next)
    ? old
    : { ...next, editedAt: new Date().toISOString(), editedBy };
}

/**
 * Whether `userId` may correct something saved by `recordedBy` at `savedAt`.
 * `arrivedAt`: when this evacuation came from another tablet, if it did —
 * what was recorded there stays read only here, even for the same medic.
 * Emergency access has no verified user, so it never matches its records.
 */
export function canCorrect(
  userId: string,
  recordedBy: string | null,
  savedAt: string | null,
  arrivedAt: string | null,
): boolean {
  return (
    !!recordedBy &&
    recordedBy !== EMERGENCY_USER_ID &&
    recordedBy.toUpperCase() === userId.trim().toUpperCase() &&
    !(arrivedAt && savedAt && savedAt <= arrivedAt)
  );
}
