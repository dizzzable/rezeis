import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { Request } from 'express';

import { CurrentAdminInterface } from '../../modules/auth/interfaces/current-admin.interface';
import { AdminSecurityPolicyService } from '../../modules/two-factor/services/admin-security-policy.service';

/**
 * Stable refusal codes. They are what the SPA branches on, so they are spelled
 * the way the client reads them and are listed in
 * `AdminSafeExceptionFilter.SAFE_PRODUCT_CODES` — otherwise the filter strips
 * them and the client sees an untyped 403 it can only print.
 */
export const PASSWORD_CHANGE_REQUIRED_CODE = 'password_change_required';
export const TWO_FACTOR_ENROLLMENT_REQUIRED_CODE = 'two_factor_enrollment_required';

/**
 * Routes an admin whose password is expired may still call.
 *
 * `/me` and `/permissions` are here for a mechanical reason: the SPA learns
 * `mustChangePassword` from the permission probe, so refusing that probe would
 * leave the client unable to tell a forced password change from a dead session
 * and it would bounce the operator out instead of showing the form.
 */
const PASSWORD_CHANGE_EXEMPT_ROUTES: ReadonlySet<string> = new Set([
  '/admin/auth/password',
  '/admin/auth/me',
  '/admin/auth/permissions',
  '/admin/auth/logout',
]);

/**
 * Routes an admin without a second factor may still call while the policy that
 * makes one mandatory is on: exactly the self-service enrolment surface, the
 * profile probes, the password change and logout. Without the enrolment routes
 * the policy would lock every unenrolled operator out permanently; without the
 * profile probes the SPA could not render the reason.
 */
const TWO_FACTOR_SETUP_EXEMPT_ROUTES: ReadonlySet<string> = new Set([
  ...PASSWORD_CHANGE_EXEMPT_ROUTES,
  '/admin/2fa/status',
  '/admin/2fa/enroll',
  '/admin/2fa/confirm',
]);

/**
 * Applies the two account-state gates the SPA used to enforce on its own:
 *
 *   1. `mustChangePassword` — the flag existed, the login endpoint handed out a
 *      full 24-hour JWT regardless, and the only thing that stopped an operator
 *      from using it was a client-side redirect. Any holder of the token could
 *      call the whole API until they changed the password.
 *   2. the panel-wide "2FA required" policy — an unenrolled admin can sign in
 *      and reach the enrolment screen, and nothing else.
 *
 * An INTERCEPTOR rather than a guard on purpose: guards run before
 * `AdminJwtAuthGuard` populates `request.user`, and a global guard would have to
 * re-authenticate the token to know the flag. Interceptors run just after all
 * guards, where the profile the route already resolved is on the request.
 *
 * Requests with no `request.user` are public routes and pass through untouched.
 */
@Injectable()
export class AdminAuthPolicyInterceptor implements NestInterceptor {
  public constructor(
    private readonly adminSecurityPolicyService: AdminSecurityPolicyService,
  ) {}

  public async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    if (context.getType<'http' | 'rpc' | 'ws'>() !== 'http') {
      return next.handle();
    }
    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: CurrentAdminInterface }>();
    const admin = request.user;
    if (!admin) {
      return next.handle();
    }
    const path = normalizeAdminRoutePath(request.path);

    if (admin.mustChangePassword === true && !PASSWORD_CHANGE_EXEMPT_ROUTES.has(path)) {
      throw new ForbiddenException({
        statusCode: 403,
        code: PASSWORD_CHANGE_REQUIRED_CODE,
        message: 'Password change required',
      });
    }

    if (
      !TWO_FACTOR_SETUP_EXEMPT_ROUTES.has(path)
      && (await this.adminSecurityPolicyService.isTwoFactorRequired())
      && !(await this.adminSecurityPolicyService.hasSecondFactor(admin.id))
    ) {
      throw new ForbiddenException({
        statusCode: 403,
        code: TWO_FACTOR_ENROLLMENT_REQUIRED_CODE,
        message: 'Two-factor enrollment required',
      });
    }

    return next.handle();
  }
}

/**
 * `/api/admin/auth/me?x=1` -> `/admin/auth/me`.
 *
 * `setGlobalPrefix('/api')` does not mount the router, so `request.path` keeps
 * the prefix. Query strings and trailing slashes are dropped so the exemption
 * sets cannot be defeated by a `?` alone.
 */
export function normalizeAdminRoutePath(rawPath: string): string {
  if (typeof rawPath !== 'string') return '';
  const withoutQuery = rawPath.split('?')[0].split('#')[0];
  const withoutPrefix = withoutQuery.startsWith('/api/')
    ? withoutQuery.slice(4)
    : withoutQuery;
  const trimmed = withoutPrefix.length > 1
    ? withoutPrefix.replace(/\/+$/, '')
    : withoutPrefix;
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}
