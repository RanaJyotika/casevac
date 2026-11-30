/* eslint-disable no-bitwise */
/**
 * A software MIFARE DESFire EV3 card for tests and development — NEVER used
 * as a real card. It speaks the same APDUs as DesfireClient (EV2 auth, MAC
 * and Full secure messaging, linear record files, transactions) and enforces
 * key permissions, so tablet and desk flows can be tested before cards
 * arrive. Its behaviour is our reading of the DESFire documentation; the
 * real card has the final word (roadmap Phase 6). The crypto itself is
 * checked separately against NXP's published examples.
 */
import {
  accessRightsBytes,
  APP_KEY_COUNT,
  CARD_AID,
  encodeIdentityFile,
  IDENTITY_FILE_ACCESS,
  IDENTITY_FILE_NO,
  IDENTITY_FILE_SIZE,
  MAX_RECORDS,
  RECORD_LOG_ACCESS,
  RECORD_LOG_FILE_NO,
  RECORD_SIZE,
  type FileAccess,
} from '../cardLayout';
import { cardKey } from './cardKeys';
import {
  BLOCK,
  cbcDecrypt,
  cbcEncrypt,
  cmacTruncated,
  concat,
  crc32Desfire,
  equalBytes,
  padM2,
  unpadM2,
  xor,
} from './crypto';
import {
  Ev2Session,
  FILE_TYPE_LINEAR_RECORD,
  FILE_TYPE_STANDARD,
  PICC_AID,
  readU24le,
  u24le,
  type CardTransport,
  type CommMode,
} from './desfire';

interface SimFile {
  type: 'STANDARD' | 'LINEAR_RECORD';
  comm: CommMode;
  access: FileAccess;
  data: Uint8Array;
  recordSize: number;
  maxRecords: number;
  records: Uint8Array[];
}

interface SimApp {
  keys: Uint8Array[];
  files: Map<number, SimFile>;
}

/** A simulated card's stored content as JSON-safe data (hex bytes). */
export interface SimCardState {
  v: 1;
  uid: string;
  apps: {
    aid: number;
    keys: string[];
    files: {
      no: number;
      type: 'STANDARD' | 'LINEAR_RECORD';
      comm: CommMode;
      access: FileAccess;
      data: string;
      recordSize: number;
      maxRecords: number;
      records: string[];
    }[];
  }[];
}

const COMM_BYTE: Record<CommMode, number> = { PLAIN: 0x00, MAC: 0x01, FULL: 0x03 };
const COMM_FROM_BYTE: Record<number, CommMode> = { 0x00: 'PLAIN', 0x01: 'MAC', 0x03: 'FULL' };

function accessFromBytes(b0: number, b1: number): FileAccess {
  return { readWrite: b0 >> 4, change: b0 & 0x0f, read: b1 >> 4, write: b1 & 0x0f };
}
const ST = {
  OK: 0x00,
  MORE: 0xaf,
  NO_SUCH_KEY: 0x40,
  LENGTH: 0x7e,
  PERMISSION: 0x9d,
  APP_NOT_FOUND: 0xa0,
  AUTH: 0xae,
  BOUNDARY: 0xbe,
  INTEGRITY: 0x1e,
  ILLEGAL: 0x1c,
  PARAMETER: 0x9e,
  FILE_NOT_FOUND: 0xf0,
  DUPLICATE: 0xde,
};

/** Thrown by transceive when the card "leaves the field", like Android's TagLostException. */
export class TagLostError extends Error {
  constructor() {
    super('Tag was lost.');
    this.name = 'TagLostError';
  }
}

function defaultRandom(n: number): Uint8Array {
  const c = (globalThis as { crypto?: { getRandomValues(b: Uint8Array): Uint8Array } }).crypto;
  if (!c) {
    throw new Error('No random source for the simulated card');
  }
  return c.getRandomValues(new Uint8Array(n));
}

const rotateLeft = (b: Uint8Array) => concat(b.subarray(1), b.subarray(0, 1));

export class SimulatedDesfireCard implements CardTransport {
  private apps = new Map<number, SimApp>();
  private selected: SimApp | null = null;
  private selectedAid: number | null = null;
  private auth: { keyNo: number; session: Ev2Session } | null = null;
  private pendingAuth: { keyNo: number; key: Uint8Array; rndB: Uint8Array } | null = null;
  private pendingRecords = new Map<number, Uint8Array>();
  private chained: Uint8Array | null = null;
  private chainedStatus = ST.OK;
  private tearOnCommit = false;
  private present = true;
  /** Every APDU received, for tests. */
  readonly log: Uint8Array[] = [];

  constructor(
    readonly uid: Uint8Array,
    private readonly random: (n: number) => Uint8Array = defaultRandom,
    /** Bytes per reply frame; small, so reply chaining is exercised. */
    private readonly frameSize = 60,
  ) {}

  /* ------------------------ Out-of-band setup ------------------------ */

  createApplication(aid: number, keys: Uint8Array[]): void {
    this.apps.set(aid, { keys: keys.map(k => k.slice()), files: new Map() });
  }

  createStandardFile(
    aid: number,
    fileNo: number,
    size: number,
    comm: CommMode,
    access: FileAccess,
    data?: Uint8Array,
  ): void {
    const content = new Uint8Array(size);
    if (data) {
      content.set(data.subarray(0, size));
    }
    this.app(aid).files.set(fileNo, {
      type: 'STANDARD', comm, access, data: content, recordSize: 0, maxRecords: 0, records: [],
    });
  }

  createLinearRecordFile(
    aid: number,
    fileNo: number,
    recordSize: number,
    maxRecords: number,
    comm: CommMode,
    access: FileAccess,
  ): void {
    this.app(aid).files.set(fileNo, {
      type: 'LINEAR_RECORD', comm, access, data: new Uint8Array(), recordSize, maxRecords, records: [],
    });
  }

  /** Committed records of a file, for tests. */
  records(aid: number, fileNo: number): Uint8Array[] {
    return this.app(aid).files.get(fileNo)?.records.map(r => r.slice()) ?? [];
  }

  /** Everything the card stores (not session state), to keep a demo card between app runs. */
  exportState(): SimCardState {
    const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return {
      v: 1,
      uid: hex(this.uid),
      apps: [...this.apps.entries()].map(([aid, app]) => ({
        aid,
        keys: app.keys.map(hex),
        files: [...app.files.entries()].map(([no, f]) => ({
          no,
          type: f.type,
          comm: f.comm,
          access: f.access,
          data: hex(f.data),
          recordSize: f.recordSize,
          maxRecords: f.maxRecords,
          records: f.records.map(hex),
        })),
      })),
    };
  }

  static fromState(
    state: SimCardState,
    random?: (n: number) => Uint8Array,
  ): SimulatedDesfireCard {
    const bytes = (h: string) =>
      Uint8Array.from((h.match(/.{2}/g) ?? []).map(x => parseInt(x, 16)));
    const card = new SimulatedDesfireCard(bytes(state.uid), random);
    for (const app of state.apps) {
      card.apps.set(app.aid, {
        keys: app.keys.map(bytes),
        files: new Map(
          app.files.map(f => [
            f.no,
            {
              type: f.type,
              comm: f.comm,
              access: f.access,
              data: bytes(f.data),
              recordSize: f.recordSize,
              maxRecords: f.maxRecords,
              records: f.records.map(bytes),
            },
          ]),
        ),
      });
    }
    return card;
  }

  /** The next CommitTransaction loses the card before it commits. */
  failNextCommit(): void {
    this.tearOnCommit = true;
  }

  /** Card taken away / brought back. */
  setPresent(present: boolean): void {
    this.present = present;
    if (!present) {
      this.reset();
    }
  }

  private app(aid: number): SimApp {
    const a = this.apps.get(aid);
    if (!a) {
      throw new Error(`No application ${aid.toString(16)}`);
    }
    return a;
  }

  private reset() {
    this.selected = null;
    this.selectedAid = null;
    this.auth = null;
    this.pendingAuth = null;
    this.pendingRecords.clear();
    this.chained = null;
  }

  /* ----------------------------- Replies ----------------------------- */

  private reply(status: number, payload: Uint8Array = new Uint8Array()): Uint8Array {
    if (payload.length > this.frameSize) {
      this.chained = payload.slice(this.frameSize);
      this.chainedStatus = status;
      return concat(payload.subarray(0, this.frameSize), Uint8Array.of(0x91, ST.MORE));
    }
    return concat(payload, Uint8Array.of(0x91, status));
  }

  /** Error: no MAC, authentication and any open transaction end. */
  private fail(status: number): Uint8Array {
    this.auth = null;
    this.pendingAuth = null;
    this.pendingRecords.clear();
    return this.reply(status);
  }

  /** Success reply under secure messaging (or plain when not authenticated). */
  private ok(mode: CommMode, data: Uint8Array = new Uint8Array()): Uint8Array {
    const auth = this.auth;
    if (!auth || mode === 'PLAIN') {
      if (auth) {
        auth.session.cmdCtr += 1;
      }
      return this.reply(ST.OK, data);
    }
    const s = auth.session;
    const body =
      mode === 'FULL' && data.length > 0
        ? cbcEncrypt(s.encKey, s.responseIv(), padM2(data))
        : data;
    const ctr = s.cmdCtr + 1;
    const mac = cmacTruncated(
      s.macKey,
      concat(Uint8Array.of(ST.OK, ctr & 0xff, ctr >> 8), s.ti, body),
    );
    s.cmdCtr = ctr;
    return this.reply(ST.OK, concat(body, mac));
  }

  /* ---------------------------- Transceive ---------------------------- */

  async transceive(apdu: Uint8Array): Promise<Uint8Array> {
    if (!this.present) {
      throw new TagLostError();
    }
    this.log.push(apdu.slice());
    if (apdu.length < 5 || apdu[0] !== 0x90 || apdu[2] !== 0 || apdu[3] !== 0) {
      return Uint8Array.of(0x6e, 0x00);
    }
    const ins = apdu[1];
    const data = apdu.length > 5 ? apdu.subarray(5, 5 + apdu[4]) : new Uint8Array();

    if (ins === 0xaf && this.chained) {
      const rest = this.chained;
      this.chained = null;
      return this.reply(this.chainedStatus, rest);
    }
    this.chained = null;
    if (ins === 0xaf && this.pendingAuth) {
      return this.authPart2(data);
    }
    this.pendingAuth = null;

    if (this.selectedAid === PICC_AID && !this.auth && (ins === 0x6a || ins === 0xca)) {
      return this.picc(ins, data);
    }
    switch (ins) {
      case 0x5a:
        return this.select(data);
      case 0x71:
        return this.authPart1(data);
      default:
        return this.secured(ins, data);
    }
  }

  private select(data: Uint8Array): Uint8Array {
    this.reset();
    const aid = readU24le(data, 0);
    if (aid === PICC_AID) {
      this.selectedAid = PICC_AID;
      return this.reply(ST.OK);
    }
    const app = this.apps.get(aid);
    if (!app) {
      return this.reply(ST.APP_NOT_FOUND);
    }
    this.selected = app;
    this.selectedAid = aid;
    return this.reply(ST.OK);
  }

  /** PICC level, not authenticated: list and (free) create applications. */
  private picc(ins: number, data: Uint8Array): Uint8Array {
    if (ins === 0x6a) {
      const ids = [...this.apps.keys()].map(aid => u24le(aid));
      return this.reply(ST.OK, concat(...ids));
    }
    // 0xCA CreateApplication: AID, key settings 1, key settings 2.
    if (data.length < 5) {
      return this.fail(ST.LENGTH);
    }
    const aid = readU24le(data, 0);
    if (this.apps.has(aid)) {
      return this.fail(ST.DUPLICATE);
    }
    const count = data[4] & 0x0f;
    if ((data[4] & 0xc0) !== 0x80 || count === 0 || count > 14) {
      return this.fail(ST.PARAMETER);
    }
    this.createApplication(
      aid,
      Array.from({ length: count }, () => new Uint8Array(16)),
    );
    return this.reply(ST.OK);
  }

  private authPart1(data: Uint8Array): Uint8Array {
    this.auth = null;
    this.pendingRecords.clear();
    if (!this.selected) {
      return this.fail(ST.PERMISSION);
    }
    const keyNo = data[0];
    const key = this.selected.keys[keyNo];
    if (!key) {
      return this.fail(ST.NO_SUCH_KEY);
    }
    const rndB = this.random(16);
    this.pendingAuth = { keyNo, key, rndB };
    return concat(cbcEncrypt(key, new Uint8Array(BLOCK), rndB), Uint8Array.of(0x91, ST.MORE));
  }

  private authPart2(data: Uint8Array): Uint8Array {
    const pending = this.pendingAuth;
    this.pendingAuth = null;
    if (!pending || data.length !== 32) {
      return this.fail(ST.AUTH);
    }
    const zero = new Uint8Array(BLOCK);
    const plain = cbcDecrypt(pending.key, zero, data);
    const rndA = plain.slice(0, 16);
    if (!equalBytes(plain.subarray(16, 32), rotateLeft(pending.rndB))) {
      return this.fail(ST.AUTH);
    }
    const ti = this.random(4);
    const answer = cbcEncrypt(
      pending.key,
      zero,
      concat(ti, rotateLeft(rndA), new Uint8Array(12)),
    );
    this.auth = {
      keyNo: pending.keyNo,
      session: Ev2Session.fromAuthentication(pending.key, rndA, pending.rndB, ti),
    };
    return this.reply(ST.OK, answer);
  }

  /* ------------------------ Secured commands ------------------------ */

  private secured(ins: number, data: Uint8Array): Uint8Array {
    const auth = this.auth;
    if (!auth || !this.selected) {
      return this.fail(ST.AUTH);
    }
    if (data.length < 8) {
      return this.fail(ST.LENGTH);
    }
    const s = auth.session;
    const body = data.subarray(0, data.length - 8);
    const mac = data.subarray(data.length - 8);
    const expected = cmacTruncated(
      s.macKey,
      concat(Uint8Array.of(ins, s.cmdCtr & 0xff, s.cmdCtr >> 8), s.ti, body),
    );
    if (!equalBytes(mac, expected)) {
      return this.fail(ST.INTEGRITY);
    }
    const files = this.selected.files;
    const may = (...keys: number[]) => keys.includes(auth.keyNo);

    switch (ins) {
      case 0xf5: {
        const f = files.get(body[0]);
        if (!f) {
          return this.fail(ST.FILE_NOT_FOUND);
        }
        const head = concat(
          Uint8Array.of(
            f.type === 'STANDARD' ? FILE_TYPE_STANDARD : FILE_TYPE_LINEAR_RECORD,
            COMM_BYTE[f.comm],
          ),
          accessRightsBytes(f.access),
        );
        return this.ok(
          'MAC',
          f.type === 'STANDARD'
            ? concat(head, u24le(f.data.length))
            : concat(head, u24le(f.recordSize), u24le(f.maxRecords), u24le(f.records.length)),
        );
      }
      case 0x51:
        return this.ok('FULL', this.uid);
      case 0xad: {
        const f = files.get(body[0]);
        if (!f || f.type !== 'STANDARD') {
          return this.fail(ST.FILE_NOT_FOUND);
        }
        if (!may(f.access.read, f.access.readWrite)) {
          return this.fail(ST.PERMISSION);
        }
        const offset = readU24le(body, 1);
        let length = readU24le(body, 4);
        if (length === 0) {
          length = f.data.length - offset;
        }
        if (offset + length > f.data.length) {
          return this.fail(ST.BOUNDARY);
        }
        return this.ok(f.comm, f.data.slice(offset, offset + length));
      }
      case 0xab: {
        const f = files.get(body[0]);
        if (!f || f.type !== 'LINEAR_RECORD') {
          return this.fail(ST.FILE_NOT_FOUND);
        }
        if (!may(f.access.read, f.access.readWrite)) {
          return this.fail(ST.PERMISSION);
        }
        const n = f.records.length;
        const offset = readU24le(body, 1);
        let count = readU24le(body, 4);
        if (n === 0 || offset >= n) {
          return this.fail(ST.BOUNDARY);
        }
        if (count === 0) {
          count = n - offset;
        }
        if (offset + count > n) {
          return this.fail(ST.BOUNDARY);
        }
        return this.ok(f.comm, concat(...f.records.slice(n - offset - count, n - offset)));
      }
      case 0x8b: {
        const f = files.get(body[0]);
        if (!f || f.type !== 'LINEAR_RECORD') {
          return this.fail(ST.FILE_NOT_FOUND);
        }
        if (!may(f.access.write, f.access.readWrite)) {
          return this.fail(ST.PERMISSION);
        }
        const offset = readU24le(body, 1);
        const length = readU24le(body, 4);
        let plain: Uint8Array | null = body.subarray(7);
        if (f.comm === 'FULL') {
          if (plain.length === 0 || plain.length % BLOCK !== 0) {
            return this.fail(ST.LENGTH);
          }
          plain = unpadM2(cbcDecrypt(s.encKey, s.commandIv(), plain));
        }
        if (!plain || plain.length !== length) {
          return this.fail(ST.LENGTH);
        }
        if (offset + length > f.recordSize) {
          return this.fail(ST.BOUNDARY);
        }
        let record = this.pendingRecords.get(body[0]);
        if (!record) {
          if (f.records.length >= f.maxRecords) {
            return this.fail(ST.BOUNDARY);
          }
          record = new Uint8Array(f.recordSize);
          this.pendingRecords.set(body[0], record);
        }
        record.set(plain, offset);
        return this.ok('MAC');
      }
      case 0xc7: {
        if (this.tearOnCommit) {
          this.tearOnCommit = false;
          this.setPresent(false);
          throw new TagLostError();
        }
        for (const [fileNo, record] of this.pendingRecords) {
          files.get(fileNo)?.records.push(record);
        }
        this.pendingRecords.clear();
        return this.ok('MAC');
      }
      case 0xa7:
        this.pendingRecords.clear();
        return this.ok('MAC');
      case 0xcd:
      case 0xc1: {
        // Create file: only the application master key (no free create).
        if (auth.keyNo !== 0) {
          return this.fail(ST.PERMISSION);
        }
        const fileNo = body[0];
        if (files.has(fileNo)) {
          return this.fail(ST.DUPLICATE);
        }
        const comm = COMM_FROM_BYTE[body[1]];
        if (!comm) {
          return this.fail(ST.PARAMETER);
        }
        const access = accessFromBytes(body[2], body[3]);
        if (ins === 0xcd) {
          files.set(fileNo, {
            type: 'STANDARD', comm, access, data: new Uint8Array(readU24le(body, 4)),
            recordSize: 0, maxRecords: 0, records: [],
          });
        } else {
          files.set(fileNo, {
            type: 'LINEAR_RECORD', comm, access, data: new Uint8Array(),
            recordSize: readU24le(body, 4), maxRecords: readU24le(body, 7), records: [],
          });
        }
        return this.ok('MAC');
      }
      case 0x8d: {
        const f = files.get(body[0]);
        if (!f || f.type !== 'STANDARD') {
          return this.fail(ST.FILE_NOT_FOUND);
        }
        if (!may(f.access.write, f.access.readWrite)) {
          return this.fail(ST.PERMISSION);
        }
        const offset = readU24le(body, 1);
        const length = readU24le(body, 4);
        let plain: Uint8Array | null = body.subarray(7);
        if (f.comm === 'FULL') {
          if (plain.length === 0 || plain.length % BLOCK !== 0) {
            return this.fail(ST.LENGTH);
          }
          plain = unpadM2(cbcDecrypt(s.encKey, s.commandIv(), plain));
        }
        if (!plain || plain.length !== length) {
          return this.fail(ST.LENGTH);
        }
        if (offset + length > f.data.length) {
          return this.fail(ST.BOUNDARY);
        }
        f.data.set(plain, offset);
        return this.ok('MAC');
      }
      case 0xc4: {
        // ChangeKey: application master key only (key settings 1 = 0x09).
        if (auth.keyNo !== 0) {
          return this.fail(ST.PERMISSION);
        }
        const keyNo = body[0];
        const keys = this.selected.keys;
        if (keyNo >= keys.length) {
          return this.fail(ST.NO_SUCH_KEY);
        }
        const enc = body.subarray(1);
        if (enc.length === 0 || enc.length % BLOCK !== 0) {
          return this.fail(ST.LENGTH);
        }
        const plain = unpadM2(cbcDecrypt(s.encKey, s.commandIv(), enc));
        if (keyNo === auth.keyNo) {
          if (!plain || plain.length !== 17) {
            return this.fail(ST.LENGTH);
          }
          keys[keyNo] = plain.slice(0, 16);
          // The session ends with the key it was opened with.
          this.auth = null;
          return this.reply(ST.OK);
        }
        if (!plain || plain.length !== 21) {
          return this.fail(ST.LENGTH);
        }
        const next = xor(plain.subarray(0, 16), keys[keyNo]);
        if (!equalBytes(crc32Desfire(next), plain.subarray(17, 21))) {
          return this.fail(ST.INTEGRITY);
        }
        keys[keyNo] = next;
        return this.ok('MAC');
      }
      case 0xda: {
        const aid = readU24le(body, 0);
        if (auth.keyNo !== 0 || aid !== this.selectedAid) {
          return this.fail(ST.PERMISSION);
        }
        this.apps.delete(aid);
        this.reset();
        this.selectedAid = PICC_AID;
        return this.reply(ST.OK);
      }
      default:
        return this.fail(ST.ILLEGAL);
    }
  }
}

/* ---------------------- A CASEVAC card, ready to use ---------------------- */

export interface MasterKeys {
  appMaster: Uint8Array;
  issuer: Uint8Array;
  read: Uint8Array;
  append: Uint8Array;
}

/**
 * Builds the CASEVAC layout on a simulated card, as the issuing desk will on
 * a real one (Phase 2): per-card keys from the master keys, the identity file
 * holding the credential, an empty record log.
 */
export function simulatedCasevacCard(
  uid: Uint8Array,
  masters: MasterKeys,
  credentialPayload: string,
  random?: (n: number) => Uint8Array,
): SimulatedDesfireCard {
  const card = new SimulatedDesfireCard(uid, random);
  const keys = [masters.appMaster, masters.issuer, masters.read, masters.append].map(m =>
    cardKey(m, uid),
  );
  if (keys.length !== APP_KEY_COUNT) {
    throw new Error('Key count mismatch');
  }
  card.createApplication(CARD_AID, keys);
  card.createStandardFile(
    CARD_AID,
    IDENTITY_FILE_NO,
    IDENTITY_FILE_SIZE,
    'FULL',
    IDENTITY_FILE_ACCESS,
    encodeIdentityFile(credentialPayload),
  );
  card.createLinearRecordFile(
    CARD_AID,
    RECORD_LOG_FILE_NO,
    RECORD_SIZE,
    MAX_RECORDS,
    'FULL',
    RECORD_LOG_ACCESS,
  );
  return card;
}
