/**
 * The signed events this tablet puts on a patient card for one evacuation.
 *
 * They are the same events the sync engine sends to the server: forms saved
 * here become signed events (outbox.ts) and are kept in the event archive,
 * so the card and the server receive identical, verifiable records.
 * Records that came from another tablet (by card, QR or Bluetooth) are
 * never re-signed here — they are that tablet's to send.
 */
import type { Facility } from '../sync/protocol';
import { signEvent, type SyncEvent } from '../sync/protocol';
import {
  collectLocalForms,
  episodeIdFor,
  prepareOutbox,
  type FormSources,
} from '../sync/outbox';
import { EventArchive } from '../sync/eventArchive';
import {
  getSyncStateStore,
  withSyncStateLock,
  type SyncState,
  type SyncStateStore,
} from '../sync/syncState';
import {
  getDeviceIdentity,
  randomUuid,
  type DeviceIdentity,
} from '../transfer/deviceKey';

export interface CardEventDeps {
  sources?: FormSources;
  stateStore?: SyncStateStore;
  archive?: EventArchive;
  identity?: () => Promise<DeviceIdentity>;
  now?: () => number;
}

/**
 * Signs any new or changed forms of this evacuation (as sync would) and
 * returns this tablet's current events for it, oldest first: the field
 * registration of the casualty (if any), then each form's latest version.
 */
export async function eventsForEvacuation(
  assessmentId: string,
  facility: Facility,
  deps: CardEventDeps = {},
): Promise<SyncEvent[]> {
  const stateStore = deps.stateStore ?? getSyncStateStore();
  const identity = await (deps.identity ?? getDeviceIdentity)();
  const now = deps.now ?? Date.now;
  const forms = await collectLocalForms(deps.sources);
  // One locked step: a sync run in the meantime must not overwrite it.
  return withSyncStateLock(() =>
    signAndPick(assessmentId, facility, deps, stateStore, identity, now, forms),
  );
}

async function signAndPick(
  assessmentId: string,
  facility: Facility,
  deps: CardEventDeps,
  stateStore: SyncStateStore,
  identity: DeviceIdentity,
  now: () => number,
  forms: Awaited<ReturnType<typeof collectLocalForms>>,
): Promise<SyncEvent[]> {
  const prepared = await prepareOutbox(
    await stateStore.load(),
    forms,
    identity,
    facility,
    now(),
  );
  let state: SyncState = prepared.state;
  // A separate archive only in tests; the app keeps it with the sync state.
  const archive = deps.archive ?? new EventArchive();
  await stateStore.save(state);
  if (deps.archive) {
    await deps.archive.remember(state.outbox.map(o => o.event));
  }
  const kept = await archive.all();

  const episodeId = episodeIdFor(assessmentId);
  // Clinical forms only: the log of card taps itself never goes on a card.
  const mine = forms.filter(
    f => f.episodeId === episodeId && !f.type.startsWith('card.'),
  );
  const casualtyIds = new Set(mine.map(f => f.casualtyId));
  const registration = forms.filter(
    f => f.type === 'casualty.registered' && casualtyIds.has(f.casualtyId),
  );

  const events: SyncEvent[] = [];
  let changed = false;
  for (const form of [...registration, ...mine]) {
    const entry = state.ledger[form.key];
    if (!entry) {
      continue;
    }
    let event = kept[entry.eventId];
    if (!event) {
      // Signed and sent before the archive existed: sign it again (same
      // content), superseding the earlier event, so it can go on the card.
      const deviceSeq = state.deviceSeq + 1;
      event = signEvent(
        {
          eventId: await randomUuid(),
          casualtyId: form.casualtyId,
          episodeId: form.episodeId,
          type: form.type,
          schemaV: 1,
          payload: form.payload,
          supersedes: [entry.eventId],
          authorId: form.authorId,
          facility,
          deviceId: identity.deviceId,
          deviceSeq,
          recordedAt: new Date(now()).toISOString(),
        },
        identity.secretKey,
      );
      state = {
        ...state,
        deviceSeq,
        ledger: {
          ...state.ledger,
          [form.key]: {
            eventId: event.eventId,
            hash: form.hash,
            confirmed: false,
          },
        },
        outbox: [...state.outbox, { key: form.key, event }],
      };
      changed = true;
    }
    if (event.deviceId === identity.deviceId) {
      events.push(event);
    }
  }
  if (changed) {
    await stateStore.save(state);
    if (deps.archive) {
      await deps.archive.remember(state.outbox.map(o => o.event));
    }
  }
  return events.sort((a, b) => a.deviceSeq - b.deviceSeq);
}
