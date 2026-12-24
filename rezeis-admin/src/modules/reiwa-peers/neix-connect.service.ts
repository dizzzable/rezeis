import { BadRequestException, ConflictException, ForbiddenException, GoneException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';

import {
  attemptIdSchema, type NeixCallbackPolicy, type NeixConnectAttemptClient, type NeixConfirmation,
} from './neix-connect-attempt';

const id = z.string().min(1).max(128);
const context = z.strictObject({
  userId: id, sessionRef: z.string().regex(/^[a-f0-9]{64}$/), attemptId: attemptIdSchema,
});
const action = z.discriminatedUnion('action', [
  context.extend({ action: z.literal('inspect') }),
  context.extend({
    action: z.literal('confirm'),
    comparisonCode: z.string().regex(/^[0-9]{6}$/),
    approved: z.literal(true),
    subscriptionIds: z.array(id).min(1).max(100).refine((ids) => ids.length === new Set(ids).size),
  }),
]);
type Request = z.infer<typeof action>;
type Db = Pick<Prisma.TransactionClient, 'user' | 'subscription' | 'neixConnectAlias' | 'neixConnectConsent'>;
const withinConsent = (live: string[], approved: string[]) => live.every((item) => approved.includes(item));

export async function assertConnectAccount(db: Db, userId: string) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { isBlocked: true, webAccount: { select: { requiresPasswordChange: true } } },
  });
  if (!user || user.isBlocked || user.webAccount?.requiresPasswordChange) throw new ForbiddenException();
}

async function subscriptions(db: Db, userId: string, ids?: string[]) {
  const rows = await db.subscription.findMany({
    where: {
      userId, status: 'ACTIVE', OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      ...(ids ? { id: { in: ids } } : {}),
    },
    select: { id: true, planSnapshot: true, expiresAt: true },
    orderBy: { id: 'asc' },
  });
  if (ids && rows.length !== ids.length) throw new ForbiddenException();
  return rows.map(({ id, planSnapshot, expiresAt }) => {
    const plan = z.object({ name: z.string() }).safeParse(planSnapshot);
    return { id, name: plan.success ? plan.data.name.slice(0, 100) : '', expiresAt: expiresAt?.toISOString() ?? null };
  });
}

/** Native-start only. No account login, intent adoption or issuance of Connect credentials here. */
export class NeixConnectService {
  constructor(
    private readonly db: PrismaClient,
    private readonly client: NeixConnectAttemptClient,
    private readonly project: string,
    private readonly policy: NeixCallbackPolicy,
  ) {
    if (!project.trim()) throw new Error('Missing NEIX project');
  }

  async handle(raw: unknown) {
    const parsed = action.safeParse(raw);
    if (!parsed.success) throw new BadRequestException();
    const input = parsed.data;
    const { userId, attemptId, sessionRef } = input;
    const key = { project: this.project, attemptId };
    await assertConnectAccount(this.db, userId);
    const consent = await this.db.neixConnectConsent.findUnique({ where: { project_attemptId: key } });
    if (consent && (consent.userId !== userId || consent.sessionRef !== sessionRef)) throw new ForbiddenException();
    if (consent?.revokedAt) return { status: 'revoked' } as const;
    const attempt = await this.client.lookup(attemptId);

    if (attempt.status === 'pending') {
      if (attempt.intentId) throw new ForbiddenException();
      if (Date.parse(attempt.expiresAt) <= Date.now()) throw new GoneException();
      // A timeout may mean the server is still processing the first confirmation.
      if (consent) throw new ConflictException();
      if (input.action === 'inspect') {
        return {
          status: 'pending', comparisonCode: attempt.comparisonCode, expiresAt: attempt.expiresAt,
          installationLabel: attempt.installationLabel, subscriptions: await subscriptions(this.db, userId),
        } as const;
      }
      if (input.comparisonCode !== attempt.comparisonCode) throw new ForbiddenException();
      const confirmation = await this.reserve(input);
      if (Date.parse(attempt.expiresAt) <= Date.now()) throw new GoneException();
      const location = await this.client.confirm(confirmation, this.policy);
      return { status: 'redirect', location } as const;
    }

    if (!consent || input.action !== 'inspect') throw new ConflictException();
    if (attempt.status === 'confirmed') {
      if (Date.parse(attempt.expiresAt) <= Date.now()) throw new GoneException();
      return { status: 'confirmed' } as const;
    }
    if (attempt.status === 'revoked') {
      await this.db.neixConnectConsent.updateMany({
        where: { ...key, userId, sessionRef, revokedAt: null }, data: { revokedAt: new Date(attempt.revokedAt) },
      });
      return { status: 'revoked' } as const;
    }

    // Recovery works without a webhook, even after restart. Never accept a cached active verdict.
    const binding = await this.client.activeBinding(attempt);
    if (binding.subscriberRef !== consent.subscriberRef ||
        !withinConsent(binding.subscriptionRefs, consent.subscriptionRefs) || !withinConsent(binding.grants, consent.grants)) {
      throw new ForbiddenException();
    }
    await assertConnectAccount(this.db, userId);
    const subscriptionIds = binding.subscriptionRefs.map((r) => consent.subscriptionIds[consent.subscriptionRefs.indexOf(r)]);
    if (subscriptionIds.some((id) => !id)) throw new ForbiddenException();
    await subscriptions(this.db, userId, subscriptionIds);
    const { bindingId, generation, scopeVersion } = binding;
    const updated = await this.db.neixConnectConsent.updateMany({
      where: {
        ...key, userId, sessionRef, revokedAt: null,
        OR: [{ bindingId: null }, { bindingId, generation, scopeVersion: { lte: scopeVersion } }],
      },
      data: { bindingId, generation, scopeVersion, subscriptionIds,
        subscriptionRefs: binding.subscriptionRefs, grants: binding.grants },
    });
    if (updated.count !== 1) throw new ConflictException();
    return { status: 'active' } as const;
  }

  private reserve(input: Extract<Request, { action: 'confirm' }>): Promise<NeixConfirmation> {
    const { userId, subscriptionIds, attemptId, sessionRef } = input;
    const project = this.project;
    return this.db.$transaction(async (tx) => {
      await assertConnectAccount(tx, userId);
      await subscriptions(tx, userId, subscriptionIds);
      // Stable per account and project. A transferred subscription gets a new alias.
      const ids = ['', ...subscriptionIds].sort();
      await tx.neixConnectAlias.createMany({
        data: ids.map((subscriptionId) => ({ project, userId, subscriptionId })), skipDuplicates: true,
      });
      const aliases = await tx.neixConnectAlias.findMany({ where: { project, userId, subscriptionId: { in: ids } } });
      const refs = new Map(aliases.map((row) => [row.subscriptionId, row.ref]));
      const lookup = (id: string) => {
        const ref = refs.get(id);
        if (!ref) throw new ConflictException();
        return ref;
      };
      const confirmation: NeixConfirmation = {
        attemptId, subscriberRef: lookup(''), subscriptionRefs: subscriptionIds.map(lookup),
        grants: ['inbox', 'renew', 'cabinet'],
      };
      const claim = await tx.neixConnectConsent.createMany({
        data: [{ ...confirmation, project, userId, sessionRef, subscriptionIds }], skipDuplicates: true,
      });
      if (claim.count !== 1) throw new ConflictException();
      return confirmation;
    });
  }
}
