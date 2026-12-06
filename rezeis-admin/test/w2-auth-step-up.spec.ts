import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';

import { RequireStepUp } from '../src/modules/auth/decorators/require-step-up.decorator';
import { StepUpGuard } from '../src/modules/auth/guards/step-up.guard';
import {
  AdminStepUpService,
  STEP_UP_REQUIRED_CODE,
} from '../src/modules/auth/services/admin-step-up.service';
import { PasswordHashService } from '../src/modules/auth/services/password-hash.service';
import { PrismaService } from '../src/common/prisma/prisma.service';

/**
 * C3: sensitive panel mutations must ask for a factor the bearer token does not
 * carry. The contract is the one the passkey enrolment and the 2FA enrolment
 * already use — factor chosen from the ACCOUNT, prompt without spending the
 * fail2ban budget, refusal charged when a credential is actually wrong.
 *
 * The guard is tested separately from the service: guards are where the body is
 * read, and direct controller unit tests deliberately bypass them (the same way
 * they bypass `AdminJwtAuthGuard`).
 */
describe('C3 step-up on sensitive mutations', () => {
  describe('StepUpGuard', () => {
    it('does nothing on a route without @RequireStepUp', async () => {
      const harness = buildGuardHarness();
      const context = guardContext({
        handler: Probe.prototype.plain,
        body: { confirmPassword: 'secret' },
      });

      assert.equal(await harness.guard.canActivate(context), true);
      assert.equal(harness.calls.length, 0);
    });

    it('fails closed when the route is marked but no admin was resolved', async () => {
      const harness = buildGuardHarness();
      const context = guardContext({
        handler: Probe.prototype.sensitive,
        request: { user: undefined, body: {}, headers: {} },
      });

      await assert.rejects(
        () => harness.guard.canActivate(context),
        (error: unknown) => error instanceof ForbiddenException,
      );
    });

    it('forwards confirmPassword and confirmCode from the request body', async () => {
      const harness = buildGuardHarness();

      await harness.guard.canActivate(
        guardContext({
          handler: Probe.prototype.sensitive,
          body: { confirmPassword: 'secret', confirmCode: '123456' },
        }),
      );

      assert.deepEqual(harness.calls, [
        {
          adminId: 'admin-1',
          credential: { password: 'secret', code: '123456' },
          // The guard reads the request's own metadata and hands it on: the
          // service audits the verdict and charges the attempt budget by it.
          requestMetadata: {
            requestId: null,
            remoteAddress: '198.51.100.25',
            userAgent: null,
          },
        },
      ]);
    });
  });

  describe('AdminStepUpService', () => {
    it('asks for the password when the account has no second factor', async () => {
      const harness = buildServiceHarness({ totpEnabled: false });

      await assert.rejects(
        () => harness.service.assertConfirmed(STEP_UP_INPUT({})),
        (error: unknown) => {
          assert.ok(error instanceof UnauthorizedException);
          const response = error.getResponse() as { code?: string; factor?: string };
          assert.equal(response.code, STEP_UP_REQUIRED_CODE);
          assert.equal(response.factor, 'password');
          return true;
        },
      );
      // The prompt is not a failed attempt.
      assert.equal(harness.attempts.length, 0);
    });

    it('asks for a code when the account has TOTP enabled', async () => {
      const harness = buildServiceHarness({ totpEnabled: true });

      await assert.rejects(
        () => harness.service.assertConfirmed(STEP_UP_INPUT({ password: 'Q7v!mZ2#rT9p' })),
        (error: unknown) => {
          const response = (error as UnauthorizedException).getResponse() as {
            factor?: string;
          };
          assert.equal(response.factor, 'totp');
          return true;
        },
      );
    });

    it('accepts the current password and records a successful verdict', async () => {
      const harness = buildServiceHarness({ totpEnabled: false, passwordAccepted: true });

      await harness.service.assertConfirmed(STEP_UP_INPUT({ password: 'Q7v!mZ2#rT9p' }));

      assert.equal(harness.verifiedPasswords.length, 1);
      assert.deepEqual(harness.attempts, [
        { loginNormalized: 'root', success: true, reason: 'step_up' },
      ]);
      assert.equal(harness.audit.length, 0);
    });

    it('refuses a wrong password, audits it and charges the attempt budget', async () => {
      const harness = buildServiceHarness({ totpEnabled: false, passwordAccepted: false });

      await assert.rejects(
        () => harness.service.assertConfirmed(STEP_UP_INPUT({ password: 'wrong' })),
        (error: unknown) => {
          assert.ok(error instanceof UnauthorizedException);
          const response = error.getResponse() as { code?: string; factor?: string };
          assert.equal(response.code, 'reauth_failed');
          assert.equal(response.factor, 'password');
          return true;
        },
      );

      assert.deepEqual(
        harness.audit.map((row) => row.action),
        ['admin.reauth.rejected'],
      );
      assert.deepEqual(harness.attempts, [
        { loginNormalized: 'root', success: false, reason: 'step_up_invalid_password' },
      ]);
    });
  });
});

class Probe {
  public async plain(): Promise<void> {}

  // Marked by the real decorator, not by a `defineMetadata` inside one case:
  // the guard reads it through `getAllAndOverride`, and a spec that plants the
  // metadata only in the case that needs it makes every earlier case read the
  // route as unmarked.
  @RequireStepUp()
  public async sensitive(): Promise<void> {}
}

const REQUEST_METADATA = {
  requestId: 'request-1',
  remoteAddress: '198.51.100.25',
  userAgent: 'step-up-spec',
};

function STEP_UP_INPUT(credential: { readonly password?: string; readonly code?: string }) {
  return {
    adminId: 'admin-1',
    credential,
    requestMetadata: REQUEST_METADATA,
  };
}

function buildGuardHarness(): {
  readonly guard: StepUpGuard;
  readonly calls: unknown[];
} {
  const calls: unknown[] = [];
  const stepUpService = {
    assertConfirmed: async (input: unknown) => {
      calls.push(input);
    },
  } as unknown as AdminStepUpService;
  return {
    guard: new StepUpGuard(new Reflector(), stepUpService),
    calls,
  };
}

function guardContext(input: {
  readonly handler: (...args: never[]) => unknown;
  readonly body?: unknown;
  readonly request?: Record<string, unknown>;
}): ExecutionContext {
  const request = input.request ?? {
    user: { id: 'admin-1', mustChangePassword: false },
    body: input.body ?? {},
    // The guard forwards the request's metadata to the service, which reads
    // `headers`, `ip` and `socket` — all three exist on every Express request.
    headers: {},
    ip: '198.51.100.25',
    socket: { remoteAddress: '198.51.100.25' },
  };
  return {
    getType: () => 'http',
    getHandler: () => input.handler,
    getClass: () => Probe,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function buildServiceHarness(input: {
  readonly totpEnabled: boolean;
  readonly passwordAccepted?: boolean;
}): {
  readonly service: AdminStepUpService;
  readonly attempts: Array<{ loginNormalized: string; success: boolean; reason: string }>;
  readonly audit: Array<{ action: string }>;
  readonly verifiedPasswords: string[];
} {
  const attempts: Array<{ loginNormalized: string; success: boolean; reason: string }> = [];
  const audit: Array<{ action: string }> = [];
  const verifiedPasswords: string[] = [];
  const adminRow = {
    id: 'admin-1',
    loginNormalized: 'root',
    totpEnabled: input.totpEnabled,
    passwordHash: 'hashed',
  };
  const prisma = {
    adminUser: { findUnique: async () => adminRow },
    adminAuditLog: {
      create: async (args: { data: { action: string } }) => {
        audit.push({ action: args.data.action });
      },
    },
  };
  const passwordHashService = {
    verifyPassword: async (args: { plainTextPassword: string }) => {
      verifiedPasswords.push(args.plainTextPassword);
      return input.passwordAccepted === true;
    },
  };
  const loginGuard = {
    isRateLimited: async () => false,
    recordAttempt: async (args: {
      loginNormalized: string;
      success: boolean;
      reason: string;
    }) => {
      attempts.push({
        loginNormalized: args.loginNormalized,
        success: args.success,
        reason: args.reason,
      });
    },
  };
  const twoFactor = {
    verifyForLogin: async () => false,
  };
  const moduleRef = {
    get: (token: { readonly name?: string }) =>
      token.name === 'TwoFactorService' ? twoFactor : loginGuard,
  };
  const service = new AdminStepUpService(
    prisma as unknown as PrismaService,
    passwordHashService as unknown as PasswordHashService,
    moduleRef as unknown as ModuleRef,
  );
  return { service, attempts, audit, verifiedPasswords };
}
