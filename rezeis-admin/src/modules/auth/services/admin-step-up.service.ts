import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { RequestMetadataInterface } from '../interfaces/request-metadata.interface';
import { PasswordHashService } from './password-hash.service';

type TwoFactorServiceLike =
  import('../../two-factor/services/two-factor.service').TwoFactorService;
type LoginGuardServiceLike =
  import('../../two-factor/services/login-guard.service').LoginGuardService;

/** The wire code the SPA branches on to raise the confirmation prompt. */
export const STEP_UP_REQUIRED_CODE = 'reauth_required';

/**
 * The wire code of a factor that WAS supplied and was wrong. Distinct from the
 * prompt above so the SPA can say «Неверный пароль» / «Неверный код» instead of
 * a generic failure; carries the factor like the prompt does.
 */
export const STEP_UP_FAILED_CODE = 'reauth_failed';

export type StepUpFactor = 'totp' | 'password';

export interface StepUpCredential {
  /** Supplied when the acting admin has no second factor. */
  readonly password?: string;
  /** Supplied when the acting admin has TOTP enabled. */
  readonly code?: string;
}

interface AssertStepUpInput {
  readonly adminId: string;
  readonly credential: StepUpCredential;
  readonly requestMetadata: RequestMetadataInterface;
}

/**
 * Re-authentication ("step-up") for sensitive panel mutations.
 *
 * THE HOLE. `AdminAdminsController` sits behind `AdminJwtAuthGuard` + `RbacGuard`
 * and nothing else. A stolen bearer token was therefore enough to reset another
 * admin's password, hand somebody DEV, delete an account, or mint an API token
 * that authenticates every internal call — the session's own authority was the
 * only question asked, though the token outlives the operator's presence by up
 * to 30 days. `POST /admin/auth/sessions/revoke-others` says the panel knows how
 * to ask for a fresh factor; it just never did.
 *
 * THE CONTRACT is the one `PasskeyService.assertFreshFactor` and the 2FA
 * enrolment path already implement, not a new invention:
 *
 *   - WHICH factor is chosen from the ACCOUNT, never from the request: a TOTP or
 *     recovery code when the admin has 2FA on, the current password when they do
 *     not. A request allowed to nominate its own factor would nominate the one
 *     its hijacked session already carries.
 *   - The expected first call carries nothing on purpose. The 401 names the
 *     factor (`code: 'reauth_required'`, `factor: 'totp' | 'password'`) so the
 *     SPA knows which field to render, and that probe is not charged to the
 *     fail2ban budget.
 *   - Every verdict is charged to the SAME (login, ip) counter the sign-in form
 *     spends, so guessing here cannot be cheaper than guessing on the form.
 *
 * This is the service; `StepUpGuard` reads the credential off the request body
 * and calls it for the routes decorated with `@RequireStepUp()`.
 */
@Injectable()
export class AdminStepUpService {
  private readonly logger = new Logger('AdminStepUpService');

  private twoFactorCache: TwoFactorServiceLike | null = null;
  private loginGuardCache: LoginGuardServiceLike | null = null;
  private securityServicesResolved = false;

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly passwordHashService: PasswordHashService,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {}

  /**
   * Verifies a fresh factor for this admin, or throws the prompt/refusal.
   *
   * Returns normally only after a proven credential. Never returns a boolean:
   * a caller that forgot to check one would otherwise silently skip the gate.
   */
  public async assertConfirmed(input: AssertStepUpInput): Promise<void> {
    const admin = await this.prismaService.adminUser.findUnique({
      where: { id: input.adminId },
      select: {
        id: true,
        loginNormalized: true,
        totpEnabled: true,
        passwordHash: true,
      },
    });
    if (!admin) {
      throw new UnauthorizedException('Admin not found');
    }

    const factor: StepUpFactor = admin.totpEnabled ? 'totp' : 'password';
    const supplied = (factor === 'totp' ? input.credential.code : input.credential.password) ?? '';

    if (supplied.trim().length === 0) {
      // The prompt, not a failure. Nothing is charged: this is the SPA's expected
      // first round-trip to learn which factor the account holds.
      throw new UnauthorizedException({
        statusCode: 401,
        code: STEP_UP_REQUIRED_CODE,
        factor,
        message: 'Confirm it is you before this action',
      });
    }

    await this.assertWithinAttemptBudget(admin.loginNormalized ?? '', input.requestMetadata);

    const accepted = factor === 'totp'
      ? await this.verifyTotp(admin.id, supplied)
      : await this.passwordHashService.verifyPassword({
          plainTextPassword: supplied,
          passwordHash: admin.passwordHash,
        });

    if (!accepted) {
      await this.recordAudit(admin.id, 'admin.reauth.rejected', {
        reason: `invalid_${factor}`,
        requestId: input.requestMetadata.requestId ?? undefined,
      });
      await this.recordVerdict(
        admin.loginNormalized ?? '',
        input.requestMetadata,
        false,
        `step_up_invalid_${factor}`,
      );
      throw new UnauthorizedException({
        statusCode: 401,
        code: STEP_UP_FAILED_CODE,
        factor,
        message: factor === 'totp' ? 'Invalid verification code' : 'Re-authentication failed',
      });
    }

    // A proven factor is recorded like a successful sign-in attempt: a burst of
    // refusals with no resolution beside it reads as an attack that never ended,
    // and no query in `LoginGuardService` counts a success row.
    await this.recordVerdict(
      admin.loginNormalized ?? '',
      input.requestMetadata,
      true,
      'step_up',
    );
  }

  private async verifyTotp(adminId: string, code: string): Promise<boolean> {
    const twoFactor = this.resolveSecurityServices().twoFactor;
    if (!twoFactor) {
      // Fail CLOSED: an unresolvable verifier is not permission to proceed.
      this.logger.error(
        'TwoFactorService could not be resolved — refusing the step-up rather than skipping it',
      );
      return false;
    }
    return twoFactor.verifyForLogin(adminId, code);
  }

  private async assertWithinAttemptBudget(
    loginNormalized: string,
    metadata: RequestMetadataInterface,
  ): Promise<void> {
    const loginGuard = this.resolveSecurityServices().loginGuard;
    if (!loginGuard) return;
    const ipAddress = metadata.remoteAddress ?? '';
    if (await loginGuard.isRateLimited(ipAddress, loginNormalized)) {
      throw new HttpException(
        'Too many login attempts. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async recordVerdict(
    loginNormalized: string,
    metadata: RequestMetadataInterface,
    success: boolean,
    reason: string,
  ): Promise<void> {
    const loginGuard = this.resolveSecurityServices().loginGuard;
    if (!loginGuard) return;
    try {
      await loginGuard.recordAttempt({
        loginNormalized,
        ipAddress: metadata.remoteAddress ?? '',
        success,
        reason,
        userAgent: metadata.userAgent,
      });
    } catch (error) {
      this.logger.warn(
        `Could not record a step-up verdict for ${loginNormalized}: ${(error as Error).message}`,
      );
    }
  }

  private async recordAudit(
    adminUserId: string,
    action: string,
    metadata: Record<string, string | undefined>,
  ): Promise<void> {
    try {
      await this.prismaService.adminAuditLog.create({
        data: {
          action,
          adminUser: { connect: { id: adminUserId } },
          metadata,
        },
      });
    } catch (error) {
      this.logger.warn(`Could not write ${action} audit row: ${(error as Error).message}`);
    }
  }

  /**
   * `TwoFactorService` / `LoginGuardService` resolved through `ModuleRef`, the
   * same escape hatch the sibling services use: `TwoFactorModule` imports
   * `AuthModule`, so naming them in this constructor would close the graph.
   * A container without them (unit tests) degrades to "verifier unavailable",
   * which the code path above turns into a refusal rather than a bypass.
   */
  private resolveSecurityServices(): {
    readonly twoFactor: TwoFactorServiceLike | null;
    readonly loginGuard: LoginGuardServiceLike | null;
  } {
    if (this.securityServicesResolved) {
      return { twoFactor: this.twoFactorCache, loginGuard: this.loginGuardCache };
    }
    this.securityServicesResolved = true;
    if (!this.moduleRef) {
      return { twoFactor: null, loginGuard: null };
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { TwoFactorService } = require('../../two-factor/services/two-factor.service');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { LoginGuardService } = require('../../two-factor/services/login-guard.service');
      this.twoFactorCache = this.moduleRef.get(TwoFactorService, { strict: false });
      this.loginGuardCache = this.moduleRef.get(LoginGuardService, { strict: false });
    } catch {
      this.twoFactorCache = null;
      this.loginGuardCache = null;
    }
    return { twoFactor: this.twoFactorCache, loginGuard: this.loginGuardCache };
  }
}
