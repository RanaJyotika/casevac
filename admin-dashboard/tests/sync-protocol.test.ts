/**
 * Sync protocol test vector, shared with the tablet
 * (CasevacMobile/__tests__/syncProtocol.test.ts). If either side changes how
 * it builds the signed bytes, one of the two tests fails.
 */
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { expect, it } from "vitest";
import { canonicalJson, eventSigningBytes, requestSigningBytes, type SyncEvent } from "@/lib/sync/protocol";
import { verifyEd25519 } from "@/lib/sync/sync-service";

const SEED = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
const KEY = createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), SEED]),
  format: "der",
  type: "pkcs8",
});

const EVENT: Omit<SyncEvent, "signature"> = {
  eventId: "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
  casualtyId: "22222222-2222-4222-8222-222222222222",
  episodeId: null,
  type: "assessment.recorded",
  schemaV: 1,
  payload: {
    vitals: { spo2: 97, hr: 92, temp: 37.5 },
    conscious: true,
    mechanisms: ["Gunshot", "Blast"],
    note: "Ünïcödé – ok",
    missing: null,
  },
  supersedes: [],
  authorId: "MED-00001",
  facility: "RAP",
  deviceId: "11111111-1111-4111-8111-111111111111",
  deviceSeq: 7,
  recordedAt: "2026-11-25T10:02:03.409Z",
};

const VECTOR = {
  publicKey: "ebVWLo_mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ",
  canonical:
    '{"authorId":"MED-00001","casualtyId":"22222222-2222-4222-8222-222222222222","deviceId":"11111111-1111-4111-8111-111111111111","deviceSeq":7,"episodeId":null,"eventId":"0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b","facility":"RAP","payload":{"conscious":true,"mechanisms":["Gunshot","Blast"],"missing":null,"note":"Ünïcödé – ok","vitals":{"hr":92,"spo2":97,"temp":37.5}},"recordedAt":"2026-11-25T10:02:03.409Z","schemaV":1,"supersedes":[],"type":"assessment.recorded"}',
  eventSignature: "MnZIFfoyC0dqCt2t-hX8pIjhz0ffPjvbJyvVDo3tbQa1CfLyxSU3aBcJF8iRjgFGo21KKMPFpn3eFqKoBoMqAg",
  requestSignature: "09EYpIeWtvleQx0aGQpdWGGQU6SIjxYQYsJkLMrpjk7fuXaHlApBW5K7Vffbqp70t7DTnk1MxStwwQQUEy1JAQ",
};

it("matches the vector the tablet is tested against", () => {
  expect(createPublicKey(KEY).export({ format: "jwk" }).x).toBe(VECTOR.publicKey);
  expect(canonicalJson(EVENT)).toBe(VECTOR.canonical);
  expect(sign(null, eventSigningBytes(EVENT), KEY).toString("base64url")).toBe(VECTOR.eventSignature);
  const request = requestSigningBytes("POST", "/api/mobile/sync/push", "2026-11-25T10:05:00.000Z", JSON.stringify({ events: [] }));
  expect(sign(null, request, KEY).toString("base64url")).toBe(VECTOR.requestSignature);
  expect(verifyEd25519(Buffer.from(VECTOR.publicKey, "base64url"), eventSigningBytes(EVENT), VECTOR.eventSignature)).toBe(true);
});
