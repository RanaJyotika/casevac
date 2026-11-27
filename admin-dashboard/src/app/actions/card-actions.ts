"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/action-state";
import { requireAdmin } from "@/lib/auth/session";
import { confirmCardIssued, prepareCardIssue, revokeCard, type CardIssueJob } from "@/lib/services/card-service";
import { errorState, readForm } from "./helpers";

export type PrepareCardResult = { ok: true; job: CardIssueJob } | { ok: false; message: string };

/**
 * Step 1 of writing a card. Returns this one card's keys to the admin's
 * browser, which passes them straight to the card writer on the same PC.
 */
export async function prepareCardIssueAction(personId: string, uid: string): Promise<PrepareCardResult> {
  const actor = await requireAdmin();
  const result = await prepareCardIssue(personId, uid, actor);
  return result.ok ? { ok: true, job: result.value } : { ok: false, message: result.message };
}

/** Step 3: the card writer wrote and verified the card. */
export async function confirmCardIssuedAction(cardId: string, uid: string): Promise<{ ok: boolean; message: string }> {
  const actor = await requireAdmin();
  const result = await confirmCardIssued(cardId, uid, actor);
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath("/", "layout");
  return { ok: true, message: "NFC card written and verified." };
}

export async function revokeCardAction(
  personId: string,
  cardId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const actor = await requireAdmin();
  const { reason } = readForm(formData, ["reason"] as const);
  const result = await revokeCard(cardId, reason, actor);
  if (!result.ok) return errorState(result, { reason });
  revalidatePath("/", "layout");
  redirect(`/personnel/${personId}?notice=card-revoked`);
}
