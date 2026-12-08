/**
 * Runs once when the server process starts.
 *
 * The only thing here is the loyalty sweeper. Registering a figure earns its
 * owner a Binkicoin; the award is written inside the claim transaction and
 * handed to the store after the response, so a store outage in that moment
 * leaves the point owed with nothing to retry it. This is the something.
 *
 * See `startAwardSweeper` for why it lives in the server rather than in cron.
 */
export async function register() {
  // Edge runtime has no database client, and the build imports this file
  // without meaning to start anything.
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (process.env.NEXT_PHASE === 'phase-production-build') return;

  const [{ prisma }, { startAwardSweeper }] = await Promise.all([
    import('@/lib/db/client'),
    import('@/lib/loyalty/award'),
  ]);

  startAwardSweeper({ prisma });
}
