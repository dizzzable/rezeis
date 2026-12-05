import 'reflect-metadata';

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { ConflictException, RequestMethod } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AdminAuthController } from '../src/modules/auth/controllers/admin-auth.controller';
import { AdminAuthService } from '../src/modules/auth/services/admin-auth.service';
import { PasswordHashService } from '../src/modules/auth/services/password-hash.service';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { authConfig } from '../src/common/config/auth.config';
import { assertRoute } from './helpers/controller-routes';

/**
 * Three hardening fixes from `docs/ai/audit-2026-12-05/auth.md` (findings 2 and
 * 3) plus D3's configurable session lifetime:
 *
 *   - `POST /admin/auth/register` had no per-route throttle, so the most
 *     expensive public path in the panel (scrypt + transaction per call while
 *     the table is empty) sat on the global 600/60 s budget.
 *   - `bootstrapFirstAdmin` read `count()` and inserted under READ COMMITTED;
 *     two concurrent requests with different logins could each create a DEV.
 *   - `jwtExpiresIn` was the literal `'24h'`; an operator had no way to shorten
 *     or lengthen the session.
 */
describe('w2 auth hardening', () => {
  describe('the public bootstrap registration is throttled like sign-in', () => {
    it('declares 5/60 s on the default throttler', () => {
      assertRoute(
        AdminAuthController.prototype.register,
        { method: RequestMethod.POST, path: 'register' },
        'POST admin/auth/register',
      );
      assert.equal(
        Reflect.getMetadata('THROTTLER:LIMITdefault', AdminAuthController.prototype.register),
        5,
        'register lost its @Throttle override and fell back to the global 600/60 s budget',
      );
      assert.equal(
        Reflect.getMetadata('THROTTLER:TTLdefault', AdminAuthController.prototype.register),
        60_000,
      );
    });
  });

  describe('first-admin bootstrap cannot create two DEV accounts', () => {
    it('runs its count-then-insert under SERIALIZABLE isolation', async () => {
      const harness = buildBootstrapHarness();
      await harness.service.bootstrapFirstAdmin(BOOTSTRAP_INPUT);

      assert.equal(harness.transactionOptions.length, 1);
      assert.equal(
        (harness.transactionOptions[0] as { isolationLevel?: unknown }).isolationLevel,
        Prisma.TransactionIsolationLevel.Serializable,
        'a READ COMMITTED count-then-insert is the race this fix closes',
      );
    });

    it('answers the loser of a serialization conflict with the ordinary 409', async () => {
      const harness = buildBootstrapHarness({
        transactionError: Object.assign(new Error('write conflict'), { code: 'P2034' }),
      });

      await assert.rejects(
        () => harness.service.bootstrapFirstAdmin(BOOTSTRAP_INPUT),
        (error: unknown) => {
          assert.ok(error instanceof ConflictException);
          assert.match(String(error.message), /already created/);
          return true;
        },
      );
      // Nothing was written before the conflict surfaced.
      assert.equal(harness.created.length, 0);
    });

    it('still refuses when an admin already exists', async () => {
      const harness = buildBootstrapHarness({ existingCount: 1 });

      await assert.rejects(
        () => harness.service.bootstrapFirstAdmin(BOOTSTRAP_INPUT),
        (error: unknown) => error instanceof ConflictException,
      );
      assert.equal(harness.created.length, 0);
    });

    it('rethrows anything that is not a serialization failure', async () => {
      const harness = buildBootstrapHarness({
        transactionError: Object.assign(new Error('connection lost'), { code: 'P1001' }),
      });

      await assert.rejects(
        () => harness.service.bootstrapFirstAdmin(BOOTSTRAP_INPUT),
        (error: unknown) => (error as { code?: string }).code === 'P1001',
      );
    });
  });

  describe('D3 configurable admin session lifetime', () => {
    const originalEnvironment = { ...process.env };

    afterEach(() => {
      process.env = { ...originalEnvironment } as NodeJS.ProcessEnv;
    });

    it('defaults to 24 hours', () => {
      delete process.env.REZEIS_ADMIN_SESSION_TTL;
      process.env.REZEIS_CRYPT_KEY = 'crypt-key-v2';
      assert.equal(authConfig().jwtExpiresIn, '24h');
    });

    it('accepts an ms-style value inside the supported window', () => {
      process.env.REZEIS_CRYPT_KEY = 'crypt-key-v2';
      process.env.REZEIS_ADMIN_SESSION_TTL = '8h';
      assert.equal(authConfig().jwtExpiresIn, '8h');
      process.env.REZEIS_ADMIN_SESSION_TTL = '45m';
      assert.equal(authConfig().jwtExpiresIn, '45m');
      process.env.REZEIS_ADMIN_SESSION_TTL = '7d';
      assert.equal(authConfig().jwtExpiresIn, '7d');
    });

    it('falls back instead of clamping when the value is a typo or out of range', () => {
      process.env.REZEIS_CRYPT_KEY = 'crypt-key-v2';
      for (const value of ['soon', '24', '2m', '31d', '0s', '']) {
        process.env.REZEIS_ADMIN_SESSION_TTL = value;
        assert.equal(authConfig().jwtExpiresIn, '24h', `value ${JSON.stringify(value)}`);
      }
    });
  });
});

const BOOTSTRAP_INPUT = {
  login: 'root',
  email: 'root@example.com',
  password: 'Q7v!mZ2#rT9p',
  name: 'Root',
  requestMetadata: {
    requestId: 'request-1',
    remoteAddress: '198.51.100.25',
    userAgent: 'bootstrap-spec',
  },
};

interface BootstrapHarnessOptions {
  readonly existingCount?: number;
  readonly transactionError?: unknown;
}

function buildBootstrapHarness(options: BootstrapHarnessOptions = {}): {
  readonly service: AdminAuthService;
  readonly transactionOptions: unknown[];
  readonly created: unknown[];
} {
  const transactionOptions: unknown[] = [];
  const created: unknown[] = [];
  const adminRow = {
    id: 'admin-1',
    login: 'root',
    loginNormalized: 'root',
    email: 'root@example.com',
    name: 'Root',
    role: 'DEV',
    isActive: true,
    tokenVersion: 0,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    lastLoginAt: null,
    lastLoginIp: null,
    rbacRoleId: null,
    mustChangePassword: false,
  };
  const prisma = {
    adminUser: {
      count: async () => options.existingCount ?? 0,
      create: async (args: unknown) => {
        created.push(args);
        return adminRow;
      },
    },
    adminAuditLog: { create: async () => undefined },
    $transaction: async <R>(
      fn: (tx: unknown) => Promise<R>,
      transactionConfig?: unknown,
    ): Promise<R> => {
      transactionOptions.push(transactionConfig);
      if (options.transactionError !== undefined) {
        throw options.transactionError;
      }
      return fn(prisma);
    },
  };
  const passwordHashService = {
    hashPassword: async () => 'hashed',
  };
  return {
    service: new AdminAuthService(
      { jwtSecret: 'secret', jwtExpiresIn: '24h' } as never,
      {} as never,
      passwordHashService as unknown as PasswordHashService,
      prisma as unknown as PrismaService,
    ),
    transactionOptions,
    created,
  };
}
