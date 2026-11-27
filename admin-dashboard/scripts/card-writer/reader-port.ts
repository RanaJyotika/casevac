/**
 * What the card writer needs from a reader: a real USB reader over PC/SC
 * (pcsc.ts) or a simulated card for development and tests (below).
 */
import { randomBytes } from "node:crypto";
import type { CardTransport } from "../../../CasevacMobile/src/services/card/desfire/desfire";
import { SimulatedDesfireCard } from "../../../CasevacMobile/src/services/card/desfire/simulatedCard";

export interface ReaderStatus {
  /** Reader name, or null when none is plugged in. */
  reader: string | null;
  /** UID of the card on the reader, or null. */
  uid: Uint8Array | null;
  /** A problem to show the admin (service stopped, reader busy…). */
  problem?: string;
}

export interface OpenCard {
  uid: Uint8Array;
  transport: CardTransport;
  close(): void;
}

export interface CardReaderPort {
  readonly mode: "pcsc" | "simulated";
  status(): Promise<ReaderStatus>;
  /** Connects to the card on the reader for one job. */
  open(): Promise<OpenCard>;
}

/**
 * A blank simulated DESFire EV3 card "on the reader". After a card is written,
 * the next request sees a fresh blank card, as if the admin placed a new one.
 * Development and tests only — nothing reaches real hardware.
 */
export class SimulatedReader implements CardReaderPort {
  readonly mode = "simulated" as const;
  card: SimulatedDesfireCard;
  /** Cards written in this session, newest last (tests inspect them). */
  readonly written: SimulatedDesfireCard[] = [];

  constructor(private readonly nextUid: () => Uint8Array = SimulatedReader.randomUid) {
    this.card = new SimulatedDesfireCard(this.nextUid());
  }

  static randomUid(): Uint8Array {
    const uid = new Uint8Array(randomBytes(7));
    uid[0] = 0x04; // NXP manufacturer code
    return uid;
  }

  async status(): Promise<ReaderStatus> {
    return { reader: "Simulated DESFire reader (no hardware)", uid: this.card.uid };
  }

  async open(): Promise<OpenCard> {
    const card = this.card;
    return { uid: card.uid, transport: card, close: () => {} };
  }

  /** Called after a successful write: hand out a new blank card. */
  nextCard(): void {
    this.written.push(this.card);
    this.card = new SimulatedDesfireCard(this.nextUid());
  }
}
