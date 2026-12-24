import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { NeixConnectConsent, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { NeixConnectFailure, attemptIdSchema, dateTime, generation, ref, readResponse, type NeixConnectAttemptClient } from './neix-connect-attempt';
import { operation, type ConnectRenewal } from './neix-connect-renewal';
import type { ConnectOperator } from './neix-connect-operator';
import { assertConnectAccount } from './neix-connect.service';

const exchange = z.strictObject({
  bindingId: ref, generation, scopeVersion: generation, subscriberRef: ref, subscriptionRef: ref,
  action: z.strictObject({ kind: z.enum(['renew', 'cabinet']) }),
  // Native consent currently grants neither tickets nor full account access.
  fullCabinetGranted: z.literal(false), consumedAt: dateTime,
});
const form = z.union([
  z.strictObject({ code: attemptIdSchema }),
  z.strictObject({ session: z.string().regex(/^[A-Za-z0-9_-]{43}$/), command: operation.optional() }),
]);
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');
const ttl = 300;

export class NeixConnectSessions {
  constructor(private readonly db: PrismaClient, private readonly client: NeixConnectAttemptClient,
    private readonly project: string, private readonly operator?: ConnectOperator,
    private readonly renewal?: ConnectRenewal) {}

  async handle(raw: unknown) {
    const input = form.safeParse(raw);
    if (!input.success) throw new BadRequestException();
    const project = this.project;
    const settings = await this.operator?.requireEnabled();
    if ('code' in input.data) {
      // Redeem once. Never retry a lost response and never turn the result into a WebSession.
      const response = await this.client.transport({
        method: 'POST', path: '/sdk/v1/connect/sso/consume', cache: 'no-store',
        permission: 'sso:consume', body: { code: input.data.code },
      });
      const grant = readResponse(response, (raw) => exchange.safeParse(raw));
      let recovered = false;
      let consent = await this.db.neixConnectConsent.findFirst({
        where: { project, bindingId: grant.bindingId, generation: grant.generation,
          subscriberRef: grant.subscriberRef, revokedAt: null, subscriptionRefs: { has: grant.subscriptionRef } },
        orderBy: { createdAt: 'desc' },
      });
      // Activation and the first login may precede the webhook and the browser's status refresh.
      if (!consent) {
        const attempts = await this.db.neixConnectConsent.findMany({
          where: { project, bindingId: null, revokedAt: null, subscriberRef: grant.subscriberRef,
            subscriptionRefs: { has: grant.subscriptionRef } }, orderBy: { createdAt: 'desc' }, take: 5,
        });
        for (const pending of attempts) {
          const attempt = await this.client.lookup(pending.attemptId).catch((error: unknown) => {
            if (error instanceof NeixConnectFailure && [404, 410].includes(error.status)) return null;
            throw error;
          });
          if (attempt?.status !== 'activated' || attempt.bindingId !== grant.bindingId ||
              attempt.generation !== grant.generation) continue;
          const provisional = { ...pending, bindingId: attempt.bindingId, generation: BigInt(attempt.generation),
            scopeVersion: BigInt(grant.scopeVersion) };
          await this.check(provisional, grant.subscriptionRef, grant.action.kind, grant.scopeVersion, true);
          recovered = true;
          consent = provisional;
          break;
        }
      }
      if (!consent) throw new ForbiddenException();
      if (!recovered) await this.check(consent, grant.subscriptionRef, grant.action.kind, grant.scopeVersion);
      const session = randomBytes(32).toString('base64url');
      const now = Date.now();
      await this.db.neixConnectSession.deleteMany({ where: { project, expiresAt: { lte: new Date(now) } } });
      const attemptId = consent.attemptId;
      await this.db.$transaction(async (tx) => {
        // Serialize issuance with the operator switch and revocation. A late response cannot restore access.
        if (settings) {
          const enabled = await tx.$queryRaw<Array<{ project: string }>>`
            SELECT project FROM neix_connect_settings WHERE project = ${project} AND enabled
              AND revision = ${settings.revision} FOR SHARE`;
          if (!enabled.length) throw new ForbiddenException();
        }
        const active = await tx.$queryRaw<Array<{ project: string }>>`
          SELECT project FROM neix_connect_consents WHERE project = ${project} AND attempt_id = ${attemptId}
            AND revoked_at IS NULL AND binding_id = ${grant.bindingId} AND generation = ${BigInt(grant.generation)}
            AND scope_version = ${BigInt(grant.scopeVersion)} FOR SHARE`;
        if (!active.length) throw new ForbiddenException();
        await tx.neixConnectSession.create({ data: {
          tokenHash: fingerprint(session), project, attemptId, subscriptionRef: grant.subscriptionRef,
          action: grant.action.kind, scopeVersion: grant.scopeVersion, expiresAt: new Date(now + ttl * 1000),
        } });
      });
      return { session, expiresIn: ttl };
    }
    const tokenHash = fingerprint(input.data.session);
    const command = input.data.command;
    if (command?.kind === 'logout') {
      await this.db.neixConnectSession.deleteMany({ where: { project, tokenHash } });
      return { closed: true };
    }
    const row = await this.db.neixConnectSession.findUnique({ where: { tokenHash }, include: { consent: true } });
    if (!row || row.project !== project || row.expiresAt.getTime() <= Date.now()) throw new UnauthorizedException();
    // Revocation only removes authority. A provider outage must not prevent local closure.
    if (command?.kind === 'disconnect') {
      const { bindingId, generation, subscriberRef } = row.consent;
      if (!bindingId || generation === null || row.consent.revokedAt) throw new ForbiddenException();
      const where = { project, bindingId, generation, subscriberRef };
      await this.db.$transaction(async (tx) => {
        const revoked = await tx.neixConnectConsent.updateMany({
          where: { ...where, revokedAt: null, sessions: { some: { tokenHash, expiresAt: { gt: new Date() } } } },
          data: { revokedAt: new Date(), revokePending: true },
        });
        if (!revoked.count) throw new UnauthorizedException();
        await tx.neixConnectSession.deleteMany({ where: { project, consent: where } });
      });
      try {
        await this.client.revoke(bindingId, Number(generation));
        await this.db.neixConnectConsent.updateMany({ where, data: { revokePending: false } });
      } catch {
        // Local access is already closed. The project worker retries the same generation.
        return { closed: true, pending: true };
      }
      return { closed: true };
    }
    const sub = await this.check(row.consent, row.subscriptionRef, row.action, Number(row.scopeVersion));
    if (row.expiresAt.getTime() <= Date.now()) throw new UnauthorizedException();
    const overview = { action: row.action, expiresAt: sub.expiresAt?.toISOString() ?? null };
    if (!settings && !command) return overview;
    const canRenew = row.action === 'renew' && settings?.renewals && this.renewal;
    if (command) {
      if (!canRenew || !this.renewal) throw new ForbiddenException();
      return this.renewal.run(row.consent.userId, sub.id, tokenHash, command, row.expiresAt.getTime());
    }
    const plan = z.object({ name: z.string() }).safeParse(sub.planSnapshot);
    return { ...overview, planName: plan.success ? plan.data.name.slice(0, 100) : null,
      deviceLimit: sub.deviceLimit, supportUrl: settings?.supportUrl ?? null,
      renewal: canRenew ? await canRenew.options(row.consent.userId, sub.id) : null };
  }

  private async check(consent: NeixConnectConsent, subscriptionRef: string, action: string, issuedScope?: number, recovering = false) {
    if (!consent.bindingId || !consent.generation || !consent.scopeVersion || consent.revokedAt) throw new ForbiddenException();
    const live = await this.client.activeBinding({ bindingId: consent.bindingId, generation: Number(consent.generation) });
    const index = consent.subscriptionRefs.indexOf(subscriptionRef);
    if (index < 0 || !consent.subscriptionIds[index] || live.subscriberRef !== consent.subscriberRef ||
        (issuedScope !== undefined && issuedScope !== live.scopeVersion) || live.scopeVersion < consent.scopeVersion ||
        !live.subscriptionRefs.includes(subscriptionRef) || !live.grants.some((g) => g === action) ||
        live.subscriptionRefs.some((r) => !consent.subscriptionRefs.includes(r)) ||
        live.grants.some((g) => !consent.grants.includes(g))) throw new ForbiddenException();
    await assertConnectAccount(this.db, consent.userId);
    const sub = await this.db.subscription.findFirst({
      where: { userId: consent.userId, id: consent.subscriptionIds[index], status: 'ACTIVE',
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      select: { id: true, expiresAt: true, planSnapshot: true, deviceLimit: true },
    });
    if (!sub) throw new ForbiddenException();
    const touched = await this.db.neixConnectConsent.updateMany({
      where: { project: this.project, attemptId: consent.attemptId, userId: consent.userId, revokedAt: null,
        ...(recovering ? { bindingId: null } : {
          bindingId: live.bindingId, generation: live.generation, scopeVersion: { lte: live.scopeVersion },
        }) },
      data: { bindingId: live.bindingId, generation: live.generation, scopeVersion: live.scopeVersion,
        grants: live.grants, subscriptionRefs: live.subscriptionRefs,
        subscriptionIds: live.subscriptionRefs.map((r) => consent.subscriptionIds[consent.subscriptionRefs.indexOf(r)]) },
    });
    if (!touched.count) throw new ForbiddenException();
    return sub;
  }
}
