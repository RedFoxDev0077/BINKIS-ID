import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { testClient, reset, seedProductAndBatch, seedCollector, TEST_PEPPER } from '../support/fixtures.ts';
import { generatePieces } from '../../src/lib/generator.ts';
import { claimPiece } from '../../src/lib/db/claim.ts';
import { backfillPastClaims, deliverPendingAwards } from '../../src/lib/loyalty/award.ts';

/**
 * Registering a figure earns its owner one Binkicoin, whoever sold it.
 *
 * The store's balance lives in a different database behind a network call, and
 * non-negotiable 3 says the claim is one atomic transaction. So the award is
 * written as an outbox row inside that transaction and delivered after it
 * commits. These tests pin both halves of that ordering:
 *
 *   a claim that succeeds always owes exactly one point, even under a race
 *   a claim that fails owes nothing
 *   a store that is down or misconfigured costs nobody their point
 *
 * The transport is injected. The bearer key is not: delivery still has to send
 * it, and the test asserts that it does.
 */

let prisma: PrismaClient;

beforeAll(() => {
  prisma = testClient('main');
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await reset(prisma);
});

const ENDPOINT = 'https://store.test/api/loyalty/registration';
const API_KEY = 'k'.repeat(40);

async function seedPieces(quantity = 4) {
  const { batch } = await seedProductAndBatch(prisma, { batchCode: 'B-LOYALTY-01', quantity });
  return generatePieces({
    prisma,
    batchCode: batch.code,
    quantity,
    pepper: TEST_PEPPER,
    producedAt: new Date('2026-01-15'),
    country: 'CN',
  });
}

/** A fetch that records what it was asked to do and answers however we say. */
function recordingFetch(reply: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return reply();
  };
  return { calls, impl: impl as unknown as typeof fetch };
}

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

describe('a successful claim owes exactly one Binkicoin', () => {
  it('queues one undelivered award, for the collector who claimed it', async () => {
    const [target] = await seedPieces();
    const alice = await seedCollector(prisma, 'alice');

    const outcome = await claimPiece(prisma, {
      qrToken: target!.qrToken,
      submittedCode: target!.claimCode,
      collectorId: alice.id,
      pepper: TEST_PEPPER,
      ip: '10.0.0.1',
    });
    expect(outcome.ok).toBe(true);

    const awards = await prisma.loyaltyAward.findMany();
    expect(awards).toHaveLength(1);
    expect(awards[0]!.serial).toBe(target!.serial);
    expect(awards[0]!.collectorId).toBe(alice.id);
    expect(awards[0]!.points).toBe(1);
    expect(awards[0]!.deliveredAt).toBeNull();
  });

  it('owes nothing when the claim fails', async () => {
    const [target, other] = await seedPieces();
    const alice = await seedCollector(prisma, 'alice');

    // A real, live code presented against a different piece.
    const outcome = await claimPiece(prisma, {
      qrToken: other!.qrToken,
      submittedCode: target!.claimCode,
      collectorId: alice.id,
      pepper: TEST_PEPPER,
      ip: '10.0.0.2',
    });
    expect(outcome.ok).toBe(false);

    expect(await prisma.loyaltyAward.count()).toBe(0);
  });

  it('owes one point, not two, when two people claim the same piece at once', async () => {
    const [target] = await seedPieces();
    const alice = await seedCollector(prisma, 'alice');
    const bob = await seedCollector(prisma, 'bob');

    const clientA = testClient('main');
    const clientB = testClient('main');
    try {
      const [a, b] = await Promise.all([
        claimPiece(clientA, {
          qrToken: target!.qrToken,
          submittedCode: target!.claimCode,
          collectorId: alice.id,
          pepper: TEST_PEPPER,
          ip: '10.0.0.3',
        }),
        claimPiece(clientB, {
          qrToken: target!.qrToken,
          submittedCode: target!.claimCode,
          collectorId: bob.id,
          pepper: TEST_PEPPER,
          ip: '10.0.0.4',
        }),
      ]);
      expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    } finally {
      await clientA.$disconnect();
      await clientB.$disconnect();
    }

    const awards = await prisma.loyaltyAward.findMany();
    expect(awards).toHaveLength(1);

    // And it belongs to whoever actually won the piece, not to whoever raced.
    const piece = await prisma.piece.findUniqueOrThrow({ where: { serial: target!.serial } });
    const owner = await prisma.ownershipEvent.findFirstOrThrow({ where: { pieceId: piece.id } });
    expect(awards[0]!.collectorId).toBe(owner.toCollectorId);
  });
});

describe('delivery to the store', () => {
  async function claimOne(handle = 'alice') {
    const [target] = await seedPieces();
    const collector = await seedCollector(prisma, handle);
    const outcome = await claimPiece(prisma, {
      qrToken: target!.qrToken,
      submittedCode: target!.claimCode,
      collectorId: collector.id,
      pepper: TEST_PEPPER,
      ip: '10.0.0.5',
    });
    expect(outcome.ok).toBe(true);
    return { piece: target!, collector, handle };
  }

  it('sends the serial, the collector email and the bearer key, then marks it delivered', async () => {
    const { piece, handle } = await claimOne();
    const fetcher = recordingFetch(() => ok({ ok: true, awarded: 1, balance: 1 }));

    const result = await deliverPendingAwards(prisma, {
      endpoint: ENDPOINT,
      apiKey: API_KEY,
      fetchImpl: fetcher.impl,
    });

    expect(result).toMatchObject({ delivered: 1, failed: 0 });
    expect(fetcher.calls).toHaveLength(1);

    const call = fetcher.calls[0]!;
    expect(call.url).toBe(ENDPOINT);
    expect(call.init.method).toBe('POST');
    expect(new Headers(call.init.headers).get('authorization')).toBe(`Bearer ${API_KEY}`);
    expect(JSON.parse(String(call.init.body))).toEqual({
      serial: piece.serial,
      email: `${handle}@example.test`,
    });

    const award = await prisma.loyaltyAward.findFirstOrThrow();
    expect(award.deliveredAt).not.toBeNull();
    expect(award.attempts).toBe(1);
    expect(award.lastError).toBeNull();
  });

  it('never sends the same award twice', async () => {
    await claimOne();
    const fetcher = recordingFetch(() => ok({ ok: true, awarded: 1, balance: 1 }));
    const config = { endpoint: ENDPOINT, apiKey: API_KEY, fetchImpl: fetcher.impl };

    await deliverPendingAwards(prisma, config);
    const second = await deliverPendingAwards(prisma, config);

    expect(second).toMatchObject({ delivered: 0, pending: 0 });
    expect(fetcher.calls).toHaveLength(1);
  });

  it('keeps the point owed when the store is down, and does not throw', async () => {
    await claimOne();
    const fetcher = recordingFetch(() => {
      throw new Error('ECONNREFUSED');
    });

    const result = await deliverPendingAwards(prisma, {
      endpoint: ENDPOINT,
      apiKey: API_KEY,
      fetchImpl: fetcher.impl,
    });

    expect(result).toMatchObject({ delivered: 0, failed: 1, pending: 1 });

    const award = await prisma.loyaltyAward.findFirstOrThrow();
    expect(award.deliveredAt).toBeNull();
    expect(award.attempts).toBe(1);
    expect(award.lastError).toContain('ECONNREFUSED');

    // And it is still deliverable once the store comes back.
    const back = recordingFetch(() => ok({ ok: true, awarded: 1, balance: 1 }));
    const retry = await deliverPendingAwards(prisma, {
      endpoint: ENDPOINT,
      apiKey: API_KEY,
      fetchImpl: back.impl,
    });
    expect(retry).toMatchObject({ delivered: 1 });
  });

  it('treats a rejected request as a failure, not as a delivery', async () => {
    await claimOne();
    const fetcher = recordingFetch(() => new Response('unauthorized', { status: 401 }));

    const result = await deliverPendingAwards(prisma, {
      endpoint: ENDPOINT,
      apiKey: API_KEY,
      fetchImpl: fetcher.impl,
    });

    expect(result).toMatchObject({ delivered: 0, failed: 1 });
    const award = await prisma.loyaltyAward.findFirstOrThrow();
    expect(award.deliveredAt).toBeNull();
    expect(award.lastError).toContain('401');
  });

  it('counts a duplicate the store already knew about as delivered', async () => {
    await claimOne();
    // The store keys its own ledger on the serial. If we retry after a reply
    // was lost, it answers awarded: 0 and we must stop asking, not keep trying
    // forever on a point that was in fact paid.
    const fetcher = recordingFetch(() => ok({ ok: true, awarded: 0, duplicate: true, balance: 1 }));

    const result = await deliverPendingAwards(prisma, {
      endpoint: ENDPOINT,
      apiKey: API_KEY,
      fetchImpl: fetcher.impl,
    });

    expect(result).toMatchObject({ delivered: 1, failed: 0 });
    expect((await prisma.loyaltyAward.findFirstOrThrow()).deliveredAt).not.toBeNull();
  });

  it('holds the point rather than dropping it when the store is not configured yet', async () => {
    await claimOne();
    const fetcher = recordingFetch(() => ok({ ok: true }));

    const result = await deliverPendingAwards(prisma, {
      endpoint: '',
      apiKey: '',
      fetchImpl: fetcher.impl,
    });

    expect(result).toMatchObject({ delivered: 0, failed: 0, pending: 1 });
    // Nothing was sent, and crucially nothing was consumed: no attempt was
    // spent and no error recorded, so this is not mistaken for a store fault.
    expect(fetcher.calls).toHaveLength(0);
    const award = await prisma.loyaltyAward.findFirstOrThrow();
    expect(award.attempts).toBe(0);
    expect(award.deliveredAt).toBeNull();
  });
});

describe('paying for claims that happened before any of this existed', () => {
  it('owes one point per past claim, to whoever claimed it', async () => {
    const pieces = await seedPieces(3);
    const alice = await seedCollector(prisma, 'alice');

    for (const piece of pieces) {
      const outcome = await claimPiece(prisma, {
        qrToken: piece.qrToken,
        submittedCode: piece.claimCode,
        collectorId: alice.id,
        pepper: TEST_PEPPER,
        ip: '10.0.0.6',
      });
      expect(outcome.ok).toBe(true);
    }

    // Erase the awards those claims wrote, to stand in for the weeks of
    // registrations that happened before points existed at all.
    await prisma.loyaltyAward.deleteMany({});
    expect(await prisma.loyaltyAward.count()).toBe(0);

    expect(await backfillPastClaims(prisma)).toBe(3);

    const awards = await prisma.loyaltyAward.findMany();
    expect(awards).toHaveLength(3);
    expect(awards.every((a) => a.collectorId === alice.id)).toBe(true);
    expect(awards.every((a) => a.deliveredAt === null)).toBe(true);
    expect(new Set(awards.map((a) => a.serial))).toEqual(new Set(pieces.map((p) => p.serial)));
  });

  it('cannot pay the same claim twice, however often it runs', async () => {
    const [target] = await seedPieces();
    const alice = await seedCollector(prisma, 'alice');
    await claimPiece(prisma, {
      qrToken: target!.qrToken,
      submittedCode: target!.claimCode,
      collectorId: alice.id,
      pepper: TEST_PEPPER,
      ip: '10.0.0.7',
    });

    // The claim already owed its point, so there is nothing to backfill.
    expect(await backfillPastClaims(prisma)).toBe(0);
    expect(await backfillPastClaims(prisma)).toBe(0);
    expect(await prisma.loyaltyAward.count()).toBe(1);
  });

  it('pays the collector who registered the figure, not the one holding it now', async () => {
    const [target] = await seedPieces();
    const alice = await seedCollector(prisma, 'alice');
    const bob = await seedCollector(prisma, 'bob');

    await claimPiece(prisma, {
      qrToken: target!.qrToken,
      submittedCode: target!.claimCode,
      collectorId: alice.id,
      pepper: TEST_PEPPER,
      ip: '10.0.0.8',
    });
    await prisma.loyaltyAward.deleteMany({});

    // Alice hands it to Bob. A transfer moves the object, not the act of
    // registering it, so it must not mint a second point - otherwise two
    // accounts could pass one figure back and forth and print Binkicoins.
    const piece = await prisma.piece.findUniqueOrThrow({ where: { serial: target!.serial } });
    await prisma.ownershipEvent.create({
      data: {
        pieceId: piece.id,
        seq: 2,
        fromCollectorId: alice.id,
        toCollectorId: bob.id,
        acquiredVia: 'TRANSFER',
        occurredAt: new Date(),
      },
    });

    expect(await backfillPastClaims(prisma)).toBe(1);
    const awards = await prisma.loyaltyAward.findMany();
    expect(awards).toHaveLength(1);
    expect(awards[0]!.collectorId).toBe(alice.id);
  });
});
