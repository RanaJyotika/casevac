# CASEVAC — NFC Patient Card Format (v1)

**Status:** Phase 0 of the NFC roadmap. Byte formats are implemented and tested in software; nothing has been tried on a physical card yet (Phase 6).
**Card:** NXP MIFARE DESFire EV3 8K.
**Code:** `src/services/card/` (mobile) · `admin-dashboard/src/lib/domain/card-format.ts` (dashboard) · tests `__tests__/cardFormat.test.ts`, `admin-dashboard/tests/card-format.test.ts`.

## 1. Model: a bus card for medical records

| Bus card | CASEVAC card |
| --- | --- |
| Balance stored on the card | Patient's record entries stored on the card |
| Recharge counter (only it may add value) | Admin dashboard + USB writer (only it writes the identity) |
| Offline validator: read, debit, log the trip, commit | Doctor's tablet, offline: read all entries, append new ones, commit |
| Depot uploads taps later | Tablet syncs events to the server whenever it is online |
| Blacklist of stolen cards | Revoked credentials in the identity directory |

The record travels with the patient, so it reaches the next doctor even when both tablets are offline and nothing has synced. QR and Bluetooth transfer stay as fallbacks.

## 2. Card layout

DESFire application **AID `0x435643`** ("CVC"), 4 AES-128 application keys, two files, both in **full** communication mode (encrypted and MACed on the air).

| File | No. | DESFire type | Size | Holds |
| --- | --- | --- | --- | --- |
| Identity | `0x01` | Standard data file | 256 bytes | The signed patient credential (§3) |
| Record log | `0x02` | Linear record file | 56 records × 128 bytes = 7,168 bytes | Envelopes of signed events (§5) |

Identity + record log = 7,424 bytes, leaving room on the 8 KB card for the DESFire file system. **To confirm on a real card in Phase 6**; if allocation overhead is larger, `MAX_RECORDS` is the number to lower.

## 3. Keys and access

| Key | Name | Held by |
| --- | --- | --- |
| 0 | Application master | Admin desk only |
| 1 | Issuer | Admin desk only |
| 2 | Read | Admin desk, tablets |
| 3 | Append | Tablets |

| File | Read | Write | Read & write | Change access |
| --- | --- | --- | --- | --- |
| Identity | 2 | 1 | 1 | 0 |
| Record log | 2 | 3 (append a new record only) | 1 (needed to clear) | 0 |

Access-rights bytes as sent to the card: identity `10 21`, record log `10 23`.

- A tablet can read everything and add records; it **cannot** change the identity, clear or rewrite the log, or change keys.
- **Per-card keys:** each card's keys are derived from master keys with NXP AN10922 (AES-128 CMAC), diversification input = card UID (7) ‖ AID (3) ‖ `"CASEVAC"`. Cracking one card opens no other. Implemented in Phase 1.3.
- **Master keys** for keys 0 and 1 never leave the server. Tablets receive the read and append master keys at an online sign-in, with a key version so they can be rotated (Phase 2.4). Holding them in the Android Keystore is open work.
- **Random UID** (privacy, so a passer-by cannot track a soldier by card ID) is recommended; the real UID is then read after authentication and used everywhere below. Decide in Phase 2.

## 4. Compact codec v1

Lossless binary form of a JSON value. `decode(encode(x))` has the same `canonicalJson` as `x`, so sync-event signatures still verify after the card.

| Tag | Meaning |
| --- | --- |
| `00` / `01` / `02` | null / false / true |
| `03` | empty string |
| `04` n | non-negative integer, unsigned LEB128 |
| `05` n | negative integer −n |
| `06` + 8 | float64, big-endian (only non-integers) |
| `07` len + UTF-8 | text |
| `80`–`FF` | dictionary entry 0–127 (one byte) |
| `08` n | dictionary entry 128 + n |
| `09` + 16 | lower-case UUID |
| `0A` + 6 | ISO timestamp `YYYY-MM-DDTHH:MM:SS.sssZ`, ms since 1970 |
| `0B` + 2 | date `YYYY-MM-DD`, days since 1970 |
| `0C` + 2 | time `HH:MM`, minutes of the day |
| `0D` n + items | array |
| `0E` n + (key, value)… | object |

A string is packed only if it round-trips exactly; anything else is stored as text. The dictionary (`DICTIONARY_V1`, 175 words: every event and record field name, event types, facilities, triage colours, procedures, modes, mechanisms) is pinned by hash in the tests. A later version may only **append** words.

## 5. Record log envelopes

One envelope per "Write to card". It starts on a record boundary and is zero-padded to whole records.

```
header (clear, authenticated)
  "CW" | version 01 | flags | seq u16 | body length u16 | keyId length u8 | keyId ASCII
  | check = SHA-256(header)[0..4]
body
  nonce (24) | XChaCha20-Poly1305(unit key, nonce, AAD = header ‖ card UID)
plaintext (deflated when flags bit 0 is set and smaller)
  writer public key (32) | writtenAt ms u48 | event count varint
  | per event: length varint | compact event without signature | Ed25519 signature (64)
```

- **Events** are the tablet's own signed sync events (`sync/protocol.ts`), unchanged. A tablet that reads them from a card can later forward them to the server, which verifies the original tablet's signature.
- **Only the writer's own events** go in its envelope; `buildEnvelope` refuses any event not signed by the writing tablet.
- **Card UID in the AAD:** an envelope copied onto another card does not decrypt.
- **seq** = the number of readable envelopes the writer saw. A reader that finds a different position reports `OUT_OF_ORDER` (dashboard alert, Phase 5.3).
- **Torn writes:** DESFire commits each record separately, so a card pulled away mid-write can leave the first records of an envelope. Readers scan record by record: a header that fails its check, or a body that fails to decrypt, marks that one record unreadable and the scan continues at the next record, where the retried envelope begins. Nothing on the card is ever lost or altered; at worst a few records are wasted.
- A full card is refused before writing (`CARD_FULL`), never half-written.

## 6. Measured size

One RAP evacuation (assessment, interventions and triage, handover, prepare evacuation), the test fixture:

| Form | Bytes |
| --- | --- |
| Sync events as JSON, with signatures | 4,216 |
| Same events, compact codec, without signatures | 1,211 |
| **Sealed envelope on the card** (compact + signatures, deflated, encrypted) | **955 (8 records)** |
| Previous sealed transfer package (JSON + deflate) | about 1,545 |

A second tablet adding two forms took 652 bytes (6 records). The 56-record log holds about six evacuation-sized writes; a casualty's RAP → ADS → FSC chain fits with room to spare.

## 7. Test vectors

Pinned in both test suites so the mobile app and dashboard cannot drift apart.

| Vector | Value |
| --- | --- |
| Identity file for the QR test vector (`test-vector-01`) | SHA-256 `748fc53a437af2a0f41587b829892bc61d2f013c3dc28230799b2de417bb996f` |
| Dictionary v1 (words joined by `\n`) | SHA-256 `d4fe16c23a462e8b5333d8086441ec5fc09de5b1cab8d86d72c20bb314a95121` |
| Compact bytes of `{hr:118, status:"YELLOW", recordedAt:"2026-11-14T09:10:00.000Z", tourniquetTimes:["08:50"], patientId:"2222…", remarks:"GSW"}` | `0e06a304769eee8b0a01a1d9521e40b40d010c0212e80922222222222242228222222222222222960703475357` |
| Tablet A envelope (seed 0x09 key, unit key `test-unit-01`, fixed nonce 0x5a, UID `04512a926b1c80`) | 955 bytes, SHA-256 `c76deb0bc4902247b3f3ff396fab16b2761b3a60656ec8aaf42ecf53abbc828e` |

## 8. Talking to the card (Phase 1)

**Decision (task 1.1): our own DESFire implementation, not NXP TapLinx.** TapLinx is an Android/Java SDK tied to an NXP-registered licence key; the same card logic must also run in the Windows desk writer (Node + PC/SC). The implementation is plain TypeScript on `@noble/ciphers`, with no React Native imports, in `src/services/card/desfire/`:

| File | Does |
| --- | --- |
| `crypto.ts` | AES-128 ECB/CBC, CMAC, truncated MAC, ISO 9797-1 method 2 padding, AN10922 diversification |
| `desfire.ts` | `DesfireClient` over any `CardTransport`: SelectApplication, AuthenticateEV2First, ReadData, ReadRecords, WriteRecord, CommitTransaction, AbortTransaction, GetFileSettings, GetCardUID; EV2 secure messaging in MAC and Full mode; reply chaining |
| `cardKeys.ts` | Per-card keys from master keys (§3) |
| `simulatedCard.ts` | A software DESFire card for tests and development only; enforces keys, permissions and transactions |

How a tablet uses the card:

1. Select application `435643`, AuthenticateEV2First with **key 2**, read the identity file and every record (`readAllRecords`).
2. To add entries: AuthenticateEV2First with **key 3**, then for each 128-byte record of the envelope, WriteRecord + CommitTransaction. One record per transaction is a DESFire rule; a tear between them is handled as described in §5.

Every command after authentication carries a MAC, and every reply's MAC is checked; a failed check ends the session.

**Verified against published vectors:** AES-CMAC (RFC 4493), key diversification (NXP AN10922 Table 2), AuthenticateEV2First APDUs and session keys (NXP AN12196 Table 14), a Full-mode command (AN12196, SetConfiguration) and a Full-mode reply (AN12196 Table 28, GetCardUID). DESFire EV3 uses the same EV2 secure messaging as the NTAG 424 DNA examples in AN12196.

**Still to confirm on a real card (Phase 6):** that ReadRecords returns records oldest first, that Full-mode padding is added to whole-block data, and the largest APDU the tablet's NFC accepts.

## 9. Issuing a card (Phase 2)

Only the admin dashboard writes a card's identity, at the issuing desk, with a USB reader/writer (ACS ACR122U).

```text
browser (soldier profile → "Write NFC card")
  1 ─ server action ─▶ dashboard: check soldier + ACTIVE signed QR, record card PENDING,
                         derive THIS card's 4 keys from the master keys and its UID
  2 ─ POST /issue ───▶ card writer on 127.0.0.1:47121 ─ PC/SC (winscard) ─▶ ACR122U ─▶ card
  3 ─ server action ─▶ dashboard: card ACTIVE (previous card REPLACED), audit
```

**Card writer** (`admin-dashboard/scripts/card-writer/`, `npm run card:writer`): listens on 127.0.0.1 only, serves
only the dashboard origin, holds no keys, writes one card at a time and only when the job's UID is the card on the
reader. It drives the reader through the operating system's PC/SC library via `koffi` (no native build), and runs
the shared `issueCasevacCard` from `src/services/card/desfire/issuing.ts`:

1. PICC level: if the CASEVAC application exists and opens with the factory zero key (a write that stopped
   half-way) or with this card's own key (written before, not active), delete it; if it opens with neither, stop
   (`CARD_IN_USE`).
2. CreateApplication `435643`, key settings `09` / `84` (AES, 4 keys; files and keys changed only with key 0).
3. With the zero key 0: create the identity file and the record log (§2), then ChangeKey 1, 2, 3 and finally 0.
4. With key 1: write the identity file in two 128-byte WriteData commands.
5. Verify as a tablet: key 2 reads the identity back, the log is empty, GetCardUID matches; key 3 authenticates.

**Server side** (`admin-dashboard`): master keys in `.env.local` (`npm run card:keygen`); `nfc_card` table
(migration `0003`) with statuses PENDING · ACTIVE · REPLACED · REVOKED, one active card per soldier and per UID;
withdrawn card UIDs are sent to tablets in the identity directory (`withdrawnCardUids`), and the read and append
master keys at sign-in (`provisioning.cardKeys`). Using both on the tablet is Phase 3.

**Tested** against the simulated card end to end, including a card cut off mid-write, a card from another system,
keys for the wrong card, and a tablet opening the written card with keys it derived itself. ChangeKey is checked
against NXP AN12196 §5.16.1 (CRC32 and the encrypted key data).

**Known gap: the card's top level is not locked yet.** CreateApplication relies on the factory "free create"
setting, and the PICC master key stays the factory DES key. Nobody can read or change a patient's data without our
application keys, but anyone with DESFire tools could format the card and wipe it. Locking it needs the legacy DES
authentication used by blank cards; planned after the cards arrive, so it can be tested on real ones.

## 10. Open points

- Same unit key across RAP, ADS and FSC (client decision; otherwise the next facility cannot read the card).
- Write at handover only, or after every save (recommended: at handover).
- Exact free memory on a real EV3 8K after file allocation (Phase 6).
