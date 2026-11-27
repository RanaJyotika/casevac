/* eslint-disable no-bitwise */
/**
 * MIFARE DESFire EV2/EV3 client: AuthenticateEV2First, EV2 secure messaging
 * (CommMode MAC and Full) and the commands the CASEVAC card needs.
 *
 * Transport-agnostic and free of React Native imports: the tablet plugs in
 * Android IsoDep (Phase 3.1), the issuing desk plugs in PC/SC with the
 * ACR122U (Phase 2.1). Commands are ISO 7816-4 wrapped native commands:
 * 90 INS 00 00 Lc data 00 → data 91 status.
 *
 * Checked against NXP AN12196 worked examples (authentication, a Full-mode
 * command, a Full-mode response) in __tests__/desfire.test.ts.
 */
import {
  BLOCK,
  cbcDecrypt,
  cbcEncrypt,
  cmac,
  cmacTruncated,
  concat,
  crc32Desfire,
  encryptBlock,
  equalBytes,
  padM2,
  unpadM2,
  xor,
} from './crypto';

/* ------------------------------- Transport ------------------------------- */

/** Sends one APDU and returns the card's reply (data ‖ SW1 SW2). */
export interface CardTransport {
  transceive(apdu: Uint8Array): Promise<Uint8Array>;
}

export type RandomSource = (count: number) => Promise<Uint8Array>;

/* --------------------------------- Errors -------------------------------- */

const STATUS_NAMES: Readonly<Record<number, string>> = {
  0x0c: 'NO_CHANGES',
  0x0e: 'OUT_OF_EEPROM',
  0x1c: 'ILLEGAL_COMMAND',
  0x1e: 'INTEGRITY_ERROR',
  0x40: 'NO_SUCH_KEY',
  0x7e: 'LENGTH_ERROR',
  0x9d: 'PERMISSION_DENIED',
  0x9e: 'PARAMETER_ERROR',
  0xa0: 'APPLICATION_NOT_FOUND',
  0xae: 'AUTHENTICATION_ERROR',
  0xbe: 'BOUNDARY_ERROR',
  0xca: 'COMMAND_ABORTED',
  0xde: 'DUPLICATE_ERROR',
  0xee: 'MEMORY_ERROR',
  0xf0: 'FILE_NOT_FOUND',
};

export type DesfireErrorCode =
  | 'NO_CHANGES'
  | 'OUT_OF_EEPROM'
  | 'ILLEGAL_COMMAND'
  | 'INTEGRITY_ERROR'
  | 'NO_SUCH_KEY'
  | 'LENGTH_ERROR'
  | 'PERMISSION_DENIED'
  | 'PARAMETER_ERROR'
  | 'APPLICATION_NOT_FOUND'
  | 'AUTHENTICATION_ERROR'
  | 'BOUNDARY_ERROR'
  | 'COMMAND_ABORTED'
  | 'MEMORY_ERROR'
  | 'FILE_NOT_FOUND'
  | 'DUPLICATE_ERROR'
  /** Status byte we do not know. */
  | 'CARD_ERROR'
  /** Reply was not a DESFire reply (wrong SW1, too short). */
  | 'BAD_REPLY'
  /** Reply MAC did not verify: tampering or a lost frame. */
  | 'RESPONSE_MAC'
  /** The card did not prove it holds the key. */
  | 'CARD_NOT_AUTHENTIC'
  | 'NOT_AUTHENTICATED'
  | 'TOO_LONG';

export class DesfireError extends Error {
  constructor(
    public readonly code: DesfireErrorCode,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'DesfireError';
  }
}

function statusError(status: number): DesfireError {
  const name = STATUS_NAMES[status] as DesfireErrorCode | undefined;
  return new DesfireError(
    name ?? 'CARD_ERROR',
    `Card refused the command (status 0x${status
      .toString(16)
      .padStart(2, '0')}${name ? ` ${name}` : ''}).`,
    status,
  );
}

/* ------------------------------ Byte helpers ----------------------------- */

const STATUS_OK = 0x00;
const STATUS_MORE = 0xaf;
/** Longest Lc we send in one short APDU. */
export const MAX_APDU_DATA = 250;

export function u24le(n: number): Uint8Array {
  return Uint8Array.of(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff);
}

export function readU24le(b: Uint8Array, at: number): number {
  return b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
}

function rotateLeft(b: Uint8Array): Uint8Array {
  return concat(b.subarray(1), b.subarray(0, 1));
}

function wrap(ins: number, data: Uint8Array): Uint8Array {
  if (data.length > MAX_APDU_DATA) {
    throw new DesfireError('TOO_LONG', 'Command data too long for one frame.');
  }
  return data.length === 0
    ? Uint8Array.of(0x90, ins, 0x00, 0x00, 0x00)
    : concat(Uint8Array.of(0x90, ins, 0x00, 0x00, data.length), data, Uint8Array.of(0x00));
}

/* ---------------------------- Secure messaging --------------------------- */

export type CommMode = 'PLAIN' | 'MAC' | 'FULL';

/**
 * EV2 secure messaging state after AuthenticateEV2First: transaction
 * identifier, session keys and the command counter (sent LSB first).
 */
export class Ev2Session {
  constructor(
    readonly ti: Uint8Array,
    readonly encKey: Uint8Array,
    readonly macKey: Uint8Array,
    public cmdCtr = 0,
  ) {}

  /** SV1/SV2 and the session keys (NT4H2421Gx §9.1.7, AN12196 Table 14). */
  static fromAuthentication(
    key: Uint8Array,
    rndA: Uint8Array,
    rndB: Uint8Array,
    ti: Uint8Array,
  ): Ev2Session {
    const tail = concat(
      rndA.subarray(0, 2),
      xor(rndA.subarray(2, 8), rndB.subarray(0, 6)),
      rndB.subarray(6, 16),
      rndA.subarray(8, 16),
    );
    const sv1 = concat(Uint8Array.of(0xa5, 0x5a, 0x00, 0x01, 0x00, 0x80), tail);
    const sv2 = concat(Uint8Array.of(0x5a, 0xa5, 0x00, 0x01, 0x00, 0x80), tail);
    return new Ev2Session(ti, cmac(key, sv1), cmac(key, sv2));
  }

  private ctr(n: number): Uint8Array {
    return Uint8Array.of(n & 0xff, (n >> 8) & 0xff);
  }

  private iv(label: [number, number], counter: number): Uint8Array {
    const block = new Uint8Array(BLOCK);
    block.set(label, 0);
    block.set(this.ti, 2);
    block.set(this.ctr(counter), 6);
    return encryptBlock(this.encKey, block);
  }

  /** IV for command data: E(SesAuthENC, A5 5A ‖ TI ‖ CmdCtr ‖ 0…). */
  commandIv(): Uint8Array {
    return this.iv([0xa5, 0x5a], this.cmdCtr);
  }

  /** IV for response data: E(SesAuthENC, 5A A5 ‖ TI ‖ CmdCtr+1 ‖ 0…). */
  responseIv(): Uint8Array {
    return this.iv([0x5a, 0xa5], this.cmdCtr + 1);
  }

  /** Command payload after INS: header ‖ (data | E(data)) ‖ MACt. */
  wrapCommand(
    cmd: number,
    header: Uint8Array,
    data: Uint8Array,
    mode: CommMode,
  ): Uint8Array {
    if (mode === 'PLAIN') {
      return concat(header, data);
    }
    const body =
      mode === 'FULL' && data.length > 0
        ? cbcEncrypt(this.encKey, this.commandIv(), padM2(data))
        : data;
    const mac = cmacTruncated(
      this.macKey,
      concat(Uint8Array.of(cmd), this.ctr(this.cmdCtr), this.ti, header, body),
    );
    return concat(header, body, mac);
  }

  /**
   * Checks a successful reply (status 00) and returns its plain data.
   * Advances the command counter only when the MAC verifies.
   */
  unwrapResponse(status: number, payload: Uint8Array, mode: CommMode): Uint8Array {
    if (mode === 'PLAIN') {
      this.cmdCtr += 1;
      return payload;
    }
    if (payload.length < 8) {
      throw new DesfireError('BAD_REPLY', 'Reply too short for its MAC.');
    }
    const body = payload.subarray(0, payload.length - 8);
    const mac = payload.subarray(payload.length - 8);
    const expected = cmacTruncated(
      this.macKey,
      concat(Uint8Array.of(status), this.ctr(this.cmdCtr + 1), this.ti, body),
    );
    if (!equalBytes(mac, expected)) {
      throw new DesfireError(
        'RESPONSE_MAC',
        'The card reply failed its integrity check. Hold the card still and try again.',
      );
    }
    let out: Uint8Array = body;
    if (mode === 'FULL' && body.length > 0) {
      if (body.length % BLOCK !== 0) {
        throw new DesfireError('BAD_REPLY', 'Encrypted reply is not whole blocks.');
      }
      const plain = unpadM2(cbcDecrypt(this.encKey, this.responseIv(), body));
      if (!plain) {
        throw new DesfireError('BAD_REPLY', 'Encrypted reply has bad padding.');
      }
      out = plain;
    }
    this.cmdCtr += 1;
    return out;
  }
}

/* ------------------------------ File settings ---------------------------- */

export interface FileSettings {
  fileType: number;
  commSettings: number;
  accessRights: Uint8Array;
  /** Standard / backup data files. */
  fileSize?: number;
  /** Record files. */
  recordSize?: number;
  maxRecords?: number;
  currentRecords?: number;
}

export const FILE_TYPE_STANDARD = 0x00;
export const FILE_TYPE_LINEAR_RECORD = 0x03;

export function parseFileSettings(b: Uint8Array): FileSettings {
  if (b.length < 7) {
    throw new DesfireError('BAD_REPLY', 'File settings too short.');
  }
  const base = {
    fileType: b[0],
    commSettings: b[1],
    accessRights: b.slice(2, 4),
  };
  if (b[0] === 0x03 || b[0] === 0x04) {
    if (b.length < 13) {
      throw new DesfireError('BAD_REPLY', 'Record file settings too short.');
    }
    return {
      ...base,
      recordSize: readU24le(b, 4),
      maxRecords: readU24le(b, 7),
      currentRecords: readU24le(b, 10),
    };
  }
  return { ...base, fileSize: readU24le(b, 4) };
}

/* --------------------------------- Client -------------------------------- */

const INS = {
  SELECT_APPLICATION: 0x5a,
  AUTHENTICATE_EV2_FIRST: 0x71,
  ADDITIONAL_FRAME: 0xaf,
  READ_DATA: 0xad,
  READ_RECORDS: 0xab,
  WRITE_RECORD: 0x8b,
  WRITE_DATA: 0x8d,
  COMMIT_TRANSACTION: 0xc7,
  ABORT_TRANSACTION: 0xa7,
  GET_FILE_SETTINGS: 0xf5,
  GET_CARD_UID: 0x51,
  GET_APPLICATION_IDS: 0x6a,
  CREATE_APPLICATION: 0xca,
  DELETE_APPLICATION: 0xda,
  CREATE_STD_DATA_FILE: 0xcd,
  CREATE_LINEAR_RECORD_FILE: 0xc1,
  CHANGE_KEY: 0xc4,
} as const;

/** The PICC (card) level, where applications are created. */
export const PICC_AID = 0x000000;

export class DesfireClient {
  private session: Ev2Session | null = null;
  private authKeyNo: number | null = null;

  constructor(
    private readonly transport: CardTransport,
    private readonly random: RandomSource,
  ) {}

  get authenticatedKey(): number | null {
    return this.session ? this.authKeyNo : null;
  }

  /** One exchange: returns status and data, following 91 AF reply chains. */
  private async exchange(
    ins: number,
    data: Uint8Array,
    followChain = true,
  ): Promise<{ status: number; payload: Uint8Array }> {
    let reply = await this.transport.transceive(wrap(ins, data));
    const parts: Uint8Array[] = [];
    for (;;) {
      if (reply.length < 2 || reply[reply.length - 2] !== 0x91) {
        this.session = null;
        throw new DesfireError('BAD_REPLY', 'Not a DESFire reply.');
      }
      const status = reply[reply.length - 1];
      parts.push(reply.subarray(0, reply.length - 2));
      if (status === STATUS_MORE && followChain) {
        reply = await this.transport.transceive(wrap(INS.ADDITIONAL_FRAME, new Uint8Array()));
        continue;
      }
      return { status, payload: concat(...parts) };
    }
  }

  private async command(
    ins: number,
    header: Uint8Array,
    data: Uint8Array,
    commandMode: CommMode,
    responseMode: CommMode,
  ): Promise<Uint8Array> {
    const session = this.session;
    if (!session && (commandMode !== 'PLAIN' || responseMode !== 'PLAIN')) {
      throw new DesfireError('NOT_AUTHENTICATED', 'Authenticate with the card first.');
    }
    const payload = session
      ? session.wrapCommand(ins, header, data, commandMode)
      : concat(header, data);
    const { status, payload: reply } = await this.exchange(ins, payload);
    if (status !== STATUS_OK) {
      // Any error ends the authenticated session on the card.
      this.session = null;
      throw statusError(status);
    }
    if (!session) {
      return reply;
    }
    try {
      return session.unwrapResponse(status, reply, responseMode);
    } catch (e) {
      this.session = null;
      throw e;
    }
  }

  /** Selects the application; ends any authentication. */
  async selectApplication(aid: number): Promise<void> {
    this.session = null;
    this.authKeyNo = null;
    const { status } = await this.exchange(INS.SELECT_APPLICATION, u24le(aid));
    if (status !== STATUS_OK) {
      throw statusError(status);
    }
  }

  /** AuthenticateEV2First with an AES-128 key; starts a new session. */
  async authenticateEv2First(keyNo: number, key: Uint8Array): Promise<void> {
    this.session = null;
    this.authKeyNo = null;
    const zeroIv = new Uint8Array(BLOCK);
    const first = await this.exchange(
      INS.AUTHENTICATE_EV2_FIRST,
      Uint8Array.of(keyNo, 0x00),
      false,
    );
    if (first.status !== STATUS_MORE) {
      throw statusError(first.status);
    }
    if (first.payload.length !== 16) {
      throw new DesfireError('BAD_REPLY', 'Unexpected authentication reply.');
    }
    const rndB = cbcDecrypt(key, zeroIv, first.payload);
    const rndA = await this.random(16);
    const second = await this.exchange(
      INS.ADDITIONAL_FRAME,
      cbcEncrypt(key, zeroIv, concat(rndA, rotateLeft(rndB))),
      false,
    );
    if (second.status !== STATUS_OK) {
      throw statusError(second.status);
    }
    if (second.payload.length !== 32) {
      throw new DesfireError('BAD_REPLY', 'Unexpected authentication reply.');
    }
    const answer = cbcDecrypt(key, zeroIv, second.payload);
    const ti = answer.slice(0, 4);
    if (!equalBytes(answer.subarray(4, 20), rotateLeft(rndA))) {
      throw new DesfireError(
        'CARD_NOT_AUTHENTIC',
        'This card could not prove it is a genuine CASEVAC card.',
      );
    }
    this.session = Ev2Session.fromAuthentication(key, rndA, rndB, ti);
    this.authKeyNo = keyNo;
  }

  async readData(
    fileNo: number,
    offset: number,
    length: number,
    mode: CommMode = 'FULL',
  ): Promise<Uint8Array> {
    return this.command(
      INS.READ_DATA,
      concat(Uint8Array.of(fileNo), u24le(offset), u24le(length)),
      new Uint8Array(),
      mode === 'PLAIN' ? 'PLAIN' : 'MAC',
      mode,
    );
  }

  /**
   * Reads `count` records ending `offset` records before the newest
   * (0, 0 = every record). Records come back oldest first, concatenated.
   */
  async readRecords(
    fileNo: number,
    offset = 0,
    count = 0,
    mode: CommMode = 'FULL',
  ): Promise<Uint8Array> {
    return this.command(
      INS.READ_RECORDS,
      concat(Uint8Array.of(fileNo), u24le(offset), u24le(count)),
      new Uint8Array(),
      mode === 'PLAIN' ? 'PLAIN' : 'MAC',
      mode,
    );
  }

  /**
   * Writes into a new record of a record file. Takes effect only after
   * commitTransaction(); a second write before the commit lands in the same
   * record.
   */
  async writeRecord(
    fileNo: number,
    offset: number,
    data: Uint8Array,
    mode: CommMode = 'FULL',
  ): Promise<void> {
    await this.command(
      INS.WRITE_RECORD,
      concat(Uint8Array.of(fileNo), u24le(offset), u24le(data.length)),
      data,
      mode,
      mode === 'PLAIN' ? 'PLAIN' : 'MAC',
    );
  }

  async commitTransaction(): Promise<void> {
    await this.command(INS.COMMIT_TRANSACTION, new Uint8Array(), new Uint8Array(), 'MAC', 'MAC');
  }

  async abortTransaction(): Promise<void> {
    await this.command(INS.ABORT_TRANSACTION, new Uint8Array(), new Uint8Array(), 'MAC', 'MAC');
  }

  async getFileSettings(fileNo: number): Promise<FileSettings> {
    return parseFileSettings(
      await this.command(
        INS.GET_FILE_SETTINGS,
        Uint8Array.of(fileNo),
        new Uint8Array(),
        'MAC',
        'MAC',
      ),
    );
  }

  /** The card's real UID, also when the card shows a random ID on the air. */
  async getCardUid(): Promise<Uint8Array> {
    return this.command(INS.GET_CARD_UID, new Uint8Array(), new Uint8Array(), 'MAC', 'FULL');
  }

  /* ------------------------ Issuing (admin desk only) ------------------------ */

  /** Applications on the card (PICC level; select PICC_AID first). */
  async getApplicationIds(): Promise<number[]> {
    const mode: CommMode = this.session ? 'MAC' : 'PLAIN';
    const data = await this.command(
      INS.GET_APPLICATION_IDS,
      new Uint8Array(),
      new Uint8Array(),
      mode,
      mode,
    );
    const ids: number[] = [];
    for (let at = 0; at + 3 <= data.length; at += 3) {
      ids.push(readU24le(data, at));
    }
    return ids;
  }

  /**
   * Creates an application at PICC level. Without PICC authentication this
   * relies on the card's default "free create" setting.
   */
  async createApplication(aid: number, keySettings1: number, keySettings2: number): Promise<void> {
    const mode: CommMode = this.session ? 'MAC' : 'PLAIN';
    await this.command(
      INS.CREATE_APPLICATION,
      concat(u24le(aid), Uint8Array.of(keySettings1, keySettings2)),
      new Uint8Array(),
      mode,
      mode,
    );
  }

  async createStdDataFile(
    fileNo: number,
    commSettings: number,
    accessRights: Uint8Array,
    size: number,
  ): Promise<void> {
    await this.command(
      INS.CREATE_STD_DATA_FILE,
      concat(Uint8Array.of(fileNo, commSettings), accessRights, u24le(size)),
      new Uint8Array(),
      'MAC',
      'MAC',
    );
  }

  async createLinearRecordFile(
    fileNo: number,
    commSettings: number,
    accessRights: Uint8Array,
    recordSize: number,
    maxRecords: number,
  ): Promise<void> {
    await this.command(
      INS.CREATE_LINEAR_RECORD_FILE,
      concat(
        Uint8Array.of(fileNo, commSettings),
        accessRights,
        u24le(recordSize),
        u24le(maxRecords),
      ),
      new Uint8Array(),
      'MAC',
      'MAC',
    );
  }

  /** Writes a standard data file (takes effect at once; no commit). */
  async writeData(
    fileNo: number,
    offset: number,
    data: Uint8Array,
    mode: CommMode = 'FULL',
  ): Promise<void> {
    await this.command(
      INS.WRITE_DATA,
      concat(Uint8Array.of(fileNo), u24le(offset), u24le(data.length)),
      data,
      mode,
      mode === 'PLAIN' ? 'PLAIN' : 'MAC',
    );
  }

  /**
   * Replies of ChangeKey / DeleteApplication: some cards add no MAC. The
   * caller confirms the change by authenticating with the new key anyway.
   */
  private async commandEndingSession(
    ins: number,
    header: Uint8Array,
    data: Uint8Array,
    mode: CommMode,
    sessionEnds: boolean,
  ): Promise<void> {
    const session = this.session;
    if (!session) {
      throw new DesfireError('NOT_AUTHENTICATED', 'Authenticate with the card first.');
    }
    const { status, payload } = await this.exchange(
      ins,
      session.wrapCommand(ins, header, data, mode),
    );
    if (status !== STATUS_OK) {
      this.session = null;
      throw statusError(status);
    }
    if (sessionEnds) {
      this.session = null;
      this.authKeyNo = null;
      return;
    }
    if (payload.length === 0) {
      session.cmdCtr += 1;
      return;
    }
    try {
      session.unwrapResponse(status, payload, 'MAC');
    } catch (e) {
      this.session = null;
      throw e;
    }
  }

  /**
   * ChangeKey (AES application keys). Changing the key the session was
   * authenticated with ends the session, as the card does.
   */
  async changeKey(
    keyNo: number,
    newKey: Uint8Array,
    oldKey: Uint8Array,
    keyVersion: number,
  ): Promise<void> {
    const same = this.session !== null && keyNo === this.authKeyNo;
    const data = same
      ? concat(newKey, Uint8Array.of(keyVersion))
      : concat(xor(newKey, oldKey), Uint8Array.of(keyVersion), crc32Desfire(newKey));
    await this.commandEndingSession(INS.CHANGE_KEY, Uint8Array.of(keyNo), data, 'FULL', same);
  }

  /** Deletes an application (authenticated with its master key). Ends the session. */
  async deleteApplication(aid: number): Promise<void> {
    await this.commandEndingSession(
      INS.DELETE_APPLICATION,
      u24le(aid),
      new Uint8Array(),
      'MAC',
      true,
    );
  }

  /**
   * Every record of a linear record file, each `recordSize` bytes, oldest
   * first. An empty file gives [] (DESFire refuses ReadRecords on it).
   */
  async readAllRecords(fileNo: number): Promise<Uint8Array[]> {
    const settings = await this.getFileSettings(fileNo);
    const size = settings.recordSize ?? 0;
    const count = settings.currentRecords ?? 0;
    if (count === 0 || size === 0) {
      return [];
    }
    const all = await this.readRecords(fileNo, 0, 0);
    if (all.length !== size * count) {
      throw new DesfireError('BAD_REPLY', 'Record data has the wrong length.');
    }
    const out: Uint8Array[] = [];
    for (let at = 0; at < all.length; at += size) {
      out.push(all.slice(at, at + size));
    }
    return out;
  }
}
