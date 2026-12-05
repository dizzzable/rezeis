import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { of } from 'rxjs';

import { ExecutionContext, ForbiddenException } from '@nestjs/common';

import {
  AdminAuthPolicyInterceptor,
  PASSWORD_CHANGE_REQUIRED_CODE,
  TWO_FACTOR_ENROLLMENT_REQUIRED_CODE,
  normalizeAdminRoutePath,
} from '../src/common/interceptors/admin-auth-policy.interceptor';
import { AdminSecurityPolicyService } from '../src/modules/two-factor/services/admin-security-policy.service';

/**
 * Audit finding 1 + D2: the two account-state gates the SPA enforced on its own.
 *
 * `mustChangePassword` was only read by the client, so a full 24-hour JWT signed
 * before the flag was noticed could call the whole API. D2's panel-wide "2FA
 * required" policy has the same shape: the account is authenticated, but must
 * finish a setup step before anything else opens.
 *
 * The interceptor passes public routes (no `request.user`) untouched, which is
 * why the assertions below all build a request the way the JWT guard leaves it.
 */
describe('admin auth policy interceptor', () => {
  it('normalises the path the way the exemption sets spell it', () => {
    assert.equal(normalizeAdminRoutePath('/api/admin/auth/me'), '/admin/auth/me');
    assert.equal(normalizeAdminRoutePath('/api/admin/auth/me?x=1'), '/admin/auth/me');
    assert.equal(normalizeAdminRoutePath('/admin/auth/password/'), '/admin/auth/password');
    assert.equal(normalizeAdminRoutePath('/'), '/');
  });

  it('passes a public request with no resolved admin', async () => {
    const interceptor = buildInterceptor({ requireTwoFactor: false, hasSecondFactor: false });
    const result = await interceptor.intercept(
      contextFor({ path: '/api/admin/auth/status' }),
      { handle: () => of('ok') },
    );
    let value: unknown = null;
    result.subscribe((next) => {
      value = next;
    });
    assert.equal(value, 'ok');
  });

  it('refuses every route but the change form while the password is expired', async () => {
    const interceptor = buildInterceptor({ requireTwoFactor: false, hasSecondFactor: false });
    const admin = { id: 'admin-1', mustChangePassword: true };

    await assertRefused(
      interceptor,
      contextFor({ path: '/api/admin/users', user: admin }),
      (error) => {
        assert.ok(error instanceof ForbiddenException);
        assert.equal(responseCode(error), PASSWORD_CHANGE_REQUIRED_CODE);
        return true;
      },
    );

    for (const path of [
      '/api/admin/auth/password',
      '/api/admin/auth/me',
      '/api/admin/auth/permissions',
      '/api/admin/auth/logout',
    ]) {
      const result = await interceptor.intercept(contextFor({ path, user: admin }), {
        handle: () => of('ok'),
      });
      let value: unknown = null;
      result.subscribe((next) => {
        value = next;
      });
      assert.equal(value, 'ok', `${path} must stay reachable to finish the change`);
    }
  });

  it('refuses everything but the enrolment surface while 2FA is mandatory and absent', async () => {
    const interceptor = buildInterceptor({ requireTwoFactor: true, hasSecondFactor: false });
    const admin = { id: 'admin-1', mustChangePassword: false };

    await assertRefused(
      interceptor,
      contextFor({ path: '/api/admin/users', user: admin }),
      (error) => {
        assert.ok(error instanceof ForbiddenException);
        assert.equal(responseCode(error), TWO_FACTOR_ENROLLMENT_REQUIRED_CODE);
        return true;
      },
    );

    for (const path of ['/api/admin/2fa/status', '/api/admin/2fa/enroll', '/api/admin/2fa/confirm']) {
      const result = await interceptor.intercept(contextFor({ path, user: admin }), {
        handle: () => of('ok'),
      });
      let value: unknown = null;
      result.subscribe((next) => {
        value = next;
      });
      assert.equal(value, 'ok', `${path} must stay reachable to enrol`);
    }
  });

  it('lets an enrolled admin through while the policy is on', async () => {
    const interceptor = buildInterceptor({ requireTwoFactor: true, hasSecondFactor: true });
    const result = await interceptor.intercept(
      contextFor({ path: '/api/admin/users', user: { id: 'admin-1', mustChangePassword: false } }),
      { handle: () => of('ok') },
    );
    let value: unknown = null;
    result.subscribe((next) => {
      value = next;
    });
    assert.equal(value, 'ok');
  });
});

function buildInterceptor(policy: {
  readonly requireTwoFactor: boolean;
  readonly hasSecondFactor: boolean;
}): AdminAuthPolicyInterceptor {
  const service = {
    isTwoFactorRequired: async () => policy.requireTwoFactor,
    hasSecondFactor: async () => policy.hasSecondFactor,
  } as unknown as AdminSecurityPolicyService;
  return new AdminAuthPolicyInterceptor(service);
}

function contextFor(request: {
  readonly path: string;
  readonly user?: Record<string, unknown>;
}): ExecutionContext {
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

async function assertRefused(
  interceptor: AdminAuthPolicyInterceptor,
  context: ExecutionContext,
  predicate: (error: unknown) => boolean,
): Promise<void> {
  await assert.rejects(
    () => interceptor.intercept(context, { handle: () => of('ok') }),
    predicate,
  );
}

function responseCode(error: ForbiddenException): unknown {
  return (error.getResponse() as { code?: unknown }).code;
}
