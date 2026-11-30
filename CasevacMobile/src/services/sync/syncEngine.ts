/**
 * One sync run with the dashboard:
 *   1. sign an event for every new or changed form (outbox.ts) — offline too;
 *   2. push the outbox in batches; confirmed events leave it, events the
 *      server refuses for good move to `rejected` for review;
 *   3. pull events other tablets of this unit sent, after the saved cursor.
 * Progress is saved after every batch, so a lost connection loses nothing
 * and the next run resumes at the first event the server did not answer.
 * Only one run at a time: a second call joins the running one.
 */
import { getDeviceIdentity, type DeviceIdentity } from '../transfer/deviceKey';
import {
  getProvisioningStore,
  type ProvisioningStore,
} from '../identity/provisioningStore';
import { collectLocalForms, prepareOutbox, type FormSources } from './outbox';
import { MAX_EVENTS_PER_PUSH, type Facility } from './protocol';
import { createSyncTransport, type SyncTransport } from './syncClient';
import {
  canSync,
  getSyncStateStore,
  type OutboxEntry,
  type RejectedEntry,
  type SyncState,
  type SyncStateStore,
} from './syncState';

export const PULL_PAGE = 200;
const MAX_PULL_PAGES = 10;

export type SyncStatus =
  | 'SYNCED'
  | 'OFFLINE'
  | 'NOT_REGISTERED'
  | 'REFUSED'
  | 'ERROR';

export interface SyncOutcome {
  status: SyncStatus;
  /** Events the server confirmed in this run. */
  sent: number;
  /** Events the server refused for good in this run. */
  rejected: number;
  /** New events from other tablets in this run. */
  received: number;
  message: string;
}

export interface SyncDeps {
  facility: Facility;
  stateStore?: SyncStateStore;
  sources?: FormSources;
  identity?: () => Promise<DeviceIdentity>;
  transport?: (
    identity: DeviceIdentity,
    clock: { offsetMs: number },
  ) => SyncTransport;
  now?: () => number;
  /** Where a refreshed identity directory is saved (default: the app's store). */
  provisioning?: Pick<ProvisioningStore, 'saveFromServer'>;
  /** Events per push (tests use small batches). */
  batchSize?: number;
}

const MESSAGES: Record<SyncStatus, string> = {
  SYNCED: 'Records are up to date with the base server.',
  OFFLINE:
    'The base server could not be reached. Records stay saved on this tablet.',
  NOT_REGISTERED:
    'This tablet is not registered for sync. Sign in online once at base camp.',
  REFUSED: 'The base server refused sync from this tablet.',
  ERROR: 'Sync stopped because of an error. Records stay saved on this tablet.',
};

/** Server errors that mean the tablet may not sync until it signs in again. */
const REGISTRATION_ERRORS: Record<string, string> = {
  UNKNOWN_DEVICE: 'UNKNOWN',
  DEVICE_REVOKED: 'REVOKED',
};

let running: Promise<SyncOutcome> | null = null;

export function runSync(deps: SyncDeps): Promise<SyncOutcome> {
  running ??= syncOnce(deps)
    .catch(
      (): SyncOutcome => ({
        status: 'ERROR',
        sent: 0,
        rejected: 0,
        received: 0,
        message: MESSAGES.ERROR,
      }),
    )
    .finally(() => {
      running = null;
    });
  return running;
}

async function syncOnce(deps: SyncDeps): Promise<SyncOutcome> {
  const store = deps.stateStore ?? getSyncStateStore();
  const now = deps.now ?? Date.now;
  const batchSize = deps.batchSize ?? MAX_EVENTS_PER_PUSH;
  const identity = await (deps.identity ?? getDeviceIdentity)();
  const counts = { sent: 0, rejected: 0, received: 0 };
  const done = (status: SyncStatus, message = MESSAGES[status]) => ({
    status,
    ...counts,
    message,
  });

  // 1. New and changed forms → signed events (works without a connection).
  //    Every change below is applied to the state as saved at that moment
  //    (update), so a card write or read during this run is never lost.
  const forms = await collectLocalForms(deps.sources);
  let state: SyncState = await store.updateAsync(
    async s =>
      (
        await prepareOutbox(s, forms, identity, deps.facility, now())
      ).state,
  );

  if (
    !canSync(state.registration) ||
    state.registration?.deviceId !== identity.deviceId
  ) {
    return done('NOT_REGISTERED');
  }

  const clock = { offsetMs: state.clockOffsetMs };
  const transport = (deps.transport ?? defaultTransport)(identity, clock);
  const keepClock = async () => {
    state = await store.update(s => ({ ...s, clockOffsetMs: clock.offsetMs }));
  };

  // 2. Push, oldest first. Only events the server answered leave the
  //    outbox, so a dropped connection resumes at the first unsent event.
  for (;;) {
    const batch = state.outbox.slice(0, batchSize);
    if (batch.length === 0) {
      break;
    }
    const answer = await transport.push(batch.map(b => b.event));
    if (answer.kind === 'offline') {
      await keepClock();
      return done('OFFLINE');
    }
    if (answer.kind === 'refused') {
      const lost = REGISTRATION_ERRORS[answer.error];
      state = await store.update(s => ({
        ...s,
        clockOffsetMs: clock.offsetMs,
        registration:
          lost && s.registration
            ? { ...s.registration, status: lost }
            : s.registration,
      }));
      return lost
        ? done('NOT_REGISTERED')
        : done('REFUSED', `${MESSAGES.REFUSED} ${answer.message}`);
    }

    const answered = new Set<string>();
    const confirmed: OutboxEntry[] = [];
    const refused: RejectedEntry[] = [];
    answer.results.forEach((result, i) => {
      const entry = batch[i];
      if (!entry) {
        return;
      }
      if (result.status === 'STORED' || result.status === 'DUPLICATE') {
        counts.sent += 1;
        answered.add(entry.event.eventId);
        confirmed.push(entry);
      } else if (result.error === 'UNKNOWN_DEVICE') {
        // Registration catching up (or a relayed tablet not known yet):
        // stays in the outbox for the next run.
      } else {
        counts.rejected += 1;
        answered.add(entry.event.eventId);
        refused.push({
          ...entry,
          error: result.error ?? 'REJECTED',
          message: result.message ?? '',
          at: new Date(now()).toISOString(),
        });
      }
    });
    state = await store.update(s => {
      const ledger = { ...s.ledger };
      for (const entry of confirmed) {
        const latest = ledger[entry.key];
        if (latest && latest.eventId === entry.event.eventId) {
          ledger[entry.key] = { ...latest, confirmed: true };
        }
      }
      return {
        ...s,
        clockOffsetMs: clock.offsetMs,
        ledger,
        rejected: [...s.rejected, ...refused].slice(-200),
        outbox: s.outbox.filter(o => !answered.has(o.event.eventId)),
      };
    });
    if (answered.size === 0) {
      break; // nothing moved: stop rather than loop
    }
  }

  // 3. Pull what other tablets of this unit sent.
  for (let page = 0; page < MAX_PULL_PAGES; page++) {
    const answer = await transport.pull(state.pullCursor, PULL_PAGE);
    if (answer.kind === 'offline') {
      await keepClock();
      return done('OFFLINE');
    }
    if (answer.kind === 'refused') {
      await keepClock();
      return done('REFUSED', `${MESSAGES.REFUSED} ${answer.message}`);
    }
    counts.received += await store.addToInbox(
      answer.events.filter(e => e.deviceId !== identity.deviceId),
    );
    state = await store.update(s => ({
      ...s,
      clockOffsetMs: clock.offsetMs,
      pullCursor: answer.next,
    }));
    if (!answer.more) {
      break;
    }
  }

  // 4. Fresh identity directory and keys (photos, revocations, new soldiers),
  //    so dashboard changes reach this tablet without a new sign-in. A failure
  //    here never fails the sync: the tablet keeps its last download.
  let provisioningVersion = state.provisioningVersion;
  if (transport.provisioning) {
    try {
      const answer = await transport.provisioning(
        state.provisioningVersion ?? null,
      );
      if (answer.kind === 'ok' && answer.provisioning) {
        const saved = await (
          deps.provisioning ?? getProvisioningStore()
        ).saveFromServer(answer.provisioning);
        if (saved) {
          provisioningVersion = answer.version;
        }
      } else if (answer.kind === 'ok') {
        provisioningVersion = answer.version;
      }
    } catch {
      // Keep the directory already on this tablet.
    }
  }

  state = await store.update(s => ({
    ...s,
    clockOffsetMs: clock.offsetMs,
    provisioningVersion,
    lastSyncedAt: new Date(now()).toISOString(),
  }));
  return done('SYNCED');
}

const defaultTransport = (
  identity: DeviceIdentity,
  clock: { offsetMs: number },
): SyncTransport => createSyncTransport({ identity, clock });
