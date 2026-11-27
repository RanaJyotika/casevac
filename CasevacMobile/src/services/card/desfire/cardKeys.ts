/**
 * Per-card AES keys (NFC_CARD_FORMAT.md §3): every key on a card is derived
 * from a master key and that card's UID with NXP AN10922, so a key pulled out
 * of one card opens no other card.
 *
 * Diversification input M = card UID (7) ‖ AID (3, as sent to the card) ‖
 * "CASEVAC" — 17 bytes.
 */
import { CARD_AID } from '../cardLayout';
import { concat, diversifyAes128 } from './crypto';
import { u24le } from './desfire';

const SYSTEM_IDENTIFIER = Uint8Array.from('CASEVAC', c => c.charCodeAt(0));

export function diversificationInput(cardUid: Uint8Array): Uint8Array {
  if (cardUid.length !== 7) {
    throw new Error('A DESFire card UID is 7 bytes');
  }
  return concat(cardUid, u24le(CARD_AID), SYSTEM_IDENTIFIER);
}

/** The key a given card holds in one key slot, from that slot's master key. */
export function cardKey(masterKey: Uint8Array, cardUid: Uint8Array): Uint8Array {
  return diversifyAes128(masterKey, diversificationInput(cardUid));
}
