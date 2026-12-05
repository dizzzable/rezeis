import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';

import { CurrentAdminInterface } from '../interfaces/current-admin.interface';
import { extractRequestMetadata } from '../utils/request-metadata.util';
import { REQUIRE_STEP_UP_KEY } from '../decorators/require-step-up.decorator';
import { AdminStepUpService } from '../services/admin-step-up.service';

/**
 * Enforces `@RequireStepUp()` on the routes that carry it.
 *
 * Runs AFTER `AdminJwtAuthGuard` (it reads `request.user`) and after
 * `RbacGuard` (a caller without the permission should be refused for that
 * reason, not asked for a password first).
 *
 * The credential travels in the body as `confirmPassword` / `confirmCode`.
 * Body rather than header on purpose: both are secrets, and a header is far more
 * likely to be captured by a proxy log or a client-side error report. The names
 * are deliberately distinct from `password` / `code` so a handler's own DTO can
 * never confuse "the credential of the actor confirming" with "the value being
 * written".
 */
@Injectable()
export class StepUpGuard implements CanActivate {
  public constructor(
    private readonly reflector: Reflector,
    private readonly stepUpService: AdminStepUpService,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<boolean | undefined>(
      REQUIRE_STEP_UP_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (required !== true) return true;

    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: CurrentAdminInterface; body?: unknown }>();
    const admin = request.user;
    if (!admin) {
      // Same fail-closed rule as `RbacGuard`: without the JWT guard having run,
      // there is no session to have confirmed.
      throw new ForbiddenException('Authenticated admin required');
    }

    const body = (typeof request.body === 'object' && request.body !== null
      ? request.body
      : {}) as { readonly confirmPassword?: unknown; readonly confirmCode?: unknown };

    await this.stepUpService.assertConfirmed({
      adminId: admin.id,
      credential: {
        password:
          typeof body.confirmPassword === 'string' ? body.confirmPassword : undefined,
        code: typeof body.confirmCode === 'string' ? body.confirmCode : undefined,
      },
      requestMetadata: extractRequestMetadata(request),
    });
    return true;
  }
}
