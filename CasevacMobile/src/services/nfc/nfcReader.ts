/**
 * Tablet NFC reader: the phone/tablet's own NFC radio (Android reader mode,
 * IsoDep) or — on a device without NFC, such as the emulator — demo cards
 * simulated in software (demoCards.ts). Both hand the card session the same
 * thing: the card's UID and a way to send it APDUs.
 */
import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import type { CardTransport } from '../card/desfire/desfire';
import { fromHex, toHex } from '../card/desfire/crypto';

export type NfcState = 'READY' | 'DISABLED' | 'UNSUPPORTED';

export interface TappedCard {
  uid: Uint8Array;
  transport: CardTransport;
  /** True for a simulated demo card. */
  demo: boolean;
  /** Releases the card (and saves a demo card's new content). */
  finish(): Promise<void>;
}

export interface NfcReader {
  readonly demo: boolean;
  state(): Promise<NfcState>;
  /** Listens until stop(); onCard runs for every card tapped. */
  start(onCard: (card: TappedCard) => void): Promise<void>;
  stop(): Promise<void>;
}

interface NativeNfc {
  state(): Promise<string>;
  start(): Promise<void>;
  stop(): Promise<void>;
  transceive(apduHex: string): Promise<string>;
  close(): Promise<void>;
  openSettings(): void;
  addListener(event: string): void;
  removeListeners(count: number): void;
}

const native: NativeNfc | undefined =
  Platform.OS === 'android' ? NativeModules.CasevacNfc : undefined;

/** Emitted by CasevacNfcModule when an IsoDep card enters the field. */
const TAG_EVENT = 'CasevacNfcTag';

class NativeNfcReader implements NfcReader {
  readonly demo = false;
  private subscription: { remove(): void } | null = null;

  async state(): Promise<NfcState> {
    if (!native) {
      return 'UNSUPPORTED';
    }
    try {
      const s = await native.state();
      return s === 'READY' || s === 'DISABLED' ? s : 'UNSUPPORTED';
    } catch {
      return 'UNSUPPORTED';
    }
  }

  async start(onCard: (card: TappedCard) => void): Promise<void> {
    if (!native) {
      return;
    }
    await this.stop();
    const emitter = new NativeEventEmitter(NativeModules.CasevacNfc);
    this.subscription = emitter.addListener(TAG_EVENT, (e: { uid?: string }) => {
      const uid = typeof e?.uid === 'string' ? fromHex(e.uid) : new Uint8Array();
      onCard({
        uid,
        demo: false,
        transport: {
          transceive: async apdu => fromHex(await native.transceive(toHex(apdu))),
        },
        finish: () => native.close().catch(() => undefined),
      });
    });
    await native.start();
  }

  async stop(): Promise<void> {
    this.subscription?.remove();
    this.subscription = null;
    await native?.stop().catch(() => undefined);
  }
}

let nativeReader: NativeNfcReader | null = null;
export function getNativeNfcReader(): NfcReader {
  nativeReader ??= new NativeNfcReader();
  return nativeReader;
}

/** Opens Android's NFC settings (when NFC is switched off). */
export function openNfcSettings(): void {
  native?.openSettings();
}
