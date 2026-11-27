/**
 * Home dashboard data that stays current while the screen is open — fully
 * offline, from the records saved on this tablet:
 *
 *   - reloads the records every DASHBOARD_RELOAD_MS (60 s) and whenever the
 *     app returns to the foreground, so counts, triage, the Coy chart and the
 *     unsynced figure follow what was saved;
 *   - ticks `now` every CLOCK_TICK_MS (30 s), so time-based alerts ("RED
 *     awaiting pickup · 42 min since injury", "Reassessment due") and elapsed
 *     times move on between reloads.
 *
 * A reload never overlaps a slow one still running, and nothing is set after
 * the screen closes.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { loadDashboardData, type DashboardData } from './localDashboard';

export const DASHBOARD_RELOAD_MS = 60_000;
export const CLOCK_TICK_MS = 30_000;

export interface LiveDashboard {
  /** Null until the first load finishes. */
  data: DashboardData | null;
  /** Current time (ms) for elapsed times and time-based alerts. */
  now: number;
  /** Reload now (e.g. after an action that changed records). */
  reload: () => void;
}

export function useLiveDashboard(
  load: () => Promise<DashboardData> = loadDashboardData,
  reloadMs: number = DASHBOARD_RELOAD_MS,
  tickMs: number = CLOCK_TICK_MS,
): LiveDashboard {
  const [data, setData] = useState<DashboardData | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const mounted = useRef(false);
  const loading = useRef(false);
  // The latest loader, so a caller passing a new function each render does
  // not restart the timers.
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  }, [load]);

  const reload = useCallback(() => {
    if (loading.current) {
      return;
    }
    loading.current = true;
    loader
      .current()
      .then(
        result => {
          if (mounted.current) {
            setData(result);
            setNow(Date.now());
          }
        },
        () => {
          // Keep the last figures shown; the next reload tries again.
        },
      )
      .finally(() => {
        loading.current = false;
      });
  }, []);

  useEffect(() => {
    mounted.current = true;
    reload();
    const reloadTimer = setInterval(reload, reloadMs);
    const clockTimer = setInterval(() => setNow(Date.now()), tickMs);
    const foreground = AppState.addEventListener('change', state => {
      if (state === 'active') {
        reload();
      }
    });
    return () => {
      mounted.current = false;
      clearInterval(reloadTimer);
      clearInterval(clockTimer);
      foreground.remove();
    };
  }, [reload, reloadMs, tickMs]);

  return { data, now, reload };
}
