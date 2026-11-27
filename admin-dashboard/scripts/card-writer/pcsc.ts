/**
 * PC/SC access to a USB NFC reader (ACR122U) without native build tools: the
 * operating system's own smart-card library is called through koffi (FFI).
 *
 *   Windows: winscard.dll (Smart Card service; starts when a reader is plugged in)
 *   Linux:   libpcsclite.so.1 (pcscd)
 *   macOS:   PCSC.framework
 *
 * Contactless cards appear to PC/SC like contact cards: the ACR122U passes
 * ISO 7816-4 APDUs through to the DESFire card, and answers the pseudo-APDU
 * FF CA 00 00 00 with the card's UID.
 *
 * Untested against a physical reader until the hardware arrives (roadmap
 * Phase 6); verified so far: the library loads and the service is queried.
 */
import koffi from "koffi";
import type { CardTransport } from "../../../CasevacMobile/src/services/card/desfire/desfire";
import type { CardReaderPort, OpenCard, ReaderStatus } from "./reader-port";

const IS_WIN = process.platform === "win32";
const IS_MAC = process.platform === "darwin";

// Type widths differ per platform: on Windows LONG/DWORD are 32-bit "long",
// on Linux pcsclite they are C "long" (64-bit), on macOS fixed 32-bit.
const DWORD = IS_MAC ? "uint32_t" : "unsigned long";
const LONG = IS_MAC ? "int32_t" : "long";
const CONTEXT = IS_WIN ? "uintptr_t" : IS_MAC ? "int32_t" : "long";
const SUFFIX = IS_WIN ? "A" : "";

const SCARD_SCOPE_USER = 0;
const SCARD_SHARE_SHARED = 2;
const SCARD_PROTOCOL_T0 = 1;
const SCARD_PROTOCOL_T1 = 2;
const SCARD_LEAVE_CARD = 0;

/** PC/SC return codes we explain to people. */
const RC: Record<number, string> = {
  0x8010000b: "Another program is using the card reader. Close other NFC software.",
  0x8010000c: "NO_CARD",
  0x80100009: "The reader was unplugged.",
  0x80100017: "The reader was unplugged.",
  0x8010001d: "NO_READER",
  0x8010001e: "NO_READER",
  0x8010002e: "NO_READER",
  0x80100066: "The card does not answer. Use a MIFARE DESFire EV3 card.",
  0x80100067: "NO_CARD",
  0x80100069: "NO_CARD",
};

export class PcscError extends Error {
  constructor(
    readonly rc: number,
    message: string,
  ) {
    super(message);
    this.name = "PcscError";
  }
  get noCard(): boolean {
    return RC[this.rc] === "NO_CARD";
  }
  get noReader(): boolean {
    return RC[this.rc] === "NO_READER";
  }
}

function check(rc: number, what: string): void {
  const code = rc >>> 0;
  if (code !== 0) {
    const known = RC[code];
    const text = known && known !== "NO_CARD" && known !== "NO_READER" ? known : `${what} failed`;
    throw new PcscError(code, `${text} (PC/SC 0x${code.toString(16)})`);
  }
}

interface Api {
  establish(scope: number, r1: null, r2: null, out: unknown[]): number;
  release(ctx: unknown): number;
  listReaders(ctx: unknown, groups: null, buffer: Buffer | null, length: number[]): number;
  connect(ctx: unknown, reader: string, share: number, protocols: number, card: unknown[], active: number[]): number;
  disconnect(card: unknown, disposition: number): number;
  transmit(
    card: unknown,
    sendPci: { dwProtocol: number; cbPciLength: number },
    send: Buffer,
    sendLength: number,
    recvPci: null,
    recv: Buffer,
    recvLength: number[],
  ): number;
  ioRequestSize: number;
}

let api: Api | null = null;

function load(): Api {
  if (api) return api;
  const lib = koffi.load(
    IS_WIN ? "winscard.dll" : IS_MAC ? "/System/Library/Frameworks/PCSC.framework/PCSC" : "libpcsclite.so.1",
  );
  const ioRequest = koffi.struct("SCARD_IO_REQUEST", { dwProtocol: DWORD, cbPciLength: DWORD });
  const f = (proto: string) => lib.func(proto) as unknown as (...args: unknown[]) => number;
  const establish = f(`${LONG} SCardEstablishContext(${DWORD} scope, void *r1, void *r2, _Out_ ${CONTEXT} *ctx)`);
  const release = f(`${LONG} SCardReleaseContext(${CONTEXT} ctx)`);
  const listReaders = f(
    `${LONG} SCardListReaders${SUFFIX}(${CONTEXT} ctx, const char *groups, uint8_t *readers, _Inout_ ${DWORD} *length)`,
  );
  const connect = f(
    `${LONG} SCardConnect${SUFFIX}(${CONTEXT} ctx, const char *reader, ${DWORD} share, ${DWORD} protocols, _Out_ ${CONTEXT} *card, _Out_ ${DWORD} *active)`,
  );
  const disconnect = f(`${LONG} SCardDisconnect(${CONTEXT} card, ${DWORD} disposition)`);
  const transmit = f(
    `${LONG} SCardTransmit(${CONTEXT} card, const SCARD_IO_REQUEST *sendPci, const uint8_t *send, ${DWORD} sendLength, SCARD_IO_REQUEST *recvPci, uint8_t *recv, _Inout_ ${DWORD} *recvLength)`,
  );
  api = {
    establish: (...a) => establish(...a),
    release: ctx => release(ctx),
    listReaders: (...a) => listReaders(...a),
    connect: (...a) => connect(...a),
    disconnect: (...a) => disconnect(...a),
    transmit: (...a) => transmit(...a),
    ioRequestSize: koffi.sizeof(ioRequest),
  };
  return api;
}

function withContext<T>(work: (a: Api, ctx: unknown) => T): T {
  const a = load();
  const out: unknown[] = [null];
  check(a.establish(SCARD_SCOPE_USER, null, null, out), "Starting the smart-card service");
  try {
    return work(a, out[0]);
  } finally {
    a.release(out[0]);
  }
}

function listReaderNames(a: Api, ctx: unknown): string[] {
  const length = [0];
  const rc = a.listReaders(ctx, null, null, length) >>> 0;
  if (rc !== 0) {
    if (RC[rc] === "NO_READER") return [];
    check(rc, "Listing readers");
  }
  const buffer = Buffer.alloc(length[0]);
  check(a.listReaders(ctx, null, buffer, length), "Listing readers");
  return buffer
    .toString("latin1", 0, length[0])
    .split("\0")
    .filter(name => name.length > 0);
}

/** Prefers the ACR122U's contactless slot when several readers are attached. */
export function pickReader(names: string[]): string | null {
  return names.find(n => /ACR122|PICC|contactless/i.test(n)) ?? names[0] ?? null;
}

function transmitWith(a: Api, card: unknown, protocol: number, apdu: Uint8Array): Uint8Array {
  const recv = Buffer.alloc(512);
  const recvLength = [recv.length];
  check(
    a.transmit(
      card,
      { dwProtocol: protocol, cbPciLength: a.ioRequestSize },
      Buffer.from(apdu),
      apdu.length,
      null,
      recv,
      recvLength,
    ),
    "Talking to the card",
  );
  return new Uint8Array(recv.subarray(0, recvLength[0]));
}

const GET_UID = Uint8Array.of(0xff, 0xca, 0x00, 0x00, 0x00);

function readUid(a: Api, card: unknown, protocol: number): Uint8Array {
  const reply = transmitWith(a, card, protocol, GET_UID);
  const n = reply.length;
  if (n < 3 || reply[n - 2] !== 0x90 || reply[n - 1] !== 0x00) {
    throw new PcscError(0, "The reader could not read the card ID.");
  }
  return reply.slice(0, n - 2);
}

export class PcscReader implements CardReaderPort {
  readonly mode = "pcsc" as const;

  async status(): Promise<ReaderStatus> {
    try {
      return withContext((a, ctx) => {
        const reader = pickReader(listReaderNames(a, ctx));
        if (!reader) return { reader: null, uid: null };
        const card: unknown[] = [null];
        const active = [0];
        const rc = a.connect(ctx, reader, SCARD_SHARE_SHARED, SCARD_PROTOCOL_T0 | SCARD_PROTOCOL_T1, card, active) >>> 0;
        if (rc !== 0) {
          if (RC[rc] === "NO_CARD") return { reader, uid: null };
          check(rc, "Connecting to the card");
        }
        try {
          return { reader, uid: readUid(a, card[0], active[0]) };
        } finally {
          a.disconnect(card[0], SCARD_LEAVE_CARD);
        }
      });
    } catch (e) {
      if (e instanceof PcscError && e.noReader) return { reader: null, uid: null };
      return { reader: null, uid: null, problem: e instanceof Error ? e.message : String(e) };
    }
  }

  async open(): Promise<OpenCard> {
    const a = load();
    const ctxOut: unknown[] = [null];
    check(a.establish(SCARD_SCOPE_USER, null, null, ctxOut), "Starting the smart-card service");
    const ctx = ctxOut[0];
    try {
      const reader = pickReader(listReaderNames(a, ctx));
      if (!reader) throw new PcscError(0x8010002e, "No NFC reader found. Plug in the ACR122U.");
      const card: unknown[] = [null];
      const active = [0];
      check(a.connect(ctx, reader, SCARD_SHARE_SHARED, SCARD_PROTOCOL_T0 | SCARD_PROTOCOL_T1, card, active), "Connecting to the card");
      const uid = readUid(a, card[0], active[0]);
      const transport: CardTransport = {
        async transceive(apdu: Uint8Array) {
          return transmitWith(a, card[0], active[0], apdu);
        },
      };
      return {
        uid,
        transport,
        close() {
          a.disconnect(card[0], SCARD_LEAVE_CARD);
          a.release(ctx);
        },
      };
    } catch (e) {
      a.release(ctx);
      throw e;
    }
  }
}
