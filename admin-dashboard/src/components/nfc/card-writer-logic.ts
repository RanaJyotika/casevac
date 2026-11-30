/**
 * When the card writing page starts a write by itself (card-writer.tsx).
 * Kept apart from the component so the rule is tested on its own.
 *
 *   - only with a card on a connected reader;
 *   - once per card placed: a failed card is retried only when it is taken
 *     off and placed again, or "Try again" is pressed;
 *   - never while a write runs, and never after a card was written — another
 *     card left on the reader is not written by itself.
 */
export type WriterPhaseKind = "idle" | "busy" | "done" | "error";

export function shouldStartWrite(input: {
  /** UID of the card on the reader, or null. */
  uid: string | null;
  phase: WriterPhaseKind;
  /** The card a write was last started for (cleared when it leaves the reader). */
  attempted: string | null;
  busy: boolean;
}): boolean {
  const { uid, phase, attempted, busy } = input;
  return uid !== null && !busy && phase !== "busy" && phase !== "done" && attempted !== uid;
}
