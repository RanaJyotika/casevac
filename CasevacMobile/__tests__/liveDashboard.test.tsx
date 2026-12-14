/**
 * Live Home dashboard (useLiveDashboard): figures reload on their own and the
 * clock keeps time-based alerts current — all offline, from this tablet.
 */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { AppState, Text, type AppStateStatus } from 'react-native';
import type { DashboardData } from '../src/services/dashboard/localDashboard';
import { useLiveDashboard } from '../src/services/dashboard/useLiveDashboard';

const dataWith = (queued: number): DashboardData => ({
  casualties: [],
  deleted: [],
  source: 'LOCAL',
  loadedAt: new Date().toISOString(),
  sync: { lastSyncedAt: null, queued },
});

function Probe({
  load,
  reloadMs = 1000,
  tickMs = 500,
}: {
  load: () => Promise<DashboardData>;
  reloadMs?: number;
  tickMs?: number;
}) {
  const { data, now } = useLiveDashboard(load, reloadMs, tickMs);
  return <Text>{`${data ? data.sync.queued : '-'}|${now}`}</Text>;
}

async function render(el: React.ReactElement) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(el);
  });
  return tree;
}

const unmount = (tree: ReactTestRenderer.ReactTestRenderer) =>
  ReactTestRenderer.act(async () => {
    tree.unmount();
  });

const shown = (tree: ReactTestRenderer.ReactTestRenderer) =>
  String(tree.root.findByType(Text).props.children).split('|');

const advance = (ms: number) =>
  ReactTestRenderer.act(async () => {
    jest.advanceTimersByTime(ms);
  });

let foregroundHandler: ((state: AppStateStatus) => void) | null = null;

beforeEach(() => {
  jest.useFakeTimers();
  foregroundHandler = null;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _type: string,
    handler: (state: AppStateStatus) => void,
  ) => {
    foregroundHandler = handler;
    return { remove: jest.fn() };
  }) as unknown as typeof AppState.addEventListener);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('loads on open and reloads on its own, so new records show up', async () => {
  let queued = 2;
  const load = jest.fn(async () => dataWith(queued));
  const tree = await render(<Probe load={load} />);
  expect(shown(tree)[0]).toBe('2');

  queued = 5; // records saved meanwhile
  await advance(1000);
  expect(shown(tree)[0]).toBe('5');
  expect(load).toHaveBeenCalledTimes(2);
  await unmount(tree);
});

test('the clock moves on between reloads, for time-based alerts', async () => {
  const load = jest.fn(async () => dataWith(1));
  const tree = await render(<Probe load={load} reloadMs={60_000} />);
  const first = Number(shown(tree)[1]);

  await advance(500);
  expect(Number(shown(tree)[1])).toBeGreaterThan(first);
  expect(load).toHaveBeenCalledTimes(1);
  await unmount(tree);
});

test('reloads when the app returns to the foreground', async () => {
  const load = jest.fn(async () => dataWith(1));
  const tree = await render(<Probe load={load} reloadMs={60_000} />);
  expect(load).toHaveBeenCalledTimes(1);

  await ReactTestRenderer.act(async () => {
    foregroundHandler?.('background');
  });
  expect(load).toHaveBeenCalledTimes(1);
  await ReactTestRenderer.act(async () => {
    foregroundHandler?.('active');
  });
  expect(load).toHaveBeenCalledTimes(2);
  await unmount(tree);
});

test('never starts a reload while a slow one is still running', async () => {
  const load = jest.fn(() => new Promise<DashboardData>(() => {})); // never settles
  const tree = await render(<Probe load={load} />);
  await advance(3000);
  expect(load).toHaveBeenCalledTimes(1);
  await unmount(tree);
});

test('keeps the last figures when a reload fails', async () => {
  let fail = false;
  const load = jest.fn(async () => {
    if (fail) {
      throw new Error('storage busy');
    }
    return dataWith(3);
  });
  const tree = await render(<Probe load={load} />);
  fail = true;
  await advance(1000);
  expect(shown(tree)[0]).toBe('3');
  await unmount(tree);
});

test('stops reloading when the screen closes', async () => {
  const load = jest.fn(async () => dataWith(0));
  const tree = await render(<Probe load={load} />);
  await unmount(tree);
  await advance(10_000);
  expect(load).toHaveBeenCalledTimes(1);
});

test('a loader passed inline (new each render) does not restart the timers', async () => {
  let calls = 0;
  function InlineProbe() {
    const { data } = useLiveDashboard(
      async () => {
        calls += 1;
        return dataWith(calls);
      },
      1000,
      500,
    );
    return <Text>{String(data?.sync.queued ?? '-')}</Text>;
  }
  const tree = await render(<InlineProbe />);
  await advance(1000);
  await advance(1000);
  expect(calls).toBe(3); // open + two reloads, not a reload per render
  expect(shown(tree)[0]).toBe('3');
  await unmount(tree);
});
