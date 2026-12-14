/**
 * One sync run with the dashboard:
 *   1. sign an event for every new or changed form (outbox.ts) — offline too;
 *   2. push the outbox in batches; confirmed events leave it, events the
 *      server refuses for good move to `rejected` for review;
 *   3. pull events other tablets of this unit sent, after the saved cursor.
 * Progress is saved after every batch, so a lost connection loses nothing.
 * Only one run at a time: a second call joins the running one.
 */
import {
  getDeviceIdentity,
  type DeviceIdentity,
} from '../transfer/deviceKey';
import { collectLocalForms, prepareOutbox, type FormSources } from './outbox';
import { MAX_EVENTS_PER_PUSH, type Facility } from './protocol';
import { createSyncTransport, type SyncTransport } from './syncClient';
import {
  canSync,
  getSyncStateStore,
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
  /**
   * Quick check before sending. Uploads may take long on a weak link, so
   * their timeout is long; this tells an absent server apart much sooner.
   */
  reachable?: () => Promise<boolean>;
  now?: () => number;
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
  const identity = await (deps.identity ?? getDeviceIdentity)();
  const counts = { sent: 0, rejected: 0, received: 0 };
  const done = (status: SyncStatus, message = MESSAGES[status]) => ({
    status,
    ...counts,
    message,
  });

  // 1. New and changed forms → signed events (works without a connection).
  const forms = await collectLocalForms(deps.sources);
  let state: SyncState = (
    await prepareOutbox(await store.load(), forms, identity, deps.facility, now())
  ).state;
  await store.save(state);

  if (
    !canSync(state.registration) ||
    state.registration?.deviceId !== identity.deviceId
  ) {
    return done('NOT_REGISTERED');
  }

  if (deps.reachable && !(await deps.reachable())) {
    return done('OFFLINE');
  }

  const clock = { offsetMs: state.clockOffsetMs };
  const transport = (deps.transport ?? defaultTransport)(identity, clock);
  const save = async () => {
    state = { ...state, clockOffsetMs: clock.offsetMs };
    await store.save(state);
  };

  // 2. Push, oldest first.
  while (state.outbox.length > 0) {
    const batch = state.outbox.slice(0, MAX_EVENTS_PER_PUSH);
    const answer = await transport.push(batch.map(b => b.event));
    if (answer.kind === 'offline') {
      await save();
      return done('OFFLINE');
    }
    if (answer.kind === 'refused') {
      const lost = REGISTRATION_ERRORS[answer.error];
      if (lost && state.registration) {
        state = {
          ...state,
          registration: { ...state.registration, status: lost },
        };
      }
      await save();
      return lost
        ? done('NOT_REGISTERED')
        : done('REFUSED', `${MESSAGES.REFUSED} ${answer.message}`);
    }

    const keep = new Set<number>();
    const ledger = { ...state.ledger };
    const rejected = [...state.rejected];
    answer.results.forEach((result, i) => {
      const entry = batch[i];
      if (result.status === 'STORED' || result.status === 'DUPLICATE') {
        counts.sent += 1;
        const latest = ledger[entry.key];
        if (latest && latest.eventId === entry.event.eventId) {
          ledger[entry.key] = { ...latest, confirmed: true };
        }
      } else if (result.error === 'UNKNOWN_DEVICE') {
        keep.add(i); // registration catching up: try again next run
      } else {
        counts.rejected += 1;
        rejected.push({
          ...entry,
          error: result.error ?? 'REJECTED',
          message: result.message ?? '',
          at: new Date(now()).toISOString(),
        });
      }
    });
    const left = batch.filter((_, i) => keep.has(i));
    state = {
      ...state,
      ledger,
      rejected: rejected.slice(-200),
      outbox: [...left, ...state.outbox.slice(batch.length)],
    };
    await save();
    if (left.length === batch.length) {
      break; // nothing moved: stop rather than loop
    }
  }

  // 3. Pull what other tablets of this unit sent.
  for (let page = 0; page < MAX_PULL_PAGES; page++) {
    const answer = await transport.pull(state.pullCursor, PULL_PAGE);
    if (answer.kind === 'offline') {
      await save();
      return done('OFFLINE');
    }
    if (answer.kind === 'refused') {
      await save();
      return done('REFUSED', `${MESSAGES.REFUSED} ${answer.message}`);
    }
    counts.received += await store.addToInbox(
      answer.events.filter(e => e.deviceId !== identity.deviceId),
    );
    state = { ...state, pullCursor: answer.next };
    await save();
    if (!answer.more) {
      break;
    }
  }

  state = { ...state, lastSyncedAt: new Date(now()).toISOString() };
  await save();
  return done('SYNCED');
}

const defaultTransport = (
  identity: DeviceIdentity,
  clock: { offsetMs: number },
): SyncTransport => createSyncTransport({ identity, clock });
