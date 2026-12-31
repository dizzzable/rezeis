import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { zipSync } from 'fflate';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AdminGame35Controller } from '../src/modules/extensions/admin-game35.controller';
import { businessGrants35, events35, rewardKinds35, type Business35 } from '../src/modules/extensions/business35';
import { Events35Service, due35 } from '../src/modules/extensions/events35.service';
import { ExtensionRegistryService } from '../src/modules/extensions/extension-registry.service';
import { Game35Service } from '../src/modules/extensions/game35.service';
import { active35, day } from '../src/modules/extensions/game35-shared';
import { facts35, perform35 } from '../src/modules/extensions/game35-ledger';
import { reverse35 } from '../src/modules/extensions/refunds35';
import { lockPrizeSources37, podium37 } from '../src/modules/extensions/tournament37';
import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';
import type { ReiwaPeerRegistry } from '../src/modules/reiwa-peers/reiwa-peer-registry.service';
import type { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';

const url = process.env.TEST_DATABASE_URL;
const label = { ru: 'Клад', en: 'Treasure' };
const headers = {
  'x-reiwa-client': 'surface=api; version=0.9.7.76; instance=reiwa',
  'x-reiwa-capabilities': 'web.extension-cards,web.extension-compute,web.extension-packages-v33,web.extension-business-v35,web.extension-canvas-v1',
};
const base: Business35 = {
  moves: [{ label, cost: 0 }], schema: 1, rewards: [{ kind: 'subscription.extend', amount: 3, label }],
  leaderboard: true, events: [], readSubscription: true, readUser: false,
};

function build(spec: Business35, id: string, version = '1.0.0') {
  const json = (v: unknown) => Buffer.from(JSON.stringify(v));
  // No state changes. Select reward 1 except for refund and chargeback, which must yield zero.
  const binary = '0061736d01000000010e0160097f7f7f7f7f7f7f7f7f017f03020100070b0107636f6d7075746500000a1b0119002000410346047f2006410846200641094672450541000b0b';
  return Buffer.from(zipSync({
    'manifest.json': json({ manifestVersion: 1, apiVersion: spec.studio ? '3.7' : '3.5', type: 'module', kind: 'game',
      id, version, publisher: 'test', name: label, permissions: ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(spec)] }),
    'ui.json': json({ component: 'compute', slots: ['cabinet.profile'], business: spec, defaults: { tone: 'info', message: label },
      compute: { modules: ['modules/main.wasm'], action: label, inputs: [{ label, min: 1, max: spec.moves.length, initial: 1 }],
        outputs: Array.from({ length: 4 }, () => ({ label })), parameters: [] } }),
    'modules/main.wasm': Buffer.from(binary, 'hex'),
  }, { level: 0, mtime: new Date(2000, 0, 1) }));
}

(url ? describe : describe.skip)('SDK 3.5 host authority', () => {
  const key = randomUUID();
  const config = new ConfigService({ REZEIS_CRYPT_KEY: key, REZEIS_EXTENSIONS_PREVIEW: true });
  const actor = { id: randomUUID(), tokenVersion: 0 } as CurrentAdminInterface;
  const peers = { surfaceStatus: async () => ({ state: 'live', view: CabinetView.all() }) } as unknown as ReiwaPeerRegistry;
  const user = randomUUID(), other = randomUUID(), a = randomUUID(), b = randomUUID(), foreign = randomUUID();
  const expiresAt = new Date(Date.now() + 30 * day);
  const prefix = 'org.test.p' + randomUUID();
  let db: PrismaService;
  let registry: ExtensionRegistryService;
  let admin: AdminGame35Controller;
  let games: Game35Service;
  before(async () => {
    process.env.DATABASE_URL = url;
    db = new PrismaService();
    await db.$connect();
    await db.adminUser.create({ data: { id: actor.id, login: actor.id, loginNormalized: actor.id, role: 'DEV', passwordHash: 'unused' } });
    await db.user.createMany({ data: [user, other].map(id => ({ id, points: 100 })) });
    await db.subscription.createMany({ data: [a, b, foreign].map(id => ({ id, userId: id === foreign ? other : user,
      expiresAt, planSnapshot: { id: 'target', name: 'Plan' }, deviceLimit: 2, trafficLimit: 25 })) });
    registry = new ExtensionRegistryService(db, config, peers);
    admin = new AdminGame35Controller(db, config);
    games = new Game35Service(db, config, peers);
  });
  after(async () => {
    await db.extensionInstallation.deleteMany({ where: { extensionId: { startsWith: prefix } } });
    await db.adminAuditLog.deleteMany({ where: { adminUserId: actor.id } });
    await db.adminUser.delete({ where: { id: actor.id } });
    await db.transaction.deleteMany({ where: { userId: user } });
    await db.user.deleteMany({ where: { id: { in: [user, other] } } });
    await db.$disconnect();
  });

  async function setup(spec: Business35, suffix: string, totalMonth = 100, paidOnly = false) {
    const bytes = build(spec, prefix + suffix);
    const review = await registry.inspect(actor, bytes);
    const { id } = await registry.confirm(actor, bytes, { requestId: randomUUID(), review: review.review });
    const command = (generation: number, action: string) => registry.command(actor, id, {
      requestId: randomUUID(), generation, action, ...(action === 'activate' && {
        grants: review.manifest.permissions, sha256: review.sha256,
      }),
    });
    const policy = { grants: businessGrants35(spec), planIds: [], paidOnly, attemptsPerDay: 4, minAgeDays: 0,
      scheduleHours: 1, budgets: [...spec.rewards.map(r => r.kind), ...(spec.moves[0].cost ? ['points.debit'] : [])]
        .map(kind => ({ kind, perAction: totalMonth, perUserDay: totalMonth, perUserMonth: totalMonth, totalMonth })) };
    await assert.rejects(command(1, 'activate'));
    await assert.rejects(admin.save(actor, id, { generation: 1, policy: { ...policy, grants: [] } }));
    assert.equal((await admin.save(actor, id, { generation: 1, policy })).generation, 2);
    await command(2, 'activate');
    const caller = spec.studio
      ? { ...headers, 'x-reiwa-capabilities': headers['x-reiwa-capabilities'] + ',web.extension-game-studio-v37' }
      : headers;
    const play = (input: object, userId: string = user) => games.play(caller, { identity: { userId }, input });
    const join = (sub: string | null, owner = user) => play({ action: 'join', id, revision: 3, sequence: 0,
      subscriptionId: sub, requestId: randomUUID() }, owner);
    const move = (sub: string | null, sequence = 1) => ({ action: 'move', id, revision: 3, sequence,
      requestId: randomUUID(), move: 1, subscriptionId: sub });
    return { id, policy, play, move, join, command };
  }

  it('previews without effects, binds to the selected subscription and serializes the last reward', async () => {
    const { id, play, move, join, command, policy } = await setup(base, '-days', 3);
    const preview = await admin.preview(id, { generation: 3, policy, event: null, move: 1,
      roll: 77, ageDays: 5, daysLeft: 20, state: [0, 0, 0], points: 100, paid: true, planId: 'target', attempts: 0 });
    assert.equal(preview.reward, 1);
    assert.equal(await db.extensionGameEntry.count({ where: { installationId: id } }), 0);
    assert.equal(await registry.calculate(id, { revision: 3, inputs: [1] }, 'profile'), null);
    assert.equal(await games.play({}, { identity: { userId: user }, input: { action: 'list' } }), null);
    await assert.rejects(play({ ...move(b), reward: 1, userId: other }));
    assert.equal((await join(foreign))?.reason, 'subscription');
    await db.subscription.update({ where: { id: a }, data: { startedAt: new Date(Date.now() + day) } });
    const future = await join(a);
    assert.equal(future?.reason, 'subscription');
    assert.deepEqual(future?.games.find(g => g.id === id)?.subscriptions.map(s => s.id), [b]);
    await db.subscription.update({ where: { id: a }, data: { startedAt: null } });
    assert.equal((await join(b))?.reason, null);
    assert.equal((await join(foreign, other))?.reason, null);
    assert.equal((await play(move(a)))?.reason, 'stale');
    const request = move(b);
    await Promise.all([play(request), play(request)]);
    assert.equal((await play(request))?.reason, 'stale');
    assert.equal((await play(move(foreign), other))?.reason, 'budget');
    const expiry = async (subscriptionId: string) => (await db.subscription.findUniqueOrThrow({ where: { id: subscriptionId } })).expiresAt;
    assert.deepEqual(await expiry(b), new Date(expiresAt.getTime() + 3 * day));
    assert.deepEqual(await expiry(a), expiresAt);
    assert.deepEqual(await expiry(foreign), expiresAt);
    assert.equal(await db.profileSyncJob.count({ where: { subscriptionId: b } }), 1);
    assert.equal((await admin.detail(id)).journal.length, 2);
    await command(3, 'disable');
    assert.equal((await admin.detail(id)).policy, null);
    await assert.rejects(command(4, 'activate'));
    assert.equal(await play(move(b, 2)), null);
  });

  it('binds paid moves to a short-lived quote and prevents replay', async () => {
    const { play, join, move, command } = await setup({ ...base, moves: [{ label, cost: 5 }], readSubscription: false,
      rewards: [{ label, kind: 'points.credit', amount: 1 }] }, '-cost');
    await join(null);
    const request = move(null);
    const quote = await play(request);
    assert.ok(quote?.confirmation);
    const points = async () => (await db.user.findUniqueOrThrow({ where: { id: user } })).points;
    assert.equal(await points(), 100);
    assert.equal((await play({ ...move(null), confirmation: quote.confirmation }))?.reason, 'stale');
    const confirmed = { ...request, confirmation: quote.confirmation };
    assert.equal((await play(confirmed))?.reason, null);
    await play(confirmed);
    assert.equal(await points(), 96);
    await command(3, 'disable');
  });

  it('keeps discarded approvals separate from drafts, rechecks event facts and never falls back to an old payment', async () => {
    const { id, join, command } = await setup({ ...base, events: ['expiry', 'birthday'] }, '-late');
    await join(a);
    const game = await active35(db, id, key);
    const player = await db.extensionPlayer.findFirstOrThrow({ where: { installationId: id } });
    for (const event of ['expiry', 'birthday'] as const) {
      assert.equal(await perform35(db, game, player, { event, move: 0, token: event + ':obsolete' }), 'stale');
    }
    const now = new Date();
    const order = { subscriptionId: a, userId: user, amount: 100, currency: 'RUB' as const,
      purchaseType: 'RENEW' as const, gatewayType: 'PLATEGA' as const };
    await db.transaction.create({ data: { ...order, status: 'COMPLETED', fulfilledAt: new Date(now.getTime() - 1000) } });
    const paid = { ...game, policy: { ...game.policy, paidOnly: true } };
    assert.equal((await facts35(db, paid, user, a, now))?.paid, true);
    await db.transaction.create({ data: { ...order, status: 'CANCELED', fulfilledAt: now } });
    assert.equal((await facts35(db, paid, user, a, now))?.paid, false);
    await command(3, 'disable');
    const snapshot = await admin.detail(id);
    assert.deepEqual(snapshot.draft?.grants, []);
    assert.equal(snapshot.draft?.attemptsPerDay, 4);
    assert.equal(snapshot.policy, null);
  });

  it('marks a refused effect once without debiting the user or advancing their game', async () => {
    const { id, play, move, join, command } = await setup({ ...base, moves: [{ label, cost: 5 }],
      rewards: [{ label, kind: 'discount.grant', amount: 90 }] }, '-refused');
    await db.user.update({ where: { id: user }, data: { personalDiscount: 10 } });
    await join(a);
    const request = move(a);
    const quote = await play(request);
    const confirmed = { ...request, confirmation: quote?.confirmation };
    const prior = await db.user.findUniqueOrThrow({ where: { id: user } });
    assert.equal((await play(confirmed))?.reason, 'invalid');
    assert.equal((await play(confirmed))?.reason, 'stale');
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: user } })).points, prior.points);
    assert.equal((await admin.detail(id)).journal[0].status, 'blocked');
    await command(3, 'disable');
  });

  it('supports all declared permissions and paid transaction lines without widening subscription scope', async () => {
    const { id, join, command } = await setup({
      ...base, readUser: true, moves: [{ label, cost: 1 }], events: [...events35],
      rewards: rewardKinds35.map(kind => ({ label, amount: 1, kind })),
    }, '-multi');
    assert.equal((await join(b))?.reason, null);
    const game = await active35(db, id, key);
    assert.equal(game.row.grants.length, 16);
    const now = new Date();
    const payment = await db.transaction.create({ data: {
      userId: user, subscriptionId: a, status: 'COMPLETED', fulfilledAt: now, currency: 'RUB', amount: 100,
      purchaseType: 'RENEW', gatewayType: 'PLATEGA',
      items: { create: { subscriptionId: b, planId: 'target', durationDays: 30, amount: 100, currency: 'RUB', appliedAt: now } },
    } });
    const paid = { ...game, policy: { ...game.policy, paidOnly: true } };
    assert.equal((await facts35(db, paid, user, b, now))?.paid, true);
    assert.notEqual((await facts35(db, paid, user, a, now))?.paymentId, payment.id);
    const member = await db.extensionPlayer.findFirstOrThrow({ where: { installationId: id },
      include: { user: { select: { createdAt: true } } } });
    const events = () => due35(db, game, member, new Date());
    assert.ok((await events()).some(e => e.event === 'renewal' && e.sourceId === payment.id));
    // A header left on a combined order must never authorize the wrong
    // subscription, or a line which is still pending fulfilment.
    const wrong = await due35(db, game, { ...member, subscriptionId: a }, new Date());
    assert.ok(!wrong.some(e => e.sourceId === payment.id));
    await db.transaction.update({ where: { id: payment.id }, data: { subscriptionId: b } });
    const line = { transactionId: payment.id, subscriptionId: b };
    await db.transactionItem.updateMany({ where: line, data: { appliedAt: null } });
    assert.notEqual((await facts35(db, paid, user, b, now))?.paymentId, payment.id);
    assert.ok(!(await events()).some(e => e.sourceId === payment.id));
    const rejected = await perform35(db, game, member, { event: 'renewal', move: 0,
      sourceId: payment.id, token: 'renewal:' + payment.id });
    assert.equal(rejected, 'stale');
    assert.equal(await db.extensionGameEntry.count({ where: { installationId: id } }), 0);
    await db.transactionItem.updateMany({ where: line, data: { appliedAt: now } });
    await db.transaction.update({ where: { id: payment.id }, data: { gatewayData: { providerStatus: 'CHARGEBACKED' } } });
    assert.ok((await events()).some(e => e.event === 'chargeback' && e.sourceId === payment.id));
    assert.equal((await facts35(db, paid, user, b, now))?.paid, false);
    await command(3, 'disable');
    await db.transactionItem.deleteMany({ where: { transactionId: payment.id } });
  });

  it('allows one winner across accounts and requires new approval after a version change or rollback', async () => {
    const suffix = '-race';
    const { id, policy, join, play, move, command } = await setup(base, suffix, 3);
    const saved = await registry.limits();
    try {
      await registry.setLimits(actor, { revision: saved.revision, limits: saved.limits, wasm: { ...saved.wasm, concurrency: 2 } });
      await join(b);
      await join(foreign, other);
      const answers = await Promise.all([play(move(b)), play(move(foreign), other)]);
      assert.equal(answers.filter(x => x?.reason === 'budget').length, 1);
      assert.equal(answers.filter(x => x?.reason === null).length, 1);
      const journal = (await admin.detail(id)).journal;
      assert.equal(journal.length, 2);
      assert.equal(journal.reduce((n, item) => n + item.amount, 0), 3);
      await command(3, 'disable');
      const bytes = build(base, prefix + suffix, '1.0.1');
      const inspect = await registry.inspect(actor, bytes);
      await registry.confirm(actor, bytes, { review: inspect.review, requestId: randomUUID() });
      assert.equal((await admin.detail(id)).policy, null);
      await assert.rejects(registry.command(actor, id, { generation: 5, requestId: randomUUID(),
        action: 'activate', grants: inspect.manifest.permissions, sha256: inspect.sha256 }));
      await command(5, 'rollback');
      await assert.rejects(command(6, 'activate'));
      await admin.save(actor, id, { generation: 6, policy });
      await command(7, 'activate');
      const reentry = (await play({ action: 'list' }))!.games.find(item => item.id === id)!;
      assert.equal(reentry.joined, false);
      assert.equal(reentry.remaining, 3);
      await command(8, 'disable');
    } finally {
      const current = await registry.limits();
      await registry.setLimits(actor, { revision: current.revision, limits: saved.limits, wasm: saved.wasm });
    }
  });

  it('takes events only from the host, deduplicates renewals and reverses the award on refund', async () => {
    const { id, join, play, command } = await setup({ ...base, events: [...events35],
      rewards: [{ label, kind: 'points.credit', amount: 2 }] }, '-events');
    await join(a);
    await assert.rejects(play({ action: 'renewal' }));
    const services = new Events35Service(db, config);
    const game = await active35(db, id, key);
    const time = new Date(Date.now() + 5000);
    await admin.birthday(actor, id, { generation: 3, userId: user, month: time.getUTCMonth() + 1, day: time.getUTCDate() });
    const payment = await db.transaction.create({ data: { userId: user, subscriptionId: a, amount: 50, currency: 'RUB',
      purchaseType: 'RENEW', gatewayType: 'PLATEGA', fulfilledAt: new Date(), status: 'COMPLETED' } });
    const member = await db.extensionPlayer.findFirstOrThrow({ where: { installationId: id },
      include: { user: { select: { createdAt: true } } } });
    const pending = await due35(db, game, member, new Date(time.getTime() + 2 * 3600000));
    assert.ok(pending.some(t => t.event === 'renewal' && t.sourceId === payment.id));
    assert.ok(pending.some(t => t.event === 'schedule'));
    const tick = async () => {
      await db.extensionPlayer.update({ where: { id: member.id }, data: { nextCheck: new Date(0) } });
      await services.process(id);
    };
    for (let i = 0; i < 4; i++) await tick();
    const entries = await db.extensionGameEntry.findMany({ where: { installationId: id } });
    assert.equal(entries.filter(x => x.event === 'renewal').length, 1);
    assert.ok(entries.some(x => x.event === 'birthday'));
    await db.transaction.update({ where: { id: payment.id }, data: { status: 'REFUNDED' } });
    await reverse35(db, id);
    await reverse35(db, id);
    assert.equal((await admin.detail(id)).journal.find(x => x.event === 'renewal')?.status, 'reversed');
    await tick();
    assert.equal((await admin.detail(id)).journal.filter(x => x.event === 'refund').length, 1);
    await command(3, 'disable');
  });

  it('reserves one timed round, checks shots, blocks direct moves and settles a daily code once', async () => {
    const arena = { scene: 'rooftops', shots: 2, seconds: 30, intervalMs: 100, threshold: 1,
      targets: [{ x: 500, y: 500, radius: 100 }], dailyCodes: [2] } as const;
    const { id, play, move, join, command } = await setup({
      ...base, arena: { ...arena, targets: [...arena.targets], dailyCodes: [2] }, moves: [{ label, cost: 0 }, { label, cost: 0 }],
      rewards: [{ kind: 'points.credit', amount: 1, label }, { kind: 'promocode.issue', amount: 1, label }],
    }, '-canvas');
    const card = async () => (await play({ action: 'list' }))?.games.find(g => g.id === id);
    const legacy = await games.play({ ...headers, 'x-reiwa-capabilities':
      headers['x-reiwa-capabilities'].replace(',web.extension-canvas-v1', '') },
      { identity: { userId: user }, input: { action: 'list' } });
    assert.ok(!legacy?.games.some(g => g.id === id));
    const input = { id, revision: 3, sequence: 1, subscriptionId: b, requestId: randomUUID() };
    assert.equal((await join(b))?.reason, null);
    assert.equal((await play(move(b)))?.reason, 'invalid');
    const start = () => play({ ...input, action: 'start' });
    await Promise.all([start(), start()]);
    const opened = await card();
    const round = opened?.arena?.round;
    assert.ok(round);
    assert.equal(opened.remaining, 3);
    const cmd = { ...input, sequence: 2, action: 'finish', roundId: round.id, samples: [[500,500,0],[500,500,100]] };
    assert.equal((await play({ ...cmd, samples: [[500,500,1],[500,500,2]] }))?.reason, 'invalid');
    assert.equal((await play({ ...cmd, roundId: randomUUID() }))?.reason, 'stale');
    assert.equal((await play(cmd, other))?.reason, 'stale');
    await new Promise(resolve => setTimeout(resolve, 120));
    await Promise.all([play(cmd), play(cmd)]);
    assert.equal((await play(cmd))?.reason, 'stale');
    const settled = await card();
    assert.equal(settled?.remaining, 3);
    assert.equal(settled?.arena?.lastHits, 2);
    assert.equal(settled?.arena?.rank, null);
    const where = { installationId: id };
    assert.equal(await db.extensionGameEntry.count({ where: { ...where, kind: 'points.credit' } }), 1);
    await db.extensionGameEntry.updateMany({ where, data: { createdAt: new Date(Date.now() - day) } });
    assert.equal((await card())?.arena?.rank, 1);
    const claim = () => play({ ...input, sequence: 3, action: 'podium' });
    await Promise.all([claim(), claim()]);
    const final = await card();
    assert.equal(final?.arena?.rank, null);
    assert.ok(final?.last?.promoCode);
    assert.equal(await db.extensionGameEntry.count({ where: { ...where, kind: 'promocode.issue' } }), 1);
    await command(3, 'disable');
    assert.equal(await card(), undefined);
  });

  it('reserves one Studio round across scenes, defers events, freezes prizes and rejects stale or fabricated inputs', async () => {
    const scene = {
      id: 'plain', title: label, seconds: 30, shots: 1, intervalMs: 100, goal: 5, gesture: 'tap' as const,
      holdMs: 200, gravity: 0, bounce: 0, wind: 0,
      objects: [{ id: 'dot', kind: 'target' as const, shape: 'circle' as const, x: 500, y: 500, w: 200, h: 200,
        vx: 0, vy: 0, fromMs: 0, toMs: 30000, points: 10, tone: 'accent' as const, motion: 'none' as const }],
    };
    const studio = { sprites: [], scenes: [scene, { ...scene, id: 'high', goal: 15 }, { ...scene, id: 'practice' }],
      tournament: { days: 7, startsOn: '2020-01-01', sceneIds: ['plain', 'high'], scoring: 'sum' as const, prizes: [2, 2] } };
    const { id, play, move, join, command, policy } = await setup({
      ...base, studio, events: ['schedule'], moves: [{ label, cost: 0 }, { label, cost: 0 }],
      rewards: [{ kind: 'points.credit', amount: 1, label }, { kind: 'promocode.issue', amount: 2, label }],
    }, '-studio');
    const card = async (owner = user) => (await play({ action: 'list' }, owner))?.games.find(g => g.id === id);
    const input = { id, revision: 3, sequence: 1, subscriptionId: b, requestId: randomUUID() };
    const samples = [[500,500,500,500,0,0]];
    const roundStart = { ...input, action: 'start', sceneId: 'plain' };
    const legacy = await games.play(headers, { identity: { userId: user }, input: { action: 'list' } });
    assert.ok(!legacy?.games.some(g => g.id === id));
    assert.deepEqual((await card())?.studio?.prizeLabels, [label, label]);
    const preview = await admin.preview(id, { generation: 3, policy, event: null, move: 1,
      roll: 77, ageDays: 5, daysLeft: 20, state: [0, 0, 0], points: 100, paid: true, planId: 'target', attempts: 0,
      sceneId: 'plain', seed: 1, samples });
    assert.ok('storage' in preview);
    assert.deepEqual(preview.storage.slice(56,62), [1,10,1,1,1,0]);
    assert.equal(await db.extensionGameEntry.count({ where: { installationId: id } }), 0);
    assert.equal((await join(b))?.reason, null);
    assert.equal((await join(foreign, other))?.reason, null);
    assert.equal((await play(move(b)))?.reason, 'invalid');
    assert.equal((await play({ ...input, action: 'start' }))?.reason, 'invalid');
    assert.equal((await play({ ...roundStart, sceneId: 'absent' }))?.reason, 'invalid');
    await assert.rejects(play({ ...roundStart, seed: 12 }));
    await Promise.all([play(roundStart), play(roundStart)]);
    const opened = await card();
    const round = opened?.studio?.round;
    assert.ok(round);
    assert.equal(opened.remaining, 3);
    assert.equal(round.sceneId, 'plain');
    assert.equal(round.deadline - round.start, 30000);
    assert.equal((await card(other))?.studio?.round, null);
    const player = await db.extensionPlayer.findFirstOrThrow({ where: { installationId: id, userId: user } });
    const worker = new Events35Service(db, config);
    const due = async () => {
      await db.extensionPlayer.update({ where: { id: player.id },
        data: { joinedAt: new Date(Date.now() - 2 * 3600000), nextCheck: new Date(0) } });
      await worker.process(id);
    };
    await due();
    assert.equal((await card())?.studio?.round?.id, round.id);
    assert.equal((await play({ ...roundStart, sequence: 2, sceneId: 'high', requestId: randomUUID() }))?.reason, 'stale');
    const finish = { ...input, sequence: 2, action: 'finish', roundId: round.id, samples };
    await assert.rejects(play({ ...finish, score: 90000 }));
    assert.equal((await play({ ...finish, samples: [[500,500,0]] }))?.reason, 'invalid');
    assert.equal((await play({ ...finish, subscriptionId: a }))?.reason, 'stale');
    assert.equal((await play({ ...finish, samples: [[500,500,500,500,29000,29000]] }))?.reason, 'invalid');
    await Promise.all([play(finish), play(finish)]);
    assert.equal((await play(finish))?.reason, 'stale');
    const settled = await card();
    assert.equal(settled?.remaining, 3);
    assert.equal(settled?.studio?.lastScore, 10);
    assert.equal(settled?.studio?.rank, null);
    assert.deepEqual(settled?.studio?.standings, [{ rank: 1, score: 10, self: true }]);
    assert.deepEqual((await card(other))?.studio?.standings, [{ rank: 1, score: 10, self: false }]);
    assert.equal((await play({ ...roundStart, sequence: 3 }))?.reason, 'stale');
    await due();
    assert.equal((await card())?.sequence, 4);
    assert.equal((await admin.detail(id)).journal.filter(entry => entry.event === 'schedule').length, 1);
    const second = await play({ ...roundStart, sequence: 4, requestId: randomUUID(), sceneId: 'high' });
    const secondId = second?.games.find(g => g.id === id)?.studio?.round?.id;
    assert.ok(secondId);
    assert.equal((await play({ ...finish, sequence: 5, roundId: secondId }))?.reason, null);
    assert.deepEqual((await card())?.studio?.standings, [{ rank: 1, score: 20, self: true }]);
    const otherStart = await play({ ...roundStart, subscriptionId: foreign, requestId: randomUUID() }, other);
    const otherId = otherStart?.games.find(g => g.id === id)?.studio?.round?.id;
    assert.ok(otherId);
    assert.equal((await play({ ...finish, roundId: otherId, subscriptionId: foreign }, other))?.reason, null);
    const practice = await play({ ...roundStart, sequence: 3, sceneId: 'practice', subscriptionId: foreign, requestId: randomUUID() }, other);
    const practiceId = practice?.games.find(g => g.id === id)?.studio?.round?.id;
    assert.ok(practiceId);
    assert.equal((await play({ ...finish, sequence: 4, roundId: practiceId, subscriptionId: foreign }, other))?.reason, null);
    assert.deepEqual((await card(other))?.studio?.standings,
      [{ rank: 1, score: 20, self: false }, { rank: 2, score: 10, self: true }]);
    const previousWindow = new Date(Date.now() - 7 * day);
    await db.extensionGame.update({ where: { installationId: id }, data: { activatedAt: previousWindow } });
    const resultWhere = { installationId: id, token: { startsWith: 'studio:result:' } };
    await db.extensionGameEntry.updateMany({ where: resultWhere, data: { createdAt: previousWindow } });
    assert.equal((await card())?.studio?.rank, 1);
    assert.equal((await card(other))?.studio?.rank, 2);
    const claim = { ...input, sequence: 6, action: 'podium' };
    await assert.rejects(play({ ...claim, rank: 1 }));
    await Promise.all([play(claim), play(claim)]);
    const rewarded = await card();
    assert.ok(rewarded?.last?.promoCode);
    assert.equal(rewarded.studio?.rank, null);
    assert.equal(rewarded.remaining, 2);
    // A withdrawn score after the first claim cannot change another player's place.
    await db.extensionGameEntry.updateMany({ where: { ...resultWhere, playerId: player.id }, data: { status: 'reversed' } });
    assert.equal((await card(other))?.studio?.rank, 2);
    assert.equal((await play({ ...claim, subscriptionId: foreign, sequence: 5 }, other))?.reason, null);
    const awards = await db.extensionGameEntry.count({ where: { installationId: id, kind: 'promocode.issue' } });
    assert.equal(awards, 2);
    const audit = (await admin.detail(id)).journal.filter(entry => entry.studio?.type === 'prize');
    assert.equal(audit.length, 2);
    assert.ok(audit.every(entry => !JSON.stringify(entry).includes('winners')));
    const final = await play({ ...roundStart, sequence: 7, requestId: randomUUID() });
    const finalId = final?.games.find(g => g.id === id)?.studio?.round?.id;
    assert.ok(finalId);
    await db.extensionGameEntry.update({ where: { id: finalId }, data: { createdAt: new Date(Date.now() - 60000) } });
    assert.equal((await play({ ...finish, sequence: 8, roundId: finalId }))?.reason, 'stale');
    await command(3, 'disable');
    assert.equal(await card(), undefined);
    assert.deepEqual(await play({ action: 'list' }), { reason: null, games: [] });
    assert.equal(await games.play(headers, { identity: { userId: user }, input: { action: 'list' } }), null);
  });

  it('pins all contributing Studio payments across renewal and reverses the prize only once', async () => {
    const { id, play, join, command } = await setup({
      ...base, moves: [{ label, cost: 0 }, { label, cost: 0 }],
      rewards: [{ kind: 'points.credit', amount: 1, label }, { kind: 'promocode.issue', amount: 2, label }],
      studio: {
        sprites: [], tournament: { days: 7, scoring: 'sum', prizes: [2] },
        scenes: [{ id: 'dot', title: label, seconds: 10, shots: 1, intervalMs: 100, goal: 5, gesture: 'tap',
          holdMs: 200, gravity: 0, bounce: 0, wind: 0,
          objects: [{ id: 'target', kind: 'target', shape: 'circle', x: 500, y: 500, w: 200, h: 200,
            vx: 0, vy: 0, fromMs: 0, toMs: 10000, points: 10, tone: 'accent', motion: 'none' }] }],
      },
    }, '-paid-studio', 100, true);
    const renew = () => db.transaction.create({ data: { subscriptionId: b, userId: user, amount: 50, currency: 'RUB',
      purchaseType: 'RENEW', gatewayType: 'PLATEGA', fulfilledAt: new Date(), status: 'COMPLETED' } });
    const input = { id, revision: 3, subscriptionId: b };
    const round = async (sequence: number) => {
      const start = await play({ ...input, action: 'start', sequence, sceneId: 'dot', requestId: randomUUID() });
      const roundId = start?.games.find(g => g.id === id)?.studio?.round?.id;
      assert.ok(roundId);
      assert.equal((await play({ ...input, action: 'finish', sequence: sequence + 1, roundId,
        requestId: randomUUID(), samples: [[500,500,500,500,0,0]] }))?.reason, null);
    };
    const first = await renew();
    assert.equal((await join(b))?.reason, null);
    await round(1);
    const second = await renew();
    await round(3);
    const latest = await renew();
    const previous = new Date(Date.now() - 7 * day);
    await db.extensionGame.update({ where: { installationId: id }, data: { activatedAt: previous } });
    await db.extensionGameEntry.updateMany({ where: { installationId: id, token: { startsWith: 'studio:result:' } },
      data: { createdAt: previous } });
    const game = await active35(db, id, key);
    const member = await db.extensionPlayer.findFirstOrThrow({ where: { installationId: id, userId: user } });
    const award = await podium37(db, game, member, new Date());
    assert.ok(award);
    assert.equal(award.winners[0].score, 20);
    // Simulate a refund after the winners were calculated but before the final payment locks.
    await assert.rejects(db.$transaction(async tx => {
      await tx.transaction.update({ where: { id: first.id }, data: { status: 'REFUNDED' } });
      assert.equal(await lockPrizeSources37(tx, game, member, award, latest.id), null);
      throw new Error('rollback synthetic refund');
    }), /rollback synthetic refund/);
    const claim = await play({ ...input, action: 'podium', sequence: 5, requestId: randomUUID() });
    const code = claim?.games.find(g => g.id === id)?.last?.promoCode;
    assert.ok(code);
    const prize = () => db.extensionGameEntry.findFirstOrThrow({ where: { installationId: id, kind: 'promocode.issue' } });
    assert.equal((await prize()).sourceId, latest.id);
    await command(3, 'disable');
    await db.transaction.update({ where: { id: first.id }, data: { status: 'REFUNDED' } });
    await reverse35(db, id);
    const reversed = await prize();
    assert.equal(reversed.status, 'reversed');
    assert.equal(reversed.sourceId, first.id);
    assert.equal((await db.promocode.findFirstOrThrow({ where: { code, ownerUserId: user } })).isActive, false);
    await db.transaction.updateMany({ where: { id: { in: [second.id, latest.id] } }, data: { status: 'REFUNDED' } });
    await reverse35(db, id);
    assert.deepEqual(await prize(), reversed);
  });
});
