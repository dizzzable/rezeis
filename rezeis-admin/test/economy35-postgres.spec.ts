import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { ConflictException } from '@nestjs/common';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { principal35, paused35 } from '../src/modules/extensions/game35-shared';
import { resolveRefund35, reverse35 } from '../src/modules/extensions/refunds35';
import { Economy35Service, type Economy35Input } from '../src/modules/extensions/economy35.service';
import { PromocodeValidationService } from '../src/modules/promocodes/services/promocode-validation.service';
import { PromocodeLifecycleService } from '../src/modules/promocodes/services/promocode-lifecycle.service';
import { PromocodePortalService } from '../src/modules/promocodes/services/promocode-portal.service';
import { PromocodeRewardsService } from '../src/modules/promocodes/services/promocode-rewards.service';

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const day = 86_400_000;

suite('SDK 3.5 transactional game actions', () => {
  let db: PrismaService;
  const economy = new Economy35Service();
  const userId = randomUUID();
  const other = randomUUID();
  const expiresAt = new Date(Date.now() + 15 * day);
  const a = randomUUID();
  const b = randomUUID();
  const c = randomUUID();
  const key = () => 'sdk35-' + randomUUID();
  const ids = [a, b, c];
  const installations: string[] = [];
  const sub = (id: string) => db.subscription.findUniqueOrThrow({ where: { id } });
  const account = () => db.user.findUniqueOrThrow({ where: { id: userId } });
  const apply = (operation: string, amount: number, patch: Partial<Economy35Input> = {}) => {
    const input = { userId, operation, amount, referenceKey: key(), subscriptionId: null, ...patch };
    return db.$transaction(async tx => ({ referenceKey: input.referenceKey, ...await economy.apply(tx, input) }));
  };
  const reverse = (grant: { referenceKey: string; receipt: unknown }, owner = userId) =>
    db.$transaction(tx => economy.reverse(tx, { userId: owner, ...grant }));

  before(async () => {
    process.env.DATABASE_URL = url;
    db = new PrismaService();
    await db.$connect();
    await db.user.createMany({ data: [userId, other].map(id => ({ id, language: 'RU' as const })) });
    await db.subscription.createMany({ data: ids.map(id => ({
      id, userId: id === c ? other : userId, expiresAt, trafficLimit: 50, deviceLimit: 2,
      planSnapshot: { id: 'target', trafficLimit: 50, deviceLimit: 2 },
    })) });
  });

  after(async () => {
    await db.extensionInstallation.deleteMany({ where: { id: { in: installations } } });
    await db.referral.deleteMany({ where: { referrerId: userId } });
    await db.transaction.deleteMany({ where: { userId: { in: [userId, other] } } });
    await db.promocodeActivation.deleteMany({ where: { userId: { in: [userId, other] } } });
    await db.promocode.deleteMany({ where: { ownerUserId: userId } });
    await db.subscriptionEffectiveProjection.deleteMany({ where: { subscriptionId: { in: ids } } });
    await db.subscriptionTerm.deleteMany({ where: { subscriptionId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: [userId, other] } } });
    await db.$disconnect();
  });

  it('keeps state and the ledger atomic, serializes concurrent debits and never claws back replenished points', async () => {
    const credit = await apply('points.credit', 10);
    await assert.rejects(apply('points.credit', 10, { referenceKey: credit.referenceKey }), ConflictException);
    assert.equal((await reverse(credit, other)).manual, true);
    assert.equal((await reverse(credit)).manual, false);
    assert.equal((await account()).points, 0);
    const prize = await apply('points.credit', 8);
    const payments = await Promise.allSettled([apply('points.debit', 8), apply('points.debit', 8)]);
    const success = payments.filter(result => result.status === 'fulfilled');
    assert.equal(success.length, 1);
    assert.equal((await account()).points, 0);
    assert.equal((await reverse(success[0].value)).manual, false);
    assert.equal((await reverse(success[0].value)).manual, true);
    assert.equal((await reverse(prize)).manual, true);
    const rollback = new Error('forced rollback');
    await assert.rejects(db.$transaction(async tx => {
      await economy.apply(tx, { userId, operation: 'points.credit', amount: 1, subscriptionId: null, referenceKey: key() });
      throw rollback;
    }), error => error === rollback);
    const ledger = await db.pointsLedgerEntry.findMany({ where: { userId } });
    assert.ok(ledger.every(item => item.source === 'PLUGIN'));
    assert.equal(ledger.reduce((sum, item) => sum + item.delta, 0), 8);
    assert.equal((await account()).points, 8);
  });

  it('uses the exact owner and plan and aligns the tail term without affecting another subscription', async () => {
    await db.subscriptionTerm.create({ data: {
      subscriptionId: a, generation: 1, status: 'ACTIVE', startsAt: new Date(Date.now() - day), endsAt: expiresAt,
      baseTrafficLimitBytes: 50n * 1024n ** 3n, baseDeviceLimit: 2,
    } });
    for (const subscriptionId of [null, c]) {
      await assert.rejects(apply('subscription.extend', 3, { subscriptionId }), ConflictException);
    }
    await assert.rejects(apply('subscription.extend', 3, { subscriptionId: a, allowedPlanIds: ['other'] }), ConflictException);
    const award = await apply('subscription.extend', 3, { subscriptionId: a, allowedPlanIds: ['target'] });
    assert.equal(award.syncSubscriptionId, a);
    const tail = () => db.subscriptionTerm.findFirstOrThrow({ where: { subscriptionId: a } });
    assert.equal((await tail()).endsAt?.getTime(), expiresAt.getTime() + 3 * day);
    assert.equal((await sub(b)).expiresAt?.getTime(), expiresAt.getTime());
    assert.equal((await sub(c)).expiresAt?.getTime(), expiresAt.getTime());
    assert.equal((await reverse(award)).syncSubscriptionId, a);
    assert.equal((await tail()).endsAt?.getTime(), expiresAt.getTime());
    const changed = await apply('subscription.extend', 1, { subscriptionId: a });
    await apply('subscription.extend', 2, { subscriptionId: a });
    assert.equal((await reverse(changed)).manual, true);
    assert.equal((await sub(a)).expiresAt?.getTime(), expiresAt.getTime() + 3 * day);
  });

  it('tops up both projection and legacy models and refuses to guess remote usage on refund', async () => {
    for (const subscriptionId of [a, b]) {
      const traffic = await apply('subscription.traffic.add', 7, { subscriptionId });
      const devices = await apply('subscription.devices.add', 2, { subscriptionId });
      assert.equal((await sub(subscriptionId)).trafficLimit, 57);
      assert.equal((await sub(subscriptionId)).deviceLimit, 4);
      assert.equal((await reverse(traffic)).manual, true);
      assert.equal((await reverse(devices)).manual, true);
    }
    await db.subscription.update({ where: { id: b }, data: { trafficLimit: null, deviceLimit: 0 } });
    await assert.rejects(apply('subscription.devices.add', 1, { subscriptionId: b }), ConflictException);
    await assert.rejects(apply('subscription.traffic.add', 1, { subscriptionId: b }), ConflictException);
    await db.subscription.update({ where: { id: b }, data: { expiresAt: new Date(Date.now() - day) } });
    await assert.rejects(apply('subscription.extend', 1, { subscriptionId: b }), ConflictException);
    assert.equal(await db.promocode.count({ where: { ownerUserId: userId } }), 0);
  });

  it('bounds discounts, creates only an in-app notification and revokes an unread one', async () => {
    const discount = await apply('discount.grant', 30);
    await assert.rejects(apply('discount.grant', 65), ConflictException);
    assert.equal((await account()).personalDiscount, 30);
    assert.equal((await reverse(discount)).manual, false);
    assert.equal((await account()).personalDiscount, 0);
    const notice = await apply('notification.send.self', 1, { message: { ru: 'Есть награда', en: 'Reward ready' } });
    const row = await db.userNotificationEvent.findFirstOrThrow({ where: { userId } });
    assert.equal(row.type, 'PLUGIN_REWARD');
    assert.deepEqual(row.payload, { title: 'Сообщение расширения', text: 'Есть награда' });
    assert.equal((await reverse(notice)).manual, false);
    assert.equal(await db.userNotificationEvent.count({ where: { userId } }), 0);
  });

  it('gives web users a personal, single-use, plan-scoped code and refuses to reverse it after redemption', async () => {
    const validation = new PromocodeValidationService(db);
    const rewards = new PromocodeRewardsService({
      followExpiryInTransaction: async () => ({ outcome: 'NOT_IN_MODEL' }),
    } as never);
    const lifecycle = new PromocodeLifecycleService(db, validation, rewards,
      { info: () => undefined } as never, { enqueue: async () => undefined } as never);
    const portal = new PromocodePortalService(lifecycle, validation, rewards);
    const first = await apply('promocode.issue', 3, { allowedPlanIds: ['target'] });
    const promo = await lifecycle.getByCode(first.promoCode!, userId);
    assert.ok(promo && promo.maxActivations === 1 && promo.lifetime === 30);
    assert.deepEqual(promo.allowedPlanIds, ['target']);
    assert.equal(await lifecycle.getByCode(first.promoCode!, other), null);
    assert.ok(!(await lifecycle.list()).some(entry => entry.id === promo.id));
    const redeem = (id: string, subscriptionId: string) => portal.activate({
      userId: id, userTelegramId: null, dto: { code: first.promoCode!, subscriptionId },
    });
    assert.notEqual((await redeem(other, c)).step, 'ACTIVATED');
    assert.equal((await redeem(userId, a)).step, 'ACTIVATED');
    assert.notEqual((await redeem(userId, a)).step, 'ACTIVATED');
    assert.equal((await reverse(first)).manual, true);
    const second = await apply('promocode.issue', 2);
    const notice = await db.userNotificationEvent.findFirstOrThrow({
      where: { userId, type: 'PLUGIN_PROMOCODE', id: String(second.receipt.noticeId) },
    });
    assert.ok(JSON.stringify(notice.payload).includes(second.promoCode!));
    assert.equal((await reverse(second)).manual, false);
    assert.equal(await db.userNotificationEvent.count({ where: { id: notice.id } }), 0);
    assert.equal(await lifecycle.getByCode(second.promoCode!, userId), null);
  });
  async function fixture(config: {
    partial?: boolean; late?: boolean; referral?: boolean; dependent?: boolean; debit?: boolean;
    kind?: 'subscription.extend' | 'points.credit';
  } = {}) {
    const installationId = randomUUID();
    installations.push(installationId);
    const id = randomUUID();
    const kind = config.kind ?? 'points.credit';
    const now = new Date();
    const before = [2, 0, 0];
    const after = config.dependent ? [5, 1, 0] : before;
    await db.extensionInstallation.create({ data: {
      id: installationId, extensionId: 'org.example.' + key(), publisher: 'example',
      currentVersion: '1.0.1', generation: 3, enabled: false,
    } });
    const payment = await db.transaction.create({ data: {
      userId: config.referral ? other : userId, status: 'COMPLETED', fulfilledAt: now,
      amount: 100, currency: 'RUB', purchaseType: 'NEW', gatewayType: 'PLATEGA',
      gatewayData: config.partial ? { refundedAmountTotal: '25.00' } : { providerStatus: 'CHARGEBACK' },
    } });
    if (config.referral) {
      await db.referral.create({ data: {
        referrerId: userId, referredId: other, createdAt: new Date(now.getTime() - day),
      } });
    }
    const player = await db.extensionPlayer.create({ data: {
      installationId, userId, generation: 1, sequence: config.late ? 2 : 1, schemaId: 1,
      joinedAt: now, lastVisit: now, values: after, score: after[0], subscriptionId: a,
    } });
    const reward = await apply(kind, 3, { subscriptionId: a, referenceKey: id + ':reward' });
    await db.extensionGameEntry.create({ data: {
      id, installationId, generation: 1, sequence: 1, principal: principal35(installationId, userId),
      status: 'applied', event: config.referral ? 'referral' : 'move', playerId: player.id, token: key(),
      amount: 3, kind, cost: config.debit ? 1 : 0, sourceId: payment.id,
      snapshot: { before, after, rewardIndex: 1, rewardReceipt: reward.receipt,
        ...(config.debit && { debitReceipt: { ...reward.receipt, operation: 'points.debit', amount: 1 } }) },
    } });
    return {
      run: () => reverse35(db, installationId),
      resolve: () => db.$transaction(tx => resolveRefund35(tx, installationId, id)),
      change: (total: string, full = false) => db.transaction.update({ where: { id: payment.id }, data: {
        status: full ? 'REFUNDED' : 'COMPLETED', gatewayData: { refundedAmountTotal: total, unrelated: true },
      } }),
      paused: () => paused35(db, installationId),
      read: () => db.extensionGameEntry.findUniqueOrThrow({ where: { id } }),
      player: () => db.extensionPlayer.findUniqueOrThrow({ where: { id: player.id } }),
    };
  }

  it('repairs state and points once after simultaneous chargeback checks even after disabling the plugin', async () => {
    const previous = (await account()).points;
    const job = await fixture({ dependent: true });
    await Promise.all([job.run(), job.run()]);
    await job.run();
    assert.equal((await job.read()).status, 'reversed');
    assert.equal((await account()).points, previous);
    const player = await job.player();
    assert.deepEqual(player.values, [2, 0, 0]);
    assert.equal(player.score, 2);
    assert.equal(player.sequence, 2);
    assert.equal(await job.paused(), false);
  });

  it('does not partially undo a reward when a paid turn receipt cannot be verified', async () => {
    const job = await fixture({ dependent: true, debit: true });
    const balance = (await account()).points;
    await job.run();
    assert.equal((await account()).points, balance);
    assert.equal((await job.read()).status, 'manual');
    assert.equal(await job.paused(), true);
    assert.equal((await job.player()).sequence, 1);
  });

  it('pauses partial refunds and dependent play but preserves subsequent state for independent awards', async () => {
    for (const config of [{ partial: true }, { dependent: true, late: true }]) {
      const job = await fixture(config);
      const balance = (await account()).points;
      await job.run();
      assert.equal((await account()).points, balance);
      assert.equal((await job.read()).status, 'manual');
      assert.equal(await job.paused(), true);
    }
    const job = await fixture({ late: true });
    await job.run();
    assert.equal((await job.read()).status, 'reversed');
    assert.equal((await job.player()).sequence, 2);
  });

  it('reopens a manual decision when refund facts change without a second automatic debit', async () => {
    const job = await fixture({ partial: true });
    const balance = (await account()).points;
    await job.run();
    assert.equal(await job.resolve(), true);
    assert.equal((await job.read()).status, 'resolved');
    await job.change('25.000');
    await job.run();
    assert.equal(await job.paused(), false);
    await job.change('60.00');
    await Promise.all([job.run(), job.run()]);
    assert.equal((await job.read()).status, 'manual');
    assert.equal(await job.resolve(), true);
    await job.change('100', true);
    await job.run();
    assert.equal(await job.paused(), true);
    assert.equal((await job.read()).status, 'manual');
    assert.equal(await job.resolve(), true);
    await job.run();
    assert.equal((await job.read()).status, 'resolved');
    assert.equal((await account()).points, balance);
  });

  it('rejects a stale operator decision if the payment changed while under review', async () => {
    const job = await fixture({ partial: true });
    await job.run();
    await job.change('100', true);
    assert.equal(await job.resolve(), false);
    assert.equal(await job.paused(), true);
    assert.equal(await job.resolve(), true);
    assert.equal(await job.paused(), false);
  });

  it('checks a referral owner against the paying account even after unqualification', async () => {
    const job = await fixture({ referral: true });
    await job.run();
    assert.equal((await job.read()).status, 'reversed');
    await db.referral.deleteMany({ where: { referrerId: userId } });
    const lost = await fixture({ referral: true });
    await db.referral.deleteMany({ where: { referrerId: userId } });
    await lost.run();
    assert.equal((await lost.read()).status, 'manual');
  });

  it('records a single pending profile sync for an unused subscription extension', async () => {
    const before = (await sub(a)).expiresAt;
    const count = await db.profileSyncJob.count({ where: { subscriptionId: a } });
    const job = await fixture({ kind: 'subscription.extend' });
    await job.run();
    await job.run();
    assert.equal((await job.read()).status, 'reversed');
    assert.equal((await sub(a)).expiresAt?.getTime(), before?.getTime());
    assert.equal(await db.profileSyncJob.count({ where: { subscriptionId: a } }), count + 1);
  });
});
