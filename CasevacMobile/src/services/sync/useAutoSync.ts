/**
 * Runs sync while the base server is reachable: as soon as it comes online,
 * then every AUTO_SYNC_MS. `syncNow` runs it on demand ("Sync now"): it
 * checks first that the server answers, and `syncing` is true meanwhile.
 * `onSynced` is called after every run, e.g. to refresh the Home figures.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getDefaultAuthDeps } from '../auth/signIn';
import type { Facility } from './protocol';
import { runSync, type SyncOutcome } from './syncEngine';

export const AUTO_SYNC_MS = 60_000;

export function useAutoSync(
  online: boolean,
  facility: Facility,
  onSynced?: () => void,
  intervalMs: number = AUTO_SYNC_MS,
  run: typeof runSync = runSync,
): {
  last: SyncOutcome | null;
  syncing: boolean;
  syncNow: () => Promise<SyncOutcome>;
} {
  const [last, setLast] = useState<SyncOutcome | null>(null);
  const [syncing, setSyncing] = useState(false);
  const mounted = useRef(false);
  const callback = useRef(onSynced);
  useEffect(() => {
    callback.current = onSynced;
  }, [onSynced]);

  const sync = useCallback(
    async (reachable?: () => Promise<boolean>) => {
      const outcome = await run({ facility, reachable });
      if (mounted.current) {
        setLast(outcome);
        callback.current?.();
      }
      return outcome;
    },
    [facility, run],
  );

  const syncNow = useCallback(async () => {
    setSyncing(true);
    try {
      return await sync(() => getDefaultAuthDeps().server.isReachable());
    } finally {
      if (mounted.current) {
        setSyncing(false);
      }
    }
  }, [sync]);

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
    sync().catch(() => undefined);
    const id = setInterval(() => {
      sync().catch(() => undefined);
    }, intervalMs);
    return () => clearInterval(id);
  }, [online, intervalMs, sync]);

  return { last, syncing, syncNow };
}
