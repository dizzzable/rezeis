import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { TransactionStatus, type Prisma } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { InternalUserEdgeService } from '../src/modules/internal-user/services/internal-user-edge.service';

const testUrl = process.env.TEST_DATABASE_URL;
const run = testUrl === undefined ? describe.skip : describe;
let prisma: PrismaService;
class Rollback extends Error {}

async function withAccounts(
  check: (tx: Prisma.TransactionClient, service: InternalUserEdgeService, owner: string, other: string) => Promise<void>,
) {
  await assert.rejects(prisma.$transaction(async tx => {
    const { id: owner } = await tx.user.create({ data: { referralCode: 'activity-alpha', name: 'Owner' } });
    const { id: other } = await tx.user.create({ data: { referralCode: 'activity-beta', name: 'Other' } });
    const service = new InternalUserEdgeService(tx as never, {} as never, {} as never, {} as never, {} as never);
    await check(tx, service, owner, other);
    throw new Rollback();
  }, { timeout: 30_000 }), Rollback);
}

run('Subscriber activity on PostgreSQL', () => {
  before(async () => {
    process.env.DATABASE_URL = testUrl;
    prisma = new PrismaService();
    await prisma.$connect();
  });

  after(async () => { await prisma?.$disconnect(); });

  it('counts valid unread ticket ids across pages and seeks beyond deleted equal-time anchors', async () => {
    await withAccounts(async (tx, service, owner, other) => {
      const createdAt = new Date('2026-12-27T00:00:00.123Z');
      const support = { type: 'support_reply', createdAt, userId: owner };
      await tx.userNotificationEvent.createMany({
        data: [
          { ...support, id: 'notice-g', payload: { ticketId: 'closed' } },
          { ...support, id: 'notice-f', payload: { ticketId: 'open' } },
          { ...support, id: 'notice-e', payload: { ticketId: 'closed' } },
          { ...support, id: 'notice-d', payload: { ticketId: 'open' }, readAt: createdAt },
          { ...support, id: 'notice-c', payload: { ticketId: 123 } },
          { ...support, id: 'notice-b', payload: { ticketId: '' } },
          { ...support, id: 'notice-a', type: 'broadcast', payload: { ticketId: 'irrelevant' } },
          { ...support, id: 'notice-0', payload: { ticketId: 'other' }, userId: other },
        ],
      });
      const first = await service.listNotifications({ reference: owner, limit: 2 });
      assert.deepEqual(first.unreadSupportByTicket, { closed: 2, open: 1 });
      assert.deepEqual(first.notifications.map(row => row.id), ['notice-g', 'notice-f']);
      assert.ok(first.nextCursor);
      await tx.userNotificationEvent.delete({ where: { id: 'notice-f' } });
      await tx.userNotificationEvent.create({ data: { ...support, id: 'notice-h' } });
      const rest = await service.listNotifications({
        reference: owner, page: 2, limit: 5, cursor: first.nextCursor,
      });
      assert.deepEqual(rest.notifications.map(row => row.id), ['notice-e', 'notice-d', 'notice-c', 'notice-b', 'notice-a']);
      assert.equal(rest.total, 7);
      assert.equal(rest.nextCursor, null);
      assert.equal(rest.unreadSupportByTicket, undefined);
      const isolated = await service.listNotifications({ reference: other, page: 2, cursor: first.nextCursor });
      assert.deepEqual(isolated.notifications.map(row => row.id), ['notice-0']);
    });
  });

  it('keeps the filtered ledger complete when the boundary payment changes state', async () => {
    await withAccounts(async (tx, service, owner, other) => {
      const base = {
        createdAt: new Date('2026-12-27T00:00:00.006Z'),
        status: TransactionStatus.PENDING,
        purchaseType: 'NEW', gatewayType: 'YOOKASSA', currency: 'RUB', amount: '100',
      } as const;
      await tx.transaction.createMany({
        data: ['a', 'b', 'c', 'd'].map(suffix => ({
          ...base, id: 'activity-' + suffix, userId: suffix === 'a' ? other : owner,
        })),
      });
      const input = { reference: owner, status: TransactionStatus.PENDING, limit: 2 };
      const first = await service.listTransactions(input);
      assert.deepEqual(first.transactions.map(row => row.id), ['activity-d', 'activity-c']);
      assert.ok(first.nextCursor);
      await tx.transaction.update({ where: { id: 'activity-c' }, data: { status: 'COMPLETED' } });
      await tx.transaction.create({ data: { ...base, id: 'activity-e', userId: owner } });
      const second = await service.listTransactions({ ...input, page: 2, cursor: first.nextCursor });
      assert.deepEqual(second.transactions.map(row => row.id), ['activity-b']);
      assert.equal(second.total, 3);
      assert.equal(second.nextCursor, null);
      const legacy = await service.listTransactions({ ...input, page: 2 });
      assert.deepEqual(legacy.transactions.map(row => row.id), ['activity-b']);
    });
  });
});
