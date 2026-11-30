/**
 * A patient's history as the screens show it: entries saved on this tablet
 * plus evacuations other tablets of the unit sent through the server (sync
 * inbox, read only). An evacuation this tablet also holds is listed once,
 * from this tablet.
 */
import { getSyncedRecords, type SyncedRecords } from '../sync/syncedRecords';
import {
  getPatientHistoryStore,
  type HistoryEntry,
  type PatientHistoryStore,
} from './historyStore';

export async function listPatientHistory(
  keys: Array<string | null | undefined>,
  history: Pick<PatientHistoryStore, 'listFor'> = getPatientHistoryStore(),
  synced: Pick<SyncedRecords, 'historyFor'> = getSyncedRecords(),
): Promise<HistoryEntry[]> {
  const [local, remote] = await Promise.all([
    history.listFor(keys),
    synced.historyFor(keys).catch(() => [] as HistoryEntry[]),
  ]);
  const here = new Set(local.map(e => e.id));
  return [...local, ...remote.filter(e => !here.has(e.id))].sort((a, b) =>
    b.at.localeCompare(a.at),
  );
}
