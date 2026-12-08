#!/usr/bin/env node
/**
 * The Binkicoins owed for registering a figure.
 *
 *   node scripts/loyalty-awards.ts              what is owed, and why
 *   node scripts/loyalty-awards.ts --backfill   owe one for every past claim
 *   node scripts/loyalty-awards.ts --send       pay what is owed
 *   node scripts/loyalty-awards.ts --backfill --send
 *
 * WHY A BACKFILL EXISTS. Points only started being earned the day this shipped,
 * but people had been registering figures for weeks before it. The client's own
 * account is the clearest case: fourteen pieces registered, zero points, and
 * from where he sits that reads as a broken promise rather than a missing
 * feature. Those claims really happened and the ledger has every one of them,
 * so the points can be paid retroactively, exactly once.
 *
 * WHO GETS THE POINT. The collector who CLAIMED the piece, not whoever holds it
 * now. The point is for registering a figure, and a figure is registered once
 * in its life; a transfer moves the object, not the act. That also makes the
 * rule un-gameable: passing a piece between two accounts mints nothing.
 *
 * SAFE TO RUN TWICE. --backfill skips any piece that already has an award, and
 * the award table is unique on piece_id. --send only touches rows that have not
 * been delivered, and the store refuses a second award for a serial it has
 * already paid. Running this in a loop cannot double-pay anyone.
 */

import { PrismaClient } from '@prisma/client';
import {
  backfillPastClaims,
  deliverPendingAwards,
  deliveryConfigFromEnv,
} from '../src/lib/loyalty/award.ts';

const args = new Set(process.argv.slice(2));
const backfill = args.has('--backfill');
const send = args.has('--send');

const prisma = new PrismaClient();

try {
  if (backfill) {
    const owed = await backfillPastClaims(prisma);
    console.log(
      owed === 0
        ? '\n  Backfill: nothing to do, every past claim already owes its point.'
        : `\n  Backfill: ${owed} past claim(s) now owe a point.`,
    );
  }

  const [pending, delivered] = await Promise.all([
    prisma.loyaltyAward.count({ where: { deliveredAt: null } }),
    prisma.loyaltyAward.count({ where: { deliveredAt: { not: null } } }),
  ]);

  const { endpoint, apiKey } = deliveryConfigFromEnv();
  console.log(`\n  Owed but not yet paid   ${String(pending).padStart(6)}`);
  console.log(`  Paid                    ${String(delivered).padStart(6)}`);
  console.log(`  Store endpoint          ${endpoint || '(not configured)'}`);
  console.log(`  Store key               ${apiKey ? 'configured' : '(not configured)'}`);

  if (pending > 0) {
    const stuck = await prisma.loyaltyAward.findMany({
      where: { deliveredAt: null, lastError: { not: null } },
      select: { serial: true, attempts: true, lastError: true },
      orderBy: { attempts: 'desc' },
      take: 5,
    });
    if (stuck.length > 0) {
      console.log('\n  Failing:');
      for (const row of stuck) {
        console.log(`    ${row.serial.padEnd(12)} ${row.attempts} attempt(s)  ${row.lastError}`);
      }
    }
  }

  if (send) {
    if (!endpoint || !apiKey) {
      console.error(
        '\n  Cannot send: set LOYALTY_AWARD_URL and LOYALTY_API_KEY first.\n' +
          '  Nothing is lost by waiting. The points stay owed until they are paid.\n',
      );
      process.exitCode = 1;
    } else {
      // Everything owed, not one page of it.
      let total = { delivered: 0, failed: 0, pending };
      for (;;) {
        const round = await deliverPendingAwards(prisma, { limit: 100 });
        total = {
          delivered: total.delivered + round.delivered,
          failed: total.failed + round.failed,
          pending: round.pending,
        };
        // Stop when a full round moved nothing, so a persistently failing
        // store ends the run instead of spinning on the same rows.
        if (round.delivered === 0) break;
      }
      console.log(
        `\n  Sent: ${total.delivered} paid, ${total.failed} failed, ${total.pending} still owed.`,
      );
      if (total.failed > 0) process.exitCode = 1;
    }
  } else if (pending > 0) {
    console.log('\n  Run again with --send to pay these.');
  }

  console.log('');
} finally {
  await prisma.$disconnect();
}
