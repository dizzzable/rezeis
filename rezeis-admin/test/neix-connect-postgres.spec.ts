import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException, GoneException } from '@nestjs/common';

import { markSchedulerLeaseHeld, markSchedulerLeaseLost } from '../src/common/runtime/process-role.util';
import { PrismaService } from '../src/common/prisma/prisma.service';
import {
  NeixConnectAttemptClient, NeixConnectFailure, type NeixConfirmation,
} from '../src/modules/reiwa-peers/neix-connect-attempt';
import { ConnectOperator } from '../src/modules/reiwa-peers/neix-connect-operator';
import { NeixConnectScheduler } from '../src/modules/reiwa-peers/neix-connect-scheduler';
import { NeixConnectSessions } from '../src/modules/reiwa-peers/neix-connect-sessions';
import { NeixConnectEvents } from '../src/modules/reiwa-peers/neix-connect-events';
import { NeixConnectService } from '../src/modules/reiwa-peers/neix-connect.service';

const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;
const policy = { issuer: 'https://api.neix.example', httpsRedirects: [], loopbackPath: '/connect/return' };
const future = () => new Date(Date.now() + 50_000).toISOString();

run('Connect native-start on PostgreSQL, no Telegram or external network', () => {
  let db: PrismaService;
  const project = randomUUID();
  const userId = randomUUID();
  const other = randomUUID();
  const a = randomUUID();
  const b = randomUUID();
  const foreign = randomUUID();
  const expired = randomUUID();

  before(async () => {
    process.env.DATABASE_URL = url;
    db = new PrismaService();
    await db.user.createMany({ data: [{ id: userId }, { id: other }] });
    await db.subscription.createMany({ data: [
      { id: a, userId, planSnapshot: { name: 'A', configUrl: 'private' } },
      { id: b, userId, planSnapshot: { name: 'B' } },
      { id: foreign, userId: other }, { id: expired, userId, expiresAt: new Date(0) },
    ] });
  });
  after(async () => {
    await db.user.deleteMany({ where: { id: { in: [userId, other] } } });
    await db.$disconnect();
  });

  function setup(scope = project) {
    const attemptId = randomUUID();
    const context = { userId, attemptId, sessionRef: 'a'.repeat(64) };
    const inspect = { ...context, action: 'inspect' };
    const approve = { ...context, action: 'confirm', subscriptionIds: [a, b], approved: true, comparisonCode: '041285' };
    const activated = { attemptId, status: 'activated', bindingId: 'native', generation: 1 };
    const state = {
      attempt: { attemptId, status: 'pending', comparisonCode: '041285', expiresAt: future() } as Record<string, unknown>,
      binding: {} as Record<string, unknown>, confirms: 0, reads: 0, loseResponse: false,
    };
    const client = new NeixConnectAttemptClient(async (req) => {
      if (req.permission === 'bindings:attempts:read') return { status: 200, body: state.attempt };
      if (req.permission === 'bindings:read') {
        state.reads++;
        return { status: 200, body: state.binding };
      }
      state.confirms++;
      const { subscriberRef, subscriptionRefs, grants } = req.body as NeixConfirmation;
      const saved = await db.neixConnectConsent.findUniqueOrThrow({ where: { project_attemptId: { project: scope, attemptId } } });
      assert.deepEqual(saved.subscriptionRefs, subscriptionRefs);
      assert.equal(saved.subscriberRef, subscriberRef);
      assert.deepEqual(grants, ['inbox', 'renew', 'cabinet']);
      assert.deepEqual(Object.keys(req.body!).sort(), ['attemptId', 'grants', 'subscriberRef', 'subscriptionRefs']);
      assert.equal(JSON.stringify(req.body).includes(userId), false);
      assert.ok(subscriptionRefs.every((ref) => ref !== a && ref !== b));
      state.binding = { status: 'active', bindingId: 'native', generation: 1, scopeVersion: 1,
        subscriberRef, subscriptionRefs: [...subscriptionRefs].reverse(), grants };
      if (state.loseResponse) throw new NeixConnectFailure(503, 'unavailable');
      return { status: 200, body: {
        issuer: policy.issuer, redirectUri: 'http://127.0.0.1:49100/connect/return',
        state: randomUUID(), code: randomUUID(), codeExpiresIn: 60, expiresAt: future(),
      } };
    });
    const restart = () => new NeixConnectService(db, client, scope, policy);
    return { inspect, approve, activated, state, restart, service: restart(), client };
  }

  it('only offers active owned choices and rejects missing consent, foreign IDs, duplicates and a different code', async () => {
    const { inspect, approve, state, service } = setup();
    const view = await service.handle(inspect);
    assert.ok(view.status === 'pending');
    assert.deepEqual(view.subscriptions.map((sub) => sub.name).sort(), ['A', 'B']);
    assert.ok(!JSON.stringify(view).includes('private'));
    for (const change of [{ approved: false }, { subscriptionIds: [] }, { subscriptionIds: [a, a] }, { grants: ['full_cabinet'] }]) {
      await assert.rejects(service.handle({ ...approve, ...change }), BadRequestException);
    }
    for (const change of [{ subscriptionIds: [foreign] }, { subscriptionIds: [a, expired] }, { comparisonCode: '041286' }]) {
      await assert.rejects(service.handle({ ...approve, ...change }), ForbiddenException);
    }
    state.attempt.intentId = randomUUID();
    await assert.rejects(service.handle(approve), ForbiddenException);
    delete state.attempt.intentId;
    state.attempt.expiresAt = new Date(0).toISOString();
    await assert.rejects(service.handle(approve), GoneException);
    assert.equal(state.confirms, 0);
  });

  it('claims once across two tabs and recovers A+B after a lost webhook and restart', async () => {
    const { inspect, approve, state, activated, restart, service } = setup();
    const race = await Promise.allSettled([service.handle(approve), restart().handle(approve)]);
    assert.equal(race.filter((r) => r.status === 'fulfilled' && r.value.status === 'redirect').length, 1);
    assert.ok(race.some((r) => r.status === 'rejected' && r.reason instanceof ConflictException));
    assert.equal(state.confirms, 1);
    state.attempt = { status: 'confirmed', attemptId: inspect.attemptId, expiresAt: future() };
    assert.deepEqual(await service.handle(inspect), { status: 'confirmed' });
    await assert.rejects(service.handle(approve), ConflictException);
    state.attempt = activated;
    await assert.rejects(service.handle({ ...inspect, sessionRef: 'b'.repeat(64) }), ForbiddenException);
    await assert.rejects(service.handle({ ...inspect, userId: other }), ForbiddenException);
    assert.equal(state.reads, 0);
    assert.deepEqual(await restart().handle(inspect), { status: 'active' });
    const saved = await db.neixConnectConsent.findUniqueOrThrow({
      where: { project_attemptId: { project, attemptId: inspect.attemptId } },
    });
    assert.equal(saved.bindingId, 'native');
    assert.equal(saved.generation, 1n);
    assert.equal(saved.scopeVersion, 1n);
    assert.equal(state.reads, 1);
    state.attempt = { ...activated, status: 'revoked', revokedAt: future(), purgeAt: future() };
    assert.deepEqual(await service.handle(inspect), { status: 'revoked' });
    state.attempt = activated;
    assert.deepEqual(await service.handle(inspect), { status: 'revoked' });
    assert.equal(state.reads, 1);
  });

  it('one selected subscription stays one even after an uncertain response, no callback replay', async () => {
    const { inspect, approve, state, activated, service } = setup();
    state.loseResponse = true;
    const one = { ...approve, subscriptionIds: [a] };
    await assert.rejects(service.handle(one), NeixConnectFailure);
    await assert.rejects(service.handle(one), ConflictException);
    assert.equal(state.confirms, 1);
    state.attempt = activated;
    const original = state.binding;
    assert.equal((original.subscriptionRefs as string[]).length, 1);
    for (const update of [{ subscriberRef: 'other' }, { grants: ['full_cabinet'] },
      { subscriptionRefs: [...original.subscriptionRefs as string[], 'extra'] }]) {
      state.binding = { ...original, ...update };
      await assert.rejects(service.handle(inspect), ForbiddenException);
    }
    state.binding = { ...original, generation: 2 };
    await assert.rejects(service.handle(inspect), NeixConnectFailure);
    state.binding = { ...original, scopeVersion: 3 };
    assert.deepEqual(await service.handle(inspect), { status: 'active' });
    state.binding = original;
    await assert.rejects(service.handle(inspect), ConflictException);
  });

  it('rechecks live grants for a session, isolates the subscription and invalidates on revocation', async () => {
    const { inspect, approve, activated, state, service } = setup();
    await service.handle(approve);
    state.attempt = activated;
    state.binding.bindingId = activated.bindingId = 'isolated';
    await service.handle(inspect);
    const [first, second] = state.binding.subscriptionRefs as string[];
    const grant = { bindingId: 'isolated', subscriberRef: state.binding.subscriberRef, subscriptionRef: first,
      scopeVersion: 1, generation: 1, action: { kind: 'renew' }, fullCabinetGranted: false, consumedAt: new Date().toISOString() };
    const client = new NeixConnectAttemptClient(async (req) => ({
      status: 200, body: req.permission === 'sso:consume' ? grant : state.binding,
    }));
    const sessions = new NeixConnectSessions(db, client, project);
    const issued = await sessions.handle({ code: randomUUID() });
    assert.ok('session' in issued);
    const token = { session: issued.session };
    assert.deepEqual(await sessions.handle(token), { action: 'renew', expiresAt: null });
    grant.fullCabinetGranted = true;
    await assert.rejects(sessions.handle({ code: randomUUID() }), NeixConnectFailure);
    grant.fullCabinetGranted = false;
    // A changed scope invalidates the old login even if its own subscription remains.
    state.binding.scopeVersion = 2;
    await assert.rejects(sessions.handle(token), ForbiddenException);
    state.binding.subscriptionRefs = [second];
    await assert.rejects(sessions.handle(token), ForbiddenException);
    grant.subscriptionRef = second;
    await assert.rejects(sessions.handle({ code: randomUUID() }), ForbiddenException);
    grant.scopeVersion = 2;
    const kept = await sessions.handle({ code: randomUUID() });
    assert.ok('session' in kept);
    const events = new NeixConnectEvents(db, client, { project, reminders: true, leadHours: 72, webhookSecret: '' });
    await events.apply({ deliveryId: randomUUID(), occurredAt: new Date().toISOString(), type: 'binding.revoked',
      bindingId: 'isolated', generation: 1, scopeVersion: 2, subscriberRef: String(grant.subscriberRef), status: 'revoked' });
    await assert.rejects(sessions.handle({ session: kept.session }), /Unauthorized/);
  });

  it('keeps independent series for equal deadlines and cancels only the changed period', async () => {
    const localProject = randomUUID();
    const scenario = setup(localProject);
    const service = new NeixConnectService(db, scenario.client, localProject, policy);
    const deadline = new Date(Date.now() + 86400000);
    await db.subscription.updateMany({ where: { id: { in: [a, b] } }, data: { expiresAt: deadline } });
    try {
      await service.handle(scenario.approve);
      scenario.state.attempt = scenario.activated;
      await service.handle(scenario.inspect);
      const sent: Record<string, unknown>[] = [];
      const live = new NeixConnectAttemptClient(async (req) => {
        if (req.method === 'GET') return { status: 200, body: scenario.state.binding };
        const event = req.body!;
        sent.push(event);
        return { status: 202, body: { eventId: event.eventId, revision: event.revision, result: 'accepted' } };
      });
      const events = new NeixConnectEvents(db, live, { project: localProject, reminders: true, leadHours: 72, webhookSecret: '' });
      await events.reminders(userId);
      assert.equal(sent.length, 2);
      assert.notEqual(sent[0].subscriptionRef, sent[1].subscriptionRef);
      assert.deepEqual(sent.map((s) => s.revision), [1, 1]);
      await events.reminders(userId);
      assert.equal(sent.length, 2);
      await db.subscription.update({ where: { id: a }, data: { expiresAt: new Date(deadline.getTime() + 86400000 * 10) } });
      await events.reminders(userId);
      assert.equal(sent.length, 3);
      assert.equal(sent[2].operation, 'cancel');
      assert.equal(sent[2].revision, 2);
      const first = await db.neixConnectAlias.findFirstOrThrow({ where: { project: localProject, subscriptionId: a } });
      assert.equal(sent[2].subscriptionRef, first.ref);
      assert.equal(sent[2].periodRef, sent.find((x) => x.subscriptionRef === first.ref)?.periodRef);
      // A late local read for B must not be sent under the remaining permission for A.
      const removed = await db.neixConnectEvent.findFirstOrThrow({
        where: { project: localProject, operation: 'upsert', subscriptionRef: { not: first.ref } },
      });
      await db.userNotificationEvent.update({ where: { id: removed.notificationId! }, data: { readAt: new Date() } });
      scenario.state.binding.scopeVersion = 2;
      scenario.state.binding.subscriptionRefs = [first.ref];
      await events.flush(userId);
      assert.equal(sent.length, 3);
    } finally {
      await db.subscription.updateMany({ where: { id: { in: [a, b] } }, data: { expiresAt: null } });
    }
  });

  it('operator opt-in, per-project lease across replicas, cursor recovery, retention and disable', async () => {
    const key = randomUUID();
    const scenario = setup(key);
    const controls = new ConnectOperator(db, key);
    const first = await controls.snapshot();
    assert.ok(first.configured && !first.settings.enabled);
    let polls = 0;
    const client = new NeixConnectAttemptClient(async (req) => {
      if (req.permission === 'changes:read') {
        polls++;
        return { status: 200, body: { items: [], nextCursor: 'cursor_1', hasMore: false } };
      }
      return scenario.client.transport(req);
    });
    const events = new NeixConnectEvents(db, client, { project: key, webhookSecret: '', reminders: false, leadHours: 72 });
    const worker = () => new NeixConnectScheduler(controls, client, scenario.service, events);
    const x = worker(), y = worker();
    try {
      await x.tick();
      assert.equal(polls, 0);
      await assert.rejects(controls.save({ ...first.settings, intervalSeconds: 1 }), BadRequestException);
      await assert.rejects(controls.save({ ...first.settings, supportUrl: 'http://example.test' }), BadRequestException);
      const opts = { ...first.settings, enabled: true, reminders: true };
      await controls.save(opts);
      await assert.rejects(controls.save(opts), ConflictException);
      await scenario.service.handle(scenario.approve);
      scenario.state.attempt = scenario.activated;
      await db.neixConnectDelivery.createMany({ data: [
        { project: key, deliveryId: 'old', receivedAt: new Date(0) }, { project: key, deliveryId: 'new' },
      ] });
      markSchedulerLeaseLost();
      try {
        await x.tick();
        assert.equal(polls, 0);
      } finally {
        markSchedulerLeaseHeld();
      }
      const run = x.tick();
      assert.equal(run, x.tick());
      await Promise.all([run, y.tick()]);
      assert.equal(polls, 1);
      const latest = await controls.current();
      assert.ok(latest.lastRunAt && !latest.lastFailed && !latest.leaseUntil);
      assert.equal(await db.neixConnectDelivery.count({ where: { project: key } }), 1);
      const linked = await db.neixConnectConsent.findFirstOrThrow({ where: { project: key } });
      assert.equal(linked.bindingId, 'native');
      await db.neixConnectSession.create({ data: { project: key, attemptId: linked.attemptId, tokenHash: randomUUID(),
        subscriptionRef: linked.subscriptionRefs[0], expiresAt: new Date(future()), action: 'renew' } });
      await controls.save({ ...opts, enabled: false, revision: latest.revision });
      await x.tick();
      assert.equal(polls, 1);
      assert.equal(await db.neixConnectSession.count({ where: { project: key } }), 0);
      await assert.rejects(controls.requireEnabled());
    } finally {
      await Promise.all([x.onModuleDestroy(), y.onModuleDestroy()]);
      await db.neixConnectDelivery.deleteMany({ where: { project: key } });
      await db.neixConnectCursor.deleteMany({ where: { project: key } });
      await db.neixConnectSettings.deleteMany({ where: { project: key } });
    }
  });

  it('closes the live session first and retries a missed remote disconnect for the same generation', async () => {
    const key = randomUUID();
    const scenario = setup(key);
    const controls = new ConnectOperator(db, key);
    const first = await controls.snapshot();
    assert.ok(first.configured);
    await controls.save({ ...first.settings, enabled: true });
    await scenario.service.handle(scenario.approve);
    scenario.state.attempt = scenario.activated;
    await scenario.service.handle(scenario.inspect);
    let attempts = 0;
    let offline = false;
    const client = new NeixConnectAttemptClient(async (req) => {
      if (req.permission === 'sso:consume') return { status: 200, body: {
        bindingId: 'native', generation: 1, scopeVersion: 1, subscriberRef: scenario.state.binding.subscriberRef,
        subscriptionRef: (scenario.state.binding.subscriptionRefs as string[])[0], consumedAt: new Date().toISOString(),
        fullCabinetGranted: false, action: { kind: 'cabinet' },
      } };
      if (req.permission === 'changes:read') return { status: 200, body: { items: [], hasMore: false, nextCursor: 'c1' } };
      if (offline && req.permission === 'bindings:read') throw new NeixConnectFailure(503, 'unavailable');
      if (req.path.endsWith('/revoke')) {
        assert.deepEqual(req.body, { generation: 1 });
        if (++attempts === 1) throw new NeixConnectFailure(503, 'unavailable');
        return { status: 200, body: { generation: 1, bindingId: 'native', status: 'revoked', revokedAt: new Date().toISOString() } };
      }
      return scenario.client.transport(req);
    });
    const sessions = new NeixConnectSessions(db, client, key, controls);
    const events = new NeixConnectEvents(db, client, { project: key, webhookSecret: '', reminders: false, leadHours: 72 });
    const worker = new NeixConnectScheduler(controls, client, scenario.service, events);
    try {
      const issued = await sessions.handle({ code: randomUUID() });
      assert.ok('session' in issued);
      const token = { session: issued.session };
      await assert.rejects(sessions.handle({ ...token, command: { kind: 'quote', days: 30, gateway: 'PLATEGA' } }), ForbiddenException);
      offline = true;
      await assert.rejects(sessions.handle(token), NeixConnectFailure);
      assert.deepEqual(await sessions.handle({ ...token, command: { kind: 'disconnect' } }), { closed: true, pending: true });
      await assert.rejects(sessions.handle(token), /Unauthorized/);
      assert.equal(attempts, 1);
      offline = false;
      await worker.tick();
      assert.equal(attempts, 2);
      assert.equal(await db.neixConnectConsent.count({ where: { project: key, revokePending: true } }), 0);
    } finally {
      await worker.onModuleDestroy();
      await db.neixConnectCursor.deleteMany({ where: { project: key } });
      await db.neixConnectSettings.deleteMany({ where: { project: key } });
    }
  });

  it('will not adopt unknown activations or grant a subscription transferred after inspection', async () => {
    const { inspect, approve, state, activated, service } = setup();
    await service.handle(inspect);
    await db.subscription.update({ where: { id: b }, data: { userId: other } });
    try {
      await assert.rejects(service.handle(approve), ForbiddenException);
      state.attempt = activated;
      await assert.rejects(service.handle(inspect), ConflictException);
      assert.equal(state.confirms + state.reads, 0);
    } finally {
      await db.subscription.update({ where: { id: b }, data: { userId } });
    }
  });
});
