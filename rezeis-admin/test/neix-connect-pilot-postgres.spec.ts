import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { removeDurableFixtures } from './helpers/durable-rows-cleanup';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AddOnEntitlementService } from '../src/modules/add-on-entitlements/services/add-on-entitlement.service';
import { EffectiveProjectionService } from '../src/modules/add-on-entitlements/services/effective-projection.service';
import { EntitlementCutoverService } from '../src/modules/add-on-entitlements/services/entitlement-cutover.service';
import { SubscriptionTermService } from '../src/modules/add-on-entitlements/services/subscription-term.service';
import { PaymentGatewayRegistryService } from '../src/modules/payments/services/payment-gateway-registry.service';
import { PaymentReconciliationService } from '../src/modules/payments/services/payment-reconciliation.service';
import { PaymentSubscriptionMutationService } from '../src/modules/payments/services/payment-subscription-mutation.service';
import { PaymentWebhookInboxService } from '../src/modules/payments/services/payment-webhook-inbox.service';
import { PaymentsRenewalCheckoutService } from '../src/modules/payments/services/payments-renewal-checkout.service';
import { PlanCatalogService } from '../src/modules/plans/services/plan-catalog.service';
import { PricingService } from '../src/modules/plans/services/pricing.service';
import { SubscriptionQuoteService } from '../src/modules/subscriptions/services/subscription-quote.service';
import { SubscriptionRenewalService } from '../src/modules/subscriptions/services/subscription-renewal.service';
import { NeixConnectAttemptClient, type NeixBinding, type NeixConfirmation } from '../src/modules/reiwa-peers/neix-connect-attempt';
import { NeixConnectEvents } from '../src/modules/reiwa-peers/neix-connect-events';
import { ConnectOperator } from '../src/modules/reiwa-peers/neix-connect-operator';
import { ConnectRenewal } from '../src/modules/reiwa-peers/neix-connect-renewal';
import { NeixConnectSessions } from '../src/modules/reiwa-peers/neix-connect-sessions';
import { NeixConnectService } from '../src/modules/reiwa-peers/neix-connect.service';

const day = 86400000;
const url = process.env.TEST_DATABASE_URL;
const issuer = 'https://api.example.test';
const checkoutUrl = 'https://pay.example.test/fixture';

function payments(db: PrismaService) {
  const events = { info() {}, warn() {}, error() {}, emit() {} } as never;
  const terms = new SubscriptionTermService();
  const projection = new EffectiveProjectionService();
  const fulfil = new PaymentSubscriptionMutationService(db, events, new AddOnEntitlementService(),
    projection, terms, {} as never, new EntitlementCutoverService(db, terms, projection));
  const pricing = new PricingService();
  const catalog = new PlanCatalogService(db, pricing, {
    loadConfig: async () => ({ enabled: false, percent: 0, defaultCurrency: 'RUB' }),
  } as never);
  const renewal = new SubscriptionRenewalService(db, new SubscriptionQuoteService(db, catalog, pricing));
  const inbox = new PaymentWebhookInboxService(db);
  const queue = { enqueue: async () => undefined } as never;
  const reconciliation = new PaymentReconciliationService(db, inbox, fulfil, {} as never,
    { processPartnerEarning: async () => undefined } as never,
    { qualifyReferralAfterPurchase: async () => null } as never, queue, events,
    { enqueueRegisterIncome: async () => undefined } as never,
    { recordFirstPurchase: async () => undefined } as never, {} as never,
    { verifyCompletion: async () => ({ outcome: 'CONFIRMED' }) } as never,
    { creditForTransactionBestEffort: async () => null } as never,
    { create: async () => undefined } as never);
  let requests = 0;
  const checkout = new PaymentsRenewalCheckoutService(db, renewal, {
    async createCheckout(input: Record<string, unknown>) {
      assert.equal(input.savePaymentMethodConsent, false);
      assert.equal(input.paymentMethodId, null);
      requests++;
      return { gatewayId: randomUUID(), checkoutUrl, gatewayData: {}, providerMode: 'REDIRECT', providerStatus: 'PENDING' };
    },
  } as never, fulfil, queue, { getInternalPlatformPolicy: async () => ({ accessMode: 'OPEN' }) } as never,
  { evaluate: () => null } as never, {} as never, reconciliation, { recordCheckout: async () => undefined } as never, events);
  const registry = new PaymentGatewayRegistryService(db, { domain: 'https://panel.example.test' } as never);
  return { renewal: new ConnectRenewal(registry, renewal, checkout), inbox, reconciliation, requests: () => requests };
}

// No network. A project with two real database accounts, independent binding attempts and identical deadlines.
test('Connect pilot: two accounts, receipts, one paid renewal, duplicate webhook, scoped cancellation and revoke',
  { skip: !url }, async (t) => {
    process.env.DATABASE_URL = url;
    const db = new PrismaService();
    t.after(() => db.$disconnect());
    const project = randomUUID();
    const users = [randomUUID(), randomUUID()];
    const planId = randomUUID();
    const expiresAt = new Date(Date.now() + day);
    const gateway = await db.paymentGateway.findUnique({ where: { type: 'PLATEGA' } });
    const providerEventId = randomUUID();
    const cancellationId = randomUUID();
    try {
      const fixture = { currency: 'RUB', isActive: true, settings: { merchantId: 'fixture', secret: 'fixture' } } as const;
      await db.paymentGateway.upsert({ where: { type: 'PLATEGA' }, create: { type: 'PLATEGA', ...fixture }, update: fixture });
      const plan = { id: planId, name: 'Pilot', trafficLimit: 100, deviceLimit: 3,
        internalSquads: [], trafficLimitStrategy: 'NO_RESET' as const };
      await db.plan.create({ data: { ...plan, orderIndex: 918401,
        durations: { create: [{ days: 30, prices: { create: [{ currency: 'RUB', price: '299' }] } }] } } });
      await db.user.createMany({ data: users.map((id) => ({ id })) });
      const subs = await Promise.all(users.map((userId) => db.subscription.create({
        data: { userId, planSnapshot: { ...plan, selectedDurationDays: 30 }, expiresAt, deviceLimit: 3,
          trafficLimit: 100, startedAt: new Date(Date.now() - 29 * day) },
      })));
      const controls = new ConnectOperator(db, project);
      const initial = await controls.snapshot();
      assert.ok(initial.configured);
      await controls.save({ ...initial.settings, enabled: true, renewals: true, reminders: true });
      const bindings = new Map<string, NeixBinding>();
      const attempts = new Map<string, string>();
      const codes = new Map<string, NeixBinding>();
      const out: Record<string, unknown>[] = [];
      const receipts: string[] = [];
      const client = new NeixConnectAttemptClient(async (req) => {
        const path = req.path.split('/');
        const ok = (body: unknown) => ({ status: 200, body });
        switch (req.permission) {
          case 'bindings:attempts:read': {
            const attemptId = String(req.body?.attemptId);
            const bindingId = attempts.get(attemptId);
            return ok(bindingId ? { attemptId, bindingId, generation: 1, status: 'activated' } :
              { attemptId, status: 'pending', comparisonCode: '122334', expiresAt: expiresAt.toISOString() });
          }
          case 'bindings:write': {
            if (path[path.length - 1] === 'revoke') {
              const bindingId = path[path.length - 2];
              bindings.get(bindingId)!.status = 'revoked';
              return ok({ bindingId, generation: 1, status: 'revoked', revokedAt: new Date().toISOString() });
            }
            const { attemptId, ...scope } = req.body as NeixConfirmation;
            const bindingId = randomUUID();
            attempts.set(attemptId, bindingId);
            bindings.set(bindingId, { ...scope, bindingId, generation: 1, scopeVersion: 1, status: 'active' });
            return ok({ issuer, state: randomUUID(), code: randomUUID(), codeExpiresIn: 60,
              redirectUri: 'http://127.0.0.1:49100/connect/return', expiresAt: new Date(Date.now() + 50000).toISOString() });
          }
          case 'bindings:read': return ok(bindings.get(path[path.length - 1]));
          case 'sso:consume': {
            const code = String(req.body?.code);
            const binding = codes.get(code);
            assert.ok(binding && codes.delete(code));
            return ok({ bindingId: binding.bindingId, generation: 1, scopeVersion: 1, subscriberRef: binding.subscriberRef,
              subscriptionRef: binding.subscriptionRefs[0], consumedAt: new Date().toISOString(),
              fullCabinetGranted: false, action: { kind: 'renew' } });
          }
          case 'events:write':
            out.push(req.body!);
            return { status: 202, body: { eventId: req.body!.eventId, revision: req.body!.revision, result: 'accepted' } };
          case 'receipts:write':
            receipts.push(path[path.length - 2]);
            return ok({ eventId: path[path.length - 2], readAt: req.body!.readAt, changed: true });
          default: throw new Error('Unexpected Connect operation');
        }
      });
      const provider = payments(db);
      const service = new NeixConnectService(db, client, project, { issuer, httpsRedirects: [], loopbackPath: '/connect/return' });
      const sessions = new NeixConnectSessions(db, client, project, controls, provider.renewal);
      const events = new NeixConnectEvents(db, client, { project, reminders: true, leadHours: 72, webhookSecret: '' });
      async function login(binding: NeixBinding) {
        const code = randomUUID();
        codes.set(code, binding);
        const result = await sessions.handle({ code });
        assert.ok('session' in result);
        return { session: result.session };
      }
      async function link(i: number) {
        const attemptId = randomUUID();
        const context = { attemptId, sessionRef: String(i).repeat(64), userId: users[i] };
        const selection = { ...context, action: 'confirm', comparisonCode: '122334', approved: true };
        const inspect = { ...context, action: 'inspect' };
        const choices = await service.handle(inspect);
        assert.ok(choices.status === 'pending');
        assert.deepEqual(choices.subscriptions.map((s) => s.id), [subs[i].id]);
        await assert.rejects(service.handle({ ...selection, subscriptionIds: [subs[1-i].id] }), ForbiddenException);
        await service.handle({ ...selection, subscriptionIds: [subs[i].id] });
        const binding = bindings.get(attempts.get(attemptId)!)!;
        // First login recovers activation before either a webhook or another browser poll.
        const token = await login(binding);
        await events.reminders(users[i]);
        const event = await db.neixConnectEvent.findFirstOrThrow({ where: { project, userId: users[i] } });
        return { binding, token, event };
      }
      const a = await link(0);
      const b = await link(1);
      assert.notEqual(a.binding.subscriberRef, b.binding.subscriberRef);
      assert.notEqual(a.event.subscriptionRef, b.event.subscriptionRef);
      await assert.rejects(login({ ...a.binding, subscriptionRefs: b.binding.subscriptionRefs }), ForbiddenException);
      const change = { type: 'event.read' as const, occurredAt: new Date().toISOString(), deliveryId: randomUUID(),
        eventId: a.event.eventId, subscriberRef: a.event.subscriberRef, subscriptionRef: a.event.subscriptionRef,
        bindingId: a.binding.bindingId, generation: 1, scopeVersion: 1 };
      await events.apply({ ...change, deliveryId: randomUUID(), eventId: b.event.eventId });
      const notice = (id: string) => db.userNotificationEvent.findUniqueOrThrow({ where: { id } });
      assert.equal((await notice(b.event.notificationId!)).readAt, null);
      assert.equal(await events.apply(change), true);
      assert.equal(await events.apply(change), false);
      assert.ok((await notice(a.event.notificationId!)).readAt);
      await db.userNotificationEvent.update({ where: { id: b.event.notificationId! }, data: { readAt: new Date() } });
      await events.flush(users[0]);
      await events.flush(users[1]);
      await events.flush(users[1]);
      assert.deepEqual(receipts, [b.event.eventId]);
      const choice = { kind: 'quote', days: 30, gateway: 'PLATEGA' };
      const quoted = await sessions.handle({ ...a.token, command: choice });
      assert.ok('quote' in quoted && quoted.quote);
      const { amount, currency } = quoted.quote;
      assert.equal(Number(amount), 299);
      const command = { ...choice, kind: 'checkout', planId, amount, currency };
      await assert.rejects(sessions.handle({ ...a.token, command: { ...command, amount: '1' } }), ConflictException);
      assert.equal(provider.requests(), 0);
      const checkout = () => sessions.handle({ ...a.token, command });
      assert.deepEqual(await checkout(), { checkoutUrl });
      assert.deepEqual(await checkout(), { checkoutUrl });
      assert.equal(provider.requests(), 1);
      const invoices = await db.transaction.findMany({ where: { userId: { in: users } }, include: { items: true } });
      assert.equal(invoices.length, 1);
      const [invoice] = invoices;
      assert.equal(invoice.status, 'PENDING');
      assert.equal(invoice.userId, users[0]);
      assert.deepEqual(invoice.items.map((i) => i.subscriptionId), [subs[0].id]);
      await events.reminders(users[0]);
      assert.equal(out.length, 2);
      const envelope = { gatewayType: 'PLATEGA' as const, paymentId: invoice.paymentId, providerEventId,
        eventStatus: 'CONFIRMED', payloadHash: 'a'.repeat(64), receivedAt: new Date().toISOString(),
        rawPayload: { status: 'CONFIRMED', amount: 299, currency: 'RUB' } };
      const received = await provider.inbox.recordReceived({ envelope });
      assert.equal(received.duplicate, false);
      await provider.reconciliation.reconcileWebhookEvent(received.event.id);
      assert.equal((await provider.inbox.recordReceived({ envelope })).duplicate, true);
      await provider.reconciliation.reconcileWebhookEvent(received.event.id);
      const paid = await db.transaction.findUniqueOrThrow({ where: { id: invoice.id } });
      assert.ok(paid.fulfilledAt && paid.status === 'COMPLETED');
      const deadline = async (id: string) => (await db.subscription.findUniqueOrThrow({ where: { id } })).expiresAt;
      assert.deepEqual(await deadline(subs[0].id), new Date(expiresAt.getTime() + 30 * day));
      assert.deepEqual(await deadline(subs[1].id), expiresAt);
      await assert.rejects(checkout(), ConflictException);
      await events.reminders(users[0]);
      await events.reminders(users[0]);
      await events.reminders(users[1]);
      assert.deepEqual(out.map((o) => o.operation), ['upsert', 'upsert', 'cancel']);
      assert.equal(out[2].periodRef, a.event.periodRef);
      assert.equal(out[2].subscriptionRef, a.event.subscriptionRef);
      assert.deepEqual(await sessions.handle({ ...a.token, command: { kind: 'disconnect' } }), { closed: true });
      await assert.rejects(sessions.handle(a.token), /Unauthorized/);
      assert.equal(a.binding.status, 'revoked');
      assert.equal(b.binding.status, 'active');
      const second = await sessions.handle(b.token);
      assert.ok('expiresAt' in second && second.expiresAt === expiresAt.toISOString());
      // The second account can still check out. A declined invoice never cancels its reminder.
      const estimate = await sessions.handle({ ...b.token, command: choice });
      assert.ok('quote' in estimate && estimate.quote);
      assert.equal(estimate.quote.amount, amount);
      assert.deepEqual(await sessions.handle({ ...b.token, command }), { checkoutUrl });
      const pending = await db.transaction.findFirstOrThrow({ where: { userId: users[1], status: 'PENDING' } });
      const declined = await provider.inbox.recordReceived({ envelope: {
        ...envelope, paymentId: pending.paymentId, providerEventId: cancellationId,
        eventStatus: 'CANCELED', rawPayload: { status: 'CANCELED' },
      } });
      await provider.reconciliation.reconcileWebhookEvent(declined.event.id);
      const canceled = await db.transaction.findUniqueOrThrow({ where: { id: pending.id } });
      assert.equal(canceled.status, 'CANCELED');
      assert.equal(canceled.fulfilledAt, null);
      await assert.rejects(sessions.handle({ ...b.token, command }), ConflictException);
      assert.equal(provider.requests(), 2);
      assert.deepEqual(await deadline(subs[1].id), expiresAt);
      await events.reminders(users[1]);
      assert.equal(out.length, 3);
    } finally {
      await db.paymentWebhookEvent.deleteMany({ where: { providerEventId: { in: [providerEventId, cancellationId] } } });
      await removeDurableFixtures(db, users);
      await db.plan.deleteMany({ where: { id: planId } });
      await db.neixConnectDelivery.deleteMany({ where: { project } });
      await db.neixConnectSettings.deleteMany({ where: { project } });
      if (gateway) {
        const { currency, settings, isActive } = gateway;
        await db.paymentGateway.update({ where: { id: gateway.id }, data: { currency, isActive, settings: settings ?? Prisma.JsonNull } });
      } else await db.paymentGateway.deleteMany({ where: { type: 'PLATEGA' } });
    }
  });
