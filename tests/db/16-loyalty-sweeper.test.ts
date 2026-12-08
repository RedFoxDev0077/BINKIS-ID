/**
 * The sweeper.
 *
 * `deliverPendingAwards` is called once after a claim's response is sent. If
 * the store is down at exactly that moment, nothing in the system would ever
 * try again: the award row sits there owed, and a collector who registered a
 * figure is simply never paid. The outbox only keeps its promise if something
 * comes back for the leftovers.
 *
 * These tests are about the coming back, not the delivering - delivery itself
 * is covered in 15-loyalty-award.test.ts. What matters here is that a tick
 * cannot overlap itself, cannot throw into the process, and keeps running
 * after a bad round.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { startAwardSweeper } from '../../src/lib/loyalty/award.ts';

const stops: Array<() => void> = [];

afterEach(() => {
  while (stops.length) stops.pop()!();
});

/** Start a sweeper and guarantee it is stopped when the test ends. */
function sweeper(options: Parameters<typeof startAwardSweeper>[0]) {
  const stop = startAwardSweeper(options);
  stops.push(stop);
  return stop;
}

/** Resolves once `predicate` holds, so no test sleeps for a fixed guess. */
async function until(predicate: () => boolean, label: string, budgetMs = 2_000) {
  const deadline = Date.now() + budgetMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('loyalty award sweeper', () => {
  it('sweeps on startup without waiting for the first interval', async () => {
    let runs = 0;
    sweeper({ intervalMs: 60_000, run: async () => void runs++ });
    await until(() => runs >= 1, 'the startup sweep');
    expect(runs).toBe(1);
  });

  it('keeps sweeping on the interval', async () => {
    let runs = 0;
    sweeper({ intervalMs: 10, run: async () => void runs++ });
    await until(() => runs >= 3, 'three sweeps');
    expect(runs).toBeGreaterThanOrEqual(3);
  });

  it('never runs two sweeps at once', async () => {
    // A slow store is the realistic case: ticks arrive faster than a round
    // finishes. Overlapping rounds would read the same owed rows twice and
    // deliver each of them twice, and only the store's own ledger would stop
    // the collector being paid twice.
    let active = 0;
    let overlapped = false;
    let finished = 0;

    sweeper({
      intervalMs: 1,
      run: async () => {
        active += 1;
        if (active > 1) overlapped = true;
        await new Promise((r) => setTimeout(r, 25));
        active -= 1;
        finished += 1;
      },
    });

    await until(() => finished >= 3, 'three completed sweeps');
    expect(overlapped).toBe(false);
  });

  it('survives a sweep that throws and runs again after it', async () => {
    // deliverPendingAwards is documented never to throw, but it reaches a
    // database and this runs inside the server process. An unhandled rejection
    // here would take down the passport page over a loyalty point.
    let runs = 0;
    sweeper({
      intervalMs: 5,
      run: async () => {
        runs += 1;
        throw new Error('database went away');
      },
    });

    await until(() => runs >= 3, 'sweeps after a throwing one');
    expect(runs).toBeGreaterThanOrEqual(3);
  });

  it('stops when told to, and runs nothing more', async () => {
    let runs = 0;
    const stop = sweeper({ intervalMs: 5, run: async () => void runs++ });
    await until(() => runs >= 1, 'the first sweep');
    stop();
    const seen = runs;
    await new Promise((r) => setTimeout(r, 50));
    expect(runs).toBe(seen);
  });

  it('is safe to stop twice', async () => {
    const stop = sweeper({ intervalMs: 5, run: async () => {} });
    stop();
    expect(() => stop()).not.toThrow();
  });

  it('does not hold the process open', async () => {
    // Unreffed, or `npm run build` and every CLI script would hang on exit
    // waiting for a timer nobody is watching.
    const stop = sweeper({ intervalMs: 60_000, run: async () => {} });
    // @ts-expect-error reaching into the handle is the only way to assert this
    const handles = process._getActiveHandles?.() ?? [];
    const refd = handles.filter(
      (h: { hasRef?: () => boolean; constructor: { name: string } }) =>
        h.constructor?.name === 'Timeout' && h.hasRef?.() === true,
    );
    expect(refd.length).toBe(0);
    stop();
  });
});
