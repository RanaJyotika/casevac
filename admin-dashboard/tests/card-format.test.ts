import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  accessRightsBytes,
  CARD_AID,
  encodeIdentityFile,
  IDENTITY_FILE_ACCESS,
  IDENTITY_FILE_NO,
  IDENTITY_FILE_SIZE,
  KEY_APP_MASTER,
  KEY_ISSUER,
  KEYS_BY_ROLE,
  MAX_RECORDS,
  parseIdentityFile,
  RECORD_LOG_ACCESS,
  RECORD_LOG_CAPACITY,
  RECORD_LOG_FILE_NO,
  RECORD_SIZE,
} from "@/lib/domain/card-format";
import { parseQrPayload } from "@/lib/domain/qr-format";

/**
 * Cross-implementation vectors: the mobile app's
 * CasevacMobile/__tests__/cardFormat.test.ts pins the same layout numbers and
 * the same identity file hash for the same QR test vector.
 */
const QR_TEST_VECTOR =
  "CASEVAC:2:P:test-vector-01:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222:1:1794470400:aV01UJYw8WEfoOZxVKcXPHXRsav66hFZepc9-O4fVOfNkye5NJ5xHKR1vJNFglteku3Qtw_dySOEBwAtwqS6DQ";
const IDENTITY_FILE_SHA256 = "748fc53a437af2a0f41587b829892bc61d2f013c3dc28230799b2de417bb996f";

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("NFC card layout (shared with the mobile app)", () => {
  it("matches the agreed DESFire EV3 8K layout", () => {
    expect(CARD_AID).toBe(0x435643);
    expect([IDENTITY_FILE_NO, RECORD_LOG_FILE_NO]).toEqual([1, 2]);
    expect([IDENTITY_FILE_SIZE, RECORD_SIZE, MAX_RECORDS]).toEqual([256, 128, 56]);
    expect(IDENTITY_FILE_SIZE + RECORD_LOG_CAPACITY).toBeLessThanOrEqual(7680);
  });

  it("gives tablets read and append only; the issuer alone writes identity and clears the log", () => {
    expect(KEYS_BY_ROLE.TABLET).not.toContain(KEY_APP_MASTER);
    expect(KEYS_BY_ROLE.TABLET).not.toContain(KEY_ISSUER);
    expect(KEYS_BY_ROLE.TABLET).not.toContain(IDENTITY_FILE_ACCESS.write);
    expect(KEYS_BY_ROLE.TABLET).not.toContain(RECORD_LOG_ACCESS.readWrite);
    expect(KEYS_BY_ROLE.TABLET).toContain(RECORD_LOG_ACCESS.write);
    expect(Array.from(accessRightsBytes(IDENTITY_FILE_ACCESS))).toEqual([0x10, 0x21]);
    expect(Array.from(accessRightsBytes(RECORD_LOG_ACCESS))).toEqual([0x10, 0x23]);
  });
});

describe("identity file", () => {
  it("holds the wristband credential exactly; same bytes as the mobile app", () => {
    const file = encodeIdentityFile(QR_TEST_VECTOR);
    expect(file.length).toBe(IDENTITY_FILE_SIZE);
    expect(sha256(file)).toBe(IDENTITY_FILE_SHA256);
    expect(parseIdentityFile(file)).toEqual({ ok: true, credentialPayload: QR_TEST_VECTOR });
    expect(parseQrPayload(QR_TEST_VECTOR).ok).toBe(true);
  });

  it("rejects blank cards, other versions and trailing junk", () => {
    expect(parseIdentityFile(new Uint8Array(IDENTITY_FILE_SIZE))).toEqual({ ok: false, reason: "NOT_CASEVAC" });
    const file = encodeIdentityFile(QR_TEST_VECTOR);
    const v9 = file.slice();
    v9[2] = 9;
    expect(parseIdentityFile(v9)).toEqual({ ok: false, reason: "UNSUPPORTED_VERSION" });
    const junk = file.slice();
    junk[IDENTITY_FILE_SIZE - 1] = 1;
    expect(parseIdentityFile(junk)).toEqual({ ok: false, reason: "MALFORMED" });
    expect(() => encodeIdentityFile("x".repeat(253))).toThrow("too long");
    expect(() => encodeIdentityFile("has space")).toThrow("ASCII");
  });
});
