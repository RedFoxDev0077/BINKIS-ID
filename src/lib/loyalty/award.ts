import type { PrismaClient } from '@prisma/client';

/**
 * The Binkicoin a figure earns when its owner registers it.
 *
 * WHY REGISTRATION AND NOT PURCHASE. Until now the store's `orders/paid`
 * webhook was the only thing that wrote points, which meant only figures sold
 * through Shopify earned any. Most are not: they are bought at OXXO, at
 * Coppel, over a counter, and for those Shopify never fires anything. The
 * collector registered their figure, saw a balance of zero and concluded the
 * programme was broken. Registration is the one event that happens whoever
 * sold the figure, so it is the one that can carry the point.
 *
 * WHY AN OUTBOX. The balance lives in the store's database, across a network
 * call. Non-negotiable 3 says claiming is a single atomic transaction, and a
 * collector standing in a shop with a scratched hologram must not be told
 * their claim failed because a different system was slow. So nothing here is
 * called inside the transaction except the insert, and the insert is what
 * makes the ordering safe:
 *
 *   written inside the transaction, the award exists only for a claim that
 *   really happened, and every claim that happened has one
 *
 *   delivered after it commits, a store outage costs a retry rather than a
 *   point, and the row is still sitting there to prove the point is owed
 *
 * Deliver first and an unreachable store silently costs a collector the point
 * that unlocks their free figure, with nothing left behind to show it was owed.
 *
 * WHY IT CANNOT PAY TWICE. `piece_id` is unique. Two racing claims insert one
 * row between them, a retry inserts nothing, and a piece that later changes
 * hands earns nothing more: the point was for registering it, and it was
 * registered once. The store keys its own ledger on the serial and refuses a
 * second award for it as well, so neither side depends on the other getting
 * this right.
 */

/** One figure, one point. */
export const REGISTRATION_POINTS = 1;

/**
 * Queue the point a claim owes. Call this INSIDE the claim transaction.
 *
 * Typed structurally so it accepts both a PrismaClient and a transaction
 * client, and so it is impossible to pass something that could start its own.
 */
export async function queueRegistrationAward(
  tx: Pick<PrismaClient, 'loyaltyAward'>,
  award: { pieceId: string; serial: string; collectorId: string },
): Promise<void> {
  await tx.loyaltyAward.create({
    data: {
      pieceId: award.pieceId,
      serial: award.serial,
      collectorId: award.collectorId,
      points: REGISTRATION_POINTS,
    },
  });
}

/**
 * Owe a point for every past claim that does not have one yet.
 *
 * Points only started being earned the day this shipped, but figures had been
 * registered for weeks before it. Those claims are all in the ledger, so the
 * points can be paid retroactively, exactly once each.
 *
 * The point goes to the collector who CLAIMED the piece, never to whoever
 * holds it now. A figure is registered once in its life; a transfer moves the
 * object, not the act. That is also what stops two accounts minting points by
 * passing one piece back and forth.
 *
 * Safe to run repeatedly: pieces that already have an award are filtered out,
 * and `skipDuplicates` plus the unique index on piece_id catch anything that
 * is claimed while the backfill is running.
 */
export async function backfillPastClaims(prisma: PrismaClient): Promise<number> {
  const unpaid = await prisma.ownershipEvent.findMany({
    where: { acquiredVia: 'CLAIM', piece: { loyaltyAward: null } },
    select: {
      toCollectorId: true,
      piece: { select: { id: true, serial: true } },
    },
    orderBy: { occurredAt: 'asc' },
  });

  if (unpaid.length === 0) return 0;

  const { count } = await prisma.loyaltyAward.createMany({
    data: unpaid.map((event) => ({
      pieceId: event.piece.id,
      serial: event.piece.serial,
      collectorId: event.toCollectorId,
      points: REGISTRATION_POINTS,
    })),
    skipDuplicates: true,
  });
  return count;
}

export interface DeliveryConfig {
  /** The store's POST /api/loyalty/registration. */
  endpoint: string;
  /** Bearer key, shared with the store's LOYALTY_API_KEY. */
  apiKey: string;
  /** Injected so a test can drive the transport without faking the key. */
  fetchImpl?: typeof fetch;
  /** Most awards to attempt in one run. */
  limit?: number;
  /** Per-request budget. A claim page must never wait long on this. */
  timeoutMs?: number;
}

export interface FlushResult {
  delivered: number;
  failed: number;
  /** Still owed after this run. */
  pending: number;
}

export function deliveryConfigFromEnv(): Pick<DeliveryConfig, 'endpoint' | 'apiKey'> {
  return {
    endpoint: process.env.LOYALTY_AWARD_URL ?? '',
    apiKey: process.env.LOYALTY_API_KEY ?? '',
  };
}

/**
 * Deliver what is owed. Never throws.
 *
 * Returning counts rather than raising is deliberate: every caller of this is
 * somewhere a thrown error would damage something more important than a point
 * - the claim reveal, a CLI's exit code, a request already answered.
 */
export async function deliverPendingAwards(
  prisma: PrismaClient,
  config?: Partial<DeliveryConfig>,
): Promise<FlushResult> {
  const { endpoint, apiKey } = { ...deliveryConfigFromEnv(), ...config };
  const limit = config?.limit ?? 25;
  const timeoutMs = config?.timeoutMs ?? 5_000;
  const send = config?.fetchImpl ?? fetch;

  const pendingBefore = await prisma.loyaltyAward.count({ where: { deliveredAt: null } });

  // Not configured is not a failure, and must not be recorded as one.
  //
  // BINKIS ID can be deployed before the store key exists, and in that window
  // claims still owe their points and the rows still accumulate. Burning an
  // attempt and writing an error here would make a configuration gap look
  // like an outage, and would eventually bury the real errors.
  if (!endpoint || !apiKey) {
    return { delivered: 0, failed: 0, pending: pendingBefore };
  }

  const owed = await prisma.loyaltyAward.findMany({
    where: { deliveredAt: null },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: {
      id: true,
      serial: true,
      collector: { select: { user: { select: { email: true } } } },
    },
  });

  let delivered = 0;
  let failed = 0;

  for (const award of owed) {
    const email = award.collector.user.email;
    try {
      const outcome = await post(send, endpoint, apiKey, timeoutMs, {
        serial: award.serial,
        email,
      });

      if (!outcome.ok) throw new Error(outcome.error);

      await prisma.loyaltyAward.update({
        where: { id: award.id },
        data: { deliveredAt: new Date(), attempts: { increment: 1 }, lastError: null },
      });
      delivered += 1;
    } catch (error) {
      // Truncated, and never the body of a request: this column is read by
      // support and must not become a place where anything sensitive lands.
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      await prisma.loyaltyAward.update({
        where: { id: award.id },
        data: { attempts: { increment: 1 }, lastError: message },
      });
      failed += 1;
    }
  }

  return {
    delivered,
    failed,
    pending: await prisma.loyaltyAward.count({ where: { deliveredAt: null } }),
  };
}

/**
 * One delivery.
 *
 * `duplicate` counts as success. The store keys its ledger on the serial, so
 * when a reply is lost after it committed, the retry comes back awarded: 0.
 * Treating that as a failure would retry a point that was in fact already
 * paid, forever.
 */
async function post(
  send: typeof fetch,
  endpoint: string,
  apiKey: string,
  timeoutMs: number,
  body: { serial: string; email: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const response = await send(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    return { ok: false, error: `store answered ${response.status}` };
  }

  // A 200 that is not the shape we expect is a misrouted request, not a
  // delivery. Accepting it would mark the point paid against nothing.
  const payload = (await response.json().catch(() => null)) as { ok?: boolean } | null;
  if (!payload?.ok) return { ok: false, error: 'store answered 200 with an unexpected body' };

  return { ok: true };
}
