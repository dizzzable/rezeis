import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { BadRequestException } from '@nestjs/common';
import { BroadcastMessageStatus, BroadcastStatus, UserRole } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import type { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';
import { BroadcastService } from '../src/modules/broadcast/services/broadcast.service';

/**
 * Pause / resume of a running broadcast (D4), against a real PostgreSQL.
 *
 * Each transition is ONE conditional UPDATE, so its guarantee is the engine's:
 * of two operators pressing «Пауза» at the same moment exactly one wins and
 * the other is refused, and the same for «Продолжить» — which is what keeps a
 * double resume from enqueueing two start jobs over the same recipients. A
 * fake Prisma answers whatever it is told; only a database can show the
 * second UPDATE seeing the first one's row.
 *
 * Skipped without TEST_DATABASE_URL; CI's postgres-concurrency job runs it.
 */
const testUrl = process.env.TEST_DATABASE_URL;
const run = testUrl === undefined ? describe.skip : describe;

const PREFIX = `bc-pause-${process.pid}`;
const META = { requestId: 'req-1', remoteAddress: '127.0.0.1', userAgent: 'spec' };

let prisma: PrismaService;
let service: BroadcastService;
let admin: CurrentAdminInterface;

async function createRunning(id: string, pending: number): Promise<void> {
  await prisma.broadcast.create({
    data: { id, status: BroadcastStatus.PROCESSING, startedAt: new Date(), payload: { text: 'Hi' } },
  });
  for (let index = 0; index < pending; index += 1) {
    await prisma.broadcastMessage.create({
      data: {
        broadcastId: id,
        userId: `${PREFIX}-user-${index}`,
        status: index === 0 ? BroadcastMessageStatus.SENT : BroadcastMessageStatus.PENDING,
        ...(index === 0 ? { sentAt: new Date() } : {}),
      },
    });
  }
}

function refused(result: PromiseSettledResult<unknown>): boolean {
  return result.status === 'rejected' && result.reason instanceof BadRequestException;
}

run('broadcast pause / resume on PostgreSQL', () => {
  before(async () => {
    process.env.DATABASE_URL = testUrl;
    process.env.DATABASE_POOL_SIZE = '8';
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BroadcastService(prisma, {} as never);
    const created = await prisma.adminUser.create({
      data: { login: `${PREFIX}-admin`, loginNormalized: `${PREFIX}-admin`, passwordHash: 'not-a-hash' },
    });
    admin = {
      id: created.id,
      login: created.login,
      email: null,
      name: null,
      role: UserRole.ADMIN,
      isActive: true,
      tokenVersion: 1,
      createdAt: created.createdAt,
      lastLoginAt: null,
      lastLoginIp: null,
      rbacRoleId: null,
    } as unknown as CurrentAdminInterface;
  });

  after(async () => {
    if (prisma === undefined) return;
    await prisma.broadcast.deleteMany({ where: { id: { startsWith: PREFIX } } });
    await prisma.adminAuditLog.deleteMany({ where: { adminUserId: admin.id } });
    await prisma.adminUser.deleteMany({ where: { id: admin.id } });
    await prisma.$disconnect();
  });

  it('two simultaneous pauses: exactly one wins, the other is refused', async () => {
    const id = `${PREFIX}-a`;
    await createRunning(id, 4);
    const results = await Promise.allSettled([
      service.pauseBroadcast(id, admin, META),
      service.pauseBroadcast(id, admin, META),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.filter(refused).length, 1);
    const row = await prisma.broadcast.findUniqueOrThrow({ where: { id } });
    assert.notEqual(row.pausedAt, null);
    assert.equal(row.status, BroadcastStatus.PROCESSING, 'a paused broadcast is still PROCESSING');
    // The pending recipients wait; nothing was touched.
    assert.equal(
      await prisma.broadcastMessage.count({ where: { broadcastId: id, status: BroadcastMessageStatus.PENDING } }),
      3,
    );
  });

  it('two simultaneous resumes: exactly one wins — one start job, not two', async () => {
    const id = `${PREFIX}-b`;
    await createRunning(id, 3);
    await service.pauseBroadcast(id, admin, META);
    const results = await Promise.allSettled([
      service.resumeBroadcast(id, admin, META),
      service.resumeBroadcast(id, admin, META),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.filter(refused).length, 1);
    assert.equal((await prisma.broadcast.findUniqueOrThrow({ where: { id } })).pausedAt, null);
  });

  it('refuses to pause what is not running and to resume what is not paused', async () => {
    const id = `${PREFIX}-c`;
    await prisma.broadcast.create({ data: { id, status: BroadcastStatus.COMPLETED, payload: {} } });
    await assert.rejects(service.pauseBroadcast(id, admin, META), BadRequestException);
    const running = `${PREFIX}-d`;
    await createRunning(running, 2);
    await assert.rejects(service.resumeBroadcast(running, admin, META), BadRequestException);
  });

  it('cancel while paused ends the pause with the broadcast', async () => {
    const id = `${PREFIX}-e`;
    await createRunning(id, 2);
    await service.pauseBroadcast(id, admin, META);
    await service.updateStatus(id, BroadcastStatus.CANCELED);
    const row = await prisma.broadcast.findUniqueOrThrow({ where: { id } });
    assert.equal(row.status, BroadcastStatus.CANCELED);
    assert.equal(row.pausedAt, null);
    await assert.rejects(service.resumeBroadcast(id, admin, META), BadRequestException);
  });

  it('writes an audit row per transition, like every admin action', async () => {
    const actions = await prisma.adminAuditLog.findMany({
      where: { adminUserId: admin.id },
      select: { action: true, metadata: true },
    });
    assert.ok(actions.some((a) => a.action === 'broadcast.paused'));
    assert.ok(actions.some((a) => a.action === 'broadcast.resumed'));
  });

  it('lists recipients page by page, filtered by status, with the recorded reason', async () => {
    const id = `${PREFIX}-f`;
    await createRunning(id, 5);
    await prisma.broadcastMessage.updateMany({
      where: { broadcastId: id, userId: `${PREFIX}-user-1` },
      data: { status: BroadcastMessageStatus.FAILED, errorMessage: 'skipped_no_telegram' },
    });
    const failed = await service.listRecipients(id, { status: BroadcastMessageStatus.FAILED, page: 1, limit: 10 });
    assert.equal(failed.total, 1);
    assert.equal(failed.items[0]?.errorMessage, 'skipped_no_telegram');
    const firstPage = await service.listRecipients(id, { page: 1, limit: 2 });
    const secondPage = await service.listRecipients(id, { page: 2, limit: 2 });
    assert.equal(firstPage.total, 5);
    assert.equal(firstPage.items.length, 2);
    assert.equal(secondPage.items.length, 2);
    assert.equal(
      new Set([...firstPage.items, ...secondPage.items].map((item) => item.id)).size,
      4,
      'pages do not overlap',
    );
  });
});
