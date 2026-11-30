/**
 * The card writing page writes by itself when a card is placed — but only
 * once per card, and never another card after one was written.
 */
import { describe, expect, it } from "vitest";
import { shouldStartWrite } from "@/components/nfc/card-writer-logic";

const base = { uid: "04512A926B1C80", phase: "idle" as const, attempted: null, busy: false };

describe("automatic card writing", () => {
  it("starts when a card is placed on a connected reader", () => {
    expect(shouldStartWrite(base)).toBe(true);
  });

  it("waits while there is no card", () => {
    expect(shouldStartWrite({ ...base, uid: null })).toBe(false);
  });

  it("never starts twice for the same card, nor during a write", () => {
    expect(shouldStartWrite({ ...base, attempted: base.uid })).toBe(false);
    expect(shouldStartWrite({ ...base, phase: "busy" })).toBe(false);
    expect(shouldStartWrite({ ...base, busy: true })).toBe(false);
  });

  it("retries a failed card only after it is placed again (attempt cleared)", () => {
    expect(shouldStartWrite({ ...base, phase: "error", attempted: base.uid })).toBe(false);
    expect(shouldStartWrite({ ...base, phase: "error", attempted: null })).toBe(true);
  });

  it("does not write another card after one was written", () => {
    expect(shouldStartWrite({ ...base, phase: "done", uid: "04AAAAAAAAAAAA" })).toBe(false);
  });
});
