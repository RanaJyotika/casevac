/**
 * DEMO MODE — simulated patient cards for tablets without NFC (the Android
 * emulator) and for training. Never a real card and never a security
 * boundary: the "card" lives in this tablet's storage.
 *
 * A demo card is built exactly like the issuing desk builds a real one
 * (same layout, same per-card keys, the patient's real signed credential)
 * and is read and written through the same DESFire commands, so the whole
 * read → append → verify path runs as it will with a real card.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  SimulatedDesfireCard,
  simulatedCasevacCard,
  type MasterKeys,
  type SimCardState,
} from '../card/desfire/simulatedCard';
import { toHex } from '../card/desfire/crypto';
import { randomBytes } from '../transfer/random';
import type { CardMasterKeys } from '../identity/provisioningStore';
import type { NfcReader, NfcState, TappedCard } from './nfcReader';

const KEY = 'casevac.demoCards.v1';

/**
 * Fixed, public demo master keys — used only when the tablet has no card
 * keys from the dashboard (demo logins). They open demo cards only.
 */
const DEMO_HEX = {
  appMaster: '00112233445566778899AABBCCDDEE00',
  issuer: '00112233445566778899AABBCCDDEE01',
  read: '00112233445566778899AABBCCDDEE02',
  append: '00112233445566778899AABBCCDDEE03',
};
const hexBytes = (h: string) =>
  Uint8Array.from((h.match(/.{2}/g) ?? []).map(x => parseInt(x, 16)));

export const DEMO_CARD_KEYS: CardMasterKeys = {
  keyVersion: 1,
  read: hexBytes(DEMO_HEX.read),
  append: hexBytes(DEMO_HEX.append),
};

export interface DemoCardInfo {
  uidHex: string;
  patientId: string;
  /** Shown on the demo "card", e.g. the soldier's name and number. */
  label: string;
  createdAt: string;
}

interface Stored {
  info: DemoCardInfo;
  state: SimCardState;
}

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

function syncRandom(n: number): Uint8Array {
  const c = (globalThis as { crypto?: { getRandomValues(b: Uint8Array): Uint8Array } }).crypto;
  if (c?.getRandomValues) {
    return c.getRandomValues(new Uint8Array(n));
  }
  // Demo only: the card's own nonces need not be strong here.
  return Uint8Array.from({ length: n }, () => Math.floor(Math.random() * 256));
}

export class DemoCardStore {
  constructor(private readonly storage: KeyValueStorage = AsyncStorage) {}

  private async all(): Promise<Stored[]> {
    try {
      const raw = await this.storage.getItem(KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async list(): Promise<DemoCardInfo[]> {
    return (await this.all()).map(s => s.info);
  }

  async forPatient(patientId: string): Promise<DemoCardInfo | null> {
    return (await this.all()).find(s => s.info.patientId === patientId)?.info ?? null;
  }

  /** "Issues" a demo card for a patient, as the dashboard desk would. */
  async create(
    patientId: string,
    label: string,
    credentialPayload: string,
    keys: CardMasterKeys,
  ): Promise<DemoCardInfo> {
    const uid = await randomBytes(7);
    uid[0] = 0x04; // NXP manufacturer byte, like a real DESFire UID
    const masters: MasterKeys = {
      appMaster: hexBytes(DEMO_HEX.appMaster),
      issuer: hexBytes(DEMO_HEX.issuer),
      read: keys.read,
      append: keys.append,
    };
    const card = simulatedCasevacCard(uid, masters, credentialPayload, syncRandom);
    const info: DemoCardInfo = {
      uidHex: toHex(uid),
      patientId,
      label,
      createdAt: new Date().toISOString(),
    };
    const rest = (await this.all()).filter(s => s.info.patientId !== patientId);
    await this.storage.setItem(
      KEY,
      JSON.stringify([...rest, { info, state: card.exportState() }]),
    );
    return info;
  }

  async load(uidHex: string): Promise<SimulatedDesfireCard | null> {
    const s = (await this.all()).find(x => x.info.uidHex === uidHex);
    return s ? SimulatedDesfireCard.fromState(s.state, syncRandom) : null;
  }

  async save(uidHex: string, card: SimulatedDesfireCard): Promise<void> {
    const all = await this.all();
    const next = all.map(s =>
      s.info.uidHex === uidHex ? { ...s, state: card.exportState() } : s,
    );
    await this.storage.setItem(KEY, JSON.stringify(next));
  }

  async remove(uidHex: string): Promise<void> {
    const rest = (await this.all()).filter(s => s.info.uidHex !== uidHex);
    await this.storage.setItem(KEY, JSON.stringify(rest));
  }
}

/** The demo "reader": tapping is a button press on screen. */
export class DemoNfcReader implements NfcReader {
  readonly demo = true;
  private listener: ((card: TappedCard) => void) | null = null;

  constructor(readonly cards: DemoCardStore = new DemoCardStore()) {}

  async state(): Promise<NfcState> {
    return 'READY';
  }

  async start(onCard: (card: TappedCard) => void): Promise<void> {
    this.listener = onCard;
  }

  async stop(): Promise<void> {
    this.listener = null;
  }

  /** Simulates holding the demo card to the tablet. */
  async tap(uidHex: string): Promise<boolean> {
    const card = await this.cards.load(uidHex);
    if (!card || !this.listener) {
      return false;
    }
    this.listener({
      uid: card.uid,
      demo: true,
      transport: card,
      finish: () => this.cards.save(uidHex, card),
    });
    return true;
  }
}

let demoReader: DemoNfcReader | null = null;
export function getDemoNfcReader(): DemoNfcReader {
  demoReader ??= new DemoNfcReader();
  return demoReader;
}
