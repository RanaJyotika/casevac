/**
 * Runs sync while the base server is reachable: as soon as it comes online,
 * then every AUTO_SYNC_MS. `syncNow` runs it on demand ("Sync now").
 * `onSynced` is called after every run, e.g. to refresh the Home figures.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Facility } from './protocol';
import { runSync, type SyncOutcome } from './syncEngine';

export const AUTO_SYNC_MS = 60_000;

export function useAutoSync(
  online: boolean,
  facility: Facility,
  onSynced?: () => void,
  intervalMs: number = AUTO_SYNC_MS,
  run: typeof runSync = runSync,
): { last: SyncOutcome | null; syncNow: () => Promise<SyncOutcome> } {
  const [last, setLast] = useState<SyncOutcome | null>(null);
  const mounted = useRef(false);
  const callback = useRef(onSynced);
  useEffect(() => {
    callback.current = onSynced;
  }, [onSynced]);

  const syncNow = useCallback(async () => {
    const outcome = await run({ facility });
    if (mounted.current) {
      setLast(outcome);
      callback.current?.();
    }
    return outcome;
  }, [facility, run]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!online) {
      return;
    }
    syncNow().catch(() => undefined);
    const id = setInterval(() => {
      syncNow().catch(() => undefined);
    }, intervalMs);
    return () => clearInterval(id);
  }, [online, intervalMs, syncNow]);

  return { last, syncNow };
}
