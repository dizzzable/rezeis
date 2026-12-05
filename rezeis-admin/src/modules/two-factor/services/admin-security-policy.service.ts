import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../../../common/prisma/prisma.service';

/**
 * Panel-wide admin authentication policy (`AdminSecurityPolicy`, singleton
 * row `id = 1`).
 *
 * Only one switch lives here today — `requireTwoFactor` — but the two reasons
 * it is a service rather than a bare Prisma read matter for both halves:
 *
 *   - THE READER RUNS ON EVERY ADMIN REQUEST. The interceptor that enforces the
 *     policy sits behind the JWT guard, so an uncached read would add a query to
 *     every API call of every page. A five-second cache turns that into one
 *     query per burst; the delay between flipping the switch and the panel
 *     reacting is well inside what an operator perceives as immediate.
 *   - THE WRITER MUST NOT LIE. `setTwoFactorRequired` refreshes the cache with
 *     the value it just committed, so the operator who turned the policy ON
 *     cannot have the next request served by a stale `false`.
 *
 * A database without the migration is treated as "policy off" and logged once
 * rather than thrown: this read is on the sign-in path, and a mistyped deploy
 * must not turn every admin request into a 500. The login flow itself is not
 * gated by this service (the panel has to stay reachable to enrol), so the
 * fail-open branch cannot silently grant access to somebody who already has a
 * session — it only skips an extra refusal.
 */
@Injectable()
export class AdminSecurityPolicyService {
  private readonly logger = new Logger('AdminSecurityPolicyService');

  private policyCache: { readonly value: boolean; readonly expiresAt: number } | null = null;
  private policyReadFailureLogged = false;

  /**
   * Per-admin second-factor enrolment, cached for the same five seconds as the
   * policy itself. `AdminJwtStrategy` already reads the admin row on every
   * request, but it deliberately keeps the profile shape minimal; rather than
   * widen every response with `totpEnabled` this lookup stays next to the
   * switch that needs it.
   */
  private readonly enrollmentCache = new Map<
    string,
    { readonly value: boolean; readonly expiresAt: number }
  >();

  private static readonly CACHE_TTL_MS = 5_000;

  public constructor(private readonly prismaService: PrismaService) {}

  /** True when every admin must have a second factor enrolled to use the panel. */
  public async isTwoFactorRequired(): Promise<boolean> {
    const now = Date.now();
    if (this.policyCache !== null && this.policyCache.expiresAt > now) {
      return this.policyCache.value;
    }
    try {
      const row = await this.prismaService.adminSecurityPolicy.findUnique({
        where: { id: 1 },
        select: { requireTwoFactor: true },
      });
      const value = row?.requireTwoFactor === true;
      this.policyCache = { value, expiresAt: now + AdminSecurityPolicyService.CACHE_TTL_MS };
      return value;
    } catch (error) {
      // Missing table / migration: behave as before the feature existed and say
      // so once. Never fail the request that merely asked a policy question.
      if (!this.policyReadFailureLogged) {
        this.policyReadFailureLogged = true;
        this.logger.warn(
          `Could not read the admin security policy, treating it as OFF: ${
            (error as Error).message
          }`,
        );
      }
      this.policyCache = {
        value: false,
        expiresAt: now + AdminSecurityPolicyService.CACHE_TTL_MS,
      };
      return false;
    }
  }

  /** Persists the switch and refreshes the cache with the committed value. */
  public async setTwoFactorRequired(value: boolean): Promise<boolean> {
    await this.prismaService.adminSecurityPolicy.upsert({
      where: { id: 1 },
      create: { id: 1, requireTwoFactor: value },
      update: { requireTwoFactor: value },
    });
    this.policyCache = {
      value,
      expiresAt: Date.now() + AdminSecurityPolicyService.CACHE_TTL_MS,
    };
    return value;
  }

  /** True when this admin has a confirmed TOTP factor. Cached for 5 seconds. */
  public async hasSecondFactor(adminId: string): Promise<boolean> {
    const now = Date.now();
    const cached = this.enrollmentCache.get(adminId);
    if (cached !== undefined && cached.expiresAt > now) {
      return cached.value;
    }
    try {
      const row = await this.prismaService.adminUser.findUnique({
        where: { id: adminId },
        select: { totpEnabled: true },
      });
      const value = row?.totpEnabled === true;
      this.enrollmentCache.set(adminId, {
        value,
        expiresAt: now + AdminSecurityPolicyService.CACHE_TTL_MS,
      });
      return value;
    } catch (error) {
      if (!this.policyReadFailureLogged) {
        this.policyReadFailureLogged = true;
        this.logger.warn(
          `Could not read the second-factor state of admin ${adminId}: ${
            (error as Error).message
          }`,
        );
      }
      return false;
    }
  }

  /** Forgets what is cached about one admin (2FA reset, enrolment change). */
  public invalidateAdmin(adminId: string): void {
    this.enrollmentCache.delete(adminId);
  }

  /** Forgets everything. Used by tests and by the policy write path. */
  public invalidateAll(): void {
    this.policyCache = null;
    this.enrollmentCache.clear();
  }
}
