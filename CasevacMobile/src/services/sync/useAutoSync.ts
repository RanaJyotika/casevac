/**
 * Runs sync while the base server is reachable: as soon as it comes online,
 * then every AUTO_SYNC_MS. `syncNow` runs it on demand ("Sync now").
 * `onSynced` is called after every run, e.g. to refresh the Home figures.
 *
 * A run that fails on the network (OFFLINE / ERROR) is retried sooner, with
 * growing gaps (RETRY_DELAYS_MS), so a short drop does not wait a whole
 * minute and a long one does not hammer the server. Each run resumes where
 * the last one stopped (syncEngine.ts); a success resets the gaps.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Facility } from './protocol';
import { runSync, type SyncOutcome } from './syncEngine';

export const AUTO_SYNC_MS = 60_000;
/** Gaps before retry 1, 2, 3, 4+ after a failed run. */
export const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000] as const;

/** Wait before retry number `attempt` (1 = first retry). */
export function retryDelay(attempt: number): number {
  const i = Math.min(Math.max(attempt, 1), RETRY_DELAYS_MS.length) - 1;
  return RETRY_DELAYS_MS[i];
}

/** Worth retrying soon: the network, not the server's answer, failed. */
export const isRetryable = (outcome: SyncOutcome): boolean =>
  outcome.status === 'OFFLINE' || outcome.status === 'ERROR';

export function useAutoSync(
  online: boolean,
  facility: Facility,
  onSynced?: () => void,
  intervalMs: number = AUTO_SYNC_MS,
  run: typeof runSync = runSync,
): {
  last: SyncOutcome | null;
  syncNow: () => Promise<SyncOutcome>;
  /** When the next quick retry runs (ms since epoch), or null. */
  retryAt: number | null;
} {
  const [last, setLast] = useState<SyncOutcome | null>(null);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const mounted = useRef(false);
  const callback = useRef(onSynced);
  const attempt = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onlineRef = useRef(online);
  onlineRef.current = online;
  useEffect(() => {
    callback.current = onSynced;
  }, [onSynced]);

  const clearRetry = useCallback(() => {
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    if (mounted.current) {
      setRetryAt(null);
    }
  }, []);

  const syncNow = useCallback(async (): Promise<SyncOutcome> => {
    clearRetry();
    const outcome = await run({ facility });
    if (!mounted.current) {
      return outcome;
    }
    setLast(outcome);
    callback.current?.();
    if (isRetryable(outcome) && onlineRef.current) {
      attempt.current += 1;
      const delay = retryDelay(attempt.current);
      setRetryAt(Date.now() + delay);
      retryTimer.current = setTimeout(() => {
        retryTimer.current = null;
        syncNowRef.current().catch(() => undefined);
      }, delay);
    } else if (!isRetryable(outcome)) {
      attempt.current = 0;
    }
    return outcome;
  }, [facility, run, clearRetry]);
  const syncNowRef = useRef(syncNow);
  syncNowRef.current = syncNow;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (retryTimer.current) {
        clearTimeout(retryTimer.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!online) {
      clearRetry();
      return;
    }
    syncNow().catch(() => undefined);
    const id = setInterval(() => {
      syncNow().catch(() => undefined);
    }, intervalMs);
    return () => clearInterval(id);
  }, [online, intervalMs, syncNow, clearRetry]);

  return { last, syncNow, retryAt };
}
