/**
 * NFC patient cards (roadmap Phase 2): prepare an issue job for the card
 * writer, confirm a written card, revoke a card.
 *
 * Issuing is two server steps around the physical write:
 *   1. prepareCardIssue — checks the soldier and their ACTIVE signed QR
 *      credential, records a PENDING card and returns the job for THIS card
 *      only: its four keys (derived from the master keys and its UID) and the
 *      identity file (the credential text). Master keys never leave the server.
 *   2. The browser hands the job to the card writer on the admin PC, which
 *      writes and verifies the card (CasevacMobile/src/services/card/desfire/issuing.ts).
 *   3. confirmCardIssued — marks the card ACTIVE; the soldier's previous active
 *      card, if any, becomes REPLACED.
 */
import { cardKeysFor, getCardMasterKeys, normaliseUid, type CardKeySetHex } from "../crypto/card-keys";
import { getRepository, type RepositoryWriter } from "../data";
import { encodeIdentityFile } from "../domain/card-format";
import { newInternalId } from "../domain/ids";
import type { Actor, NfcCard } from "../domain/types";
import { validateReason } from "../domain/validation";
import { fail, invalid, nowIso, ok, runTransaction, type ServiceResult } from "./common";

/** What the card writer needs to write one card. Secret: this card's keys. */
export interface CardIssueJob {
  cardId: string;
  uid: string;
  keyVersion: number;
  keys: CardKeySetHex;
  /** 256-byte identity file, hex. */
  identityFile: string;
  /** For the writer's log line only (display ID, no name). */
  label: string;
}

/** Spaced pairs for people: 04:51:2A:92:6B:1C:80. */
export function formatUid(uid: string): string {
  return uid.match(/.{2}/g)?.join(":") ?? uid;
}

async function activeCredentialFor(tx: RepositoryWriter, personId: string) {
  return (await tx.listCredentials()).find(c => c.personId === personId && c.status === "ACTIVE") ?? null;
}

export async function prepareCardIssue(
  personId: string,
  uidText: string,
  actor: Actor,
): Promise<ServiceResult<CardIssueJob>> {
  const uid = normaliseUid(uidText);
  if (!uid) return fail("The card writer reported an unreadable card ID. Place the card on the reader again.");
  if (!getCardMasterKeys()) {
    return fail("NFC card keys are not configured on the dashboard. Run `npm run card:keygen` and restart the dashboard.");
  }
  return runTransaction(actor, async (tx, audit) => {
    const person = await tx.getPerson(personId);
    if (!person || person.category !== "SOLDIER") return fail("NFC cards can only be issued to registered soldiers.");
    if (person.status !== "ACTIVE") return fail("Reactivate this soldier before issuing a card.");
    const credential = await activeCredentialFor(tx, personId);
    if (!credential || credential.formatVersion !== 2) {
      return fail("This soldier has no active signed QR credential. Issue or reissue the QR first; the card carries the same credential.");
    }

    const cards = await tx.listNfcCards();
    const active = cards.find(c => c.uid === uid && c.status === "ACTIVE");
    if (active) {
      return fail(
        active.personId === personId
          ? "This card is already this soldier's active card. Revoke it first to write it again."
          : "This card is already active for another soldier. Revoke it there first, or use a new card.",
      );
    }
    if (cards.some(c => c.uid === uid && c.status === "REVOKED")) {
      return fail("This card was revoked and tablets refuse it. Use a new card.");
    }

    const derived = cardKeysFor(uid);
    if (!derived) return fail("NFC card keys are not configured on the dashboard.");
    const now = nowIso();
    const pending = cards.find(c => c.uid === uid && c.personId === personId && c.status === "PENDING");
    const card: NfcCard = {
      id: pending?.id ?? newInternalId(),
      uid,
      personId,
      credentialId: credential.id,
      credentialVersion: credential.version,
      keyVersion: derived.keyVersion,
      status: "PENDING",
      preparedAt: now,
      preparedBy: actor.id,
      issuedAt: null,
      issuedBy: null,
      revokedAt: null,
      revokedBy: null,
      revocationReason: null,
      replacedByCardId: null,
    };
    if (pending) await tx.updateNfcCard(card);
    else await tx.insertNfcCard(card);
    await audit(
      "NFC_CARD_ISSUE_STARTED",
      "NFC_CARD",
      card.id,
      `Started writing NFC card ${formatUid(uid)} for ${person.displayId} (credential v${credential.version}, key v${derived.keyVersion})`,
    );
    return ok({
      cardId: card.id,
      uid,
      keyVersion: derived.keyVersion,
      keys: derived.keys,
      identityFile: Buffer.from(encodeIdentityFile(credential.payload)).toString("hex").toUpperCase(),
      label: person.displayId,
    });
  });
}

export async function confirmCardIssued(
  cardId: string,
  uidText: string,
  actor: Actor,
): Promise<ServiceResult<NfcCard>> {
  const uid = normaliseUid(uidText);
  return runTransaction(actor, async (tx, audit) => {
    const card = await tx.getNfcCard(cardId);
    if (!card || card.status !== "PENDING" || card.uid !== uid) {
      return fail("This card write was not started from this dashboard, or was already completed.");
    }
    const credential = await activeCredentialFor(tx, card.personId);
    if (!credential || credential.id !== card.credentialId) {
      return fail("The soldier's QR credential changed while the card was being written. Write the card again.");
    }
    const person = await tx.getPerson(card.personId);
    const now = nowIso();
    const previous = (await tx.listNfcCards()).find(c => c.personId === card.personId && c.status === "ACTIVE");
    if (previous) {
      await tx.updateNfcCard({
        ...previous,
        status: "REPLACED",
        revokedAt: now,
        revokedBy: actor.id,
        revocationReason: "Replaced by a new card",
        replacedByCardId: card.id,
      });
      await audit("NFC_CARD_REPLACED", "NFC_CARD", previous.id, `NFC card ${formatUid(previous.uid)} replaced by ${formatUid(card.uid)}`);
    }
    const issued: NfcCard = { ...card, status: "ACTIVE", issuedAt: now, issuedBy: actor.id };
    await tx.updateNfcCard(issued);
    await audit(
      "NFC_CARD_ISSUED",
      "NFC_CARD",
      card.id,
      `Issued NFC card ${formatUid(card.uid)} to ${person?.displayId ?? card.personId} (credential v${card.credentialVersion})`,
    );
    return ok(issued);
  });
}

export async function revokeCard(cardId: string, reason: string, actor: Actor): Promise<ServiceResult<NfcCard>> {
  const r = validateReason(reason);
  if (!r.ok) return invalid(r.errors);
  return runTransaction(actor, async (tx, audit) => {
    const card = await tx.getNfcCard(cardId);
    if (!card || card.status !== "ACTIVE") return fail("Only an active card can be revoked.");
    const revoked: NfcCard = {
      ...card,
      status: "REVOKED",
      revokedAt: nowIso(),
      revokedBy: actor.id,
      revocationReason: r.value,
    };
    await tx.updateNfcCard(revoked);
    await audit("NFC_CARD_REVOKED", "NFC_CARD", card.id, `Revoked NFC card ${formatUid(card.uid)}`);
    return ok(revoked);
  });
}

/** Cards of one soldier, newest first (PENDING writes that never finished included). */
export async function listCardsForPerson(personId: string): Promise<NfcCard[]> {
  const cards = await getRepository().listNfcCards();
  return cards.filter(c => c.personId === personId).sort((a, b) => b.preparedAt.localeCompare(a.preparedAt));
}

/** UIDs tablets must refuse (lost, damaged or replaced cards). */
export async function listWithdrawnCardUids(): Promise<string[]> {
  const cards = await getRepository().listNfcCards();
  const live = new Set(cards.filter(c => c.status === "ACTIVE").map(c => c.uid));
  return [...new Set(cards.filter(c => (c.status === "REVOKED" || c.status === "REPLACED") && !live.has(c.uid)).map(c => c.uid))].sort();
}
