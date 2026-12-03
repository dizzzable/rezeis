import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { PasswordHashService } from '../src/modules/auth/services/password-hash.service';
import { ReferralManualAttachService } from '../src/modules/referrals/services/referral-manual-attach.service';
import { SettingsService } from '../src/modules/settings/services/settings.service';
import { WebAuthService } from '../src/modules/web-auth/services/web-auth.service';

/**
 * «Регистрация и вход по e-mail» — the operator switch, as the cabinet meets it
 * ════════════════════════════════════════════════════════════════════════════
 * The switch itself lives in `Settings.platformPolicy` and reaches this service
 * through `SettingsService.getInternalPlatformPolicy()` (see
 * `test/settings-email-registration.spec.ts` for the write and the read of the
 * payload). Here `WebAuthService` runs for real over a recording Prisma, so each
 * assertion is about what the sign-up and sign-in doors actually did: which key
 * they looked the account up by, whether a row was written, and whether an
 * address ended up marked as verified.
 *
 * The rule the whole file holds the code to: with the switch ON the cabinet
 * gains an e-mail path beside login + password, and LOSES nothing — login +
 * password still registers and still signs in.
 */

interface StoredAccount {
  readonly id: string;
  readonly userId: string;
  readonly passwordHash: string | null;
  readonly passwordBootstrapPending: boolean;
  readonly requiresPasswordChange: boolean;
  readonly email: string | null;
  readonly emailVerifiedAt: Date | null;
  readonly user: { readonly telegramId: bigint | null; readonly isBlocked: boolean };
}

interface CreatedWebAccountRecord {
  readonly userId: string;
  readonly login: string;
  readonly loginNormalized: string;
  readonly email: string | null;
  readonly emailNormalized: string | null;
  readonly passwordHash: string;
  readonly requiresPasswordChange: boolean;
  readonly credentialsBootstrappedAt: Date;
  readonly emailVerifiedAt?: Date | null;
}

interface HarnessOptions {
  readonly emailRegistration?: boolean;
  /** Accounts `WebAccount.emailNormalized` resolves to (the unique index). */
  readonly accountsByEmail?: Map<string, StoredAccount>;
  /** Accounts `WebAccount.loginNormalized` resolves to. */
  readonly accountsByLogin?: Map<string, StoredAccount>;
}

interface RecordedLookup {
  readonly by: 'emailNormalized' | 'loginNormalized';
  readonly value: string;
}

function account(overrides: Partial<StoredAccount> = {}): StoredAccount {
  return {
    id: 'web-account-1',
    userId: 'user-1',
    passwordHash: 'hashed:right-password',
    passwordBootstrapPending: false,
    requiresPasswordChange: false,
    email: 'user@example.com',
    emailVerifiedAt: null,
    user: { telegramId: null, isBlocked: false },
    ...overrides,
  };
}

function harness(options: HarnessOptions = {}) {
  const createdWebAccounts: CreatedWebAccountRecord[] = [];
  const createdUsers: Array<Record<string, unknown>> = [];
  const lookups: RecordedLookup[] = [];
  const webAccountUpdates: Array<{ readonly where: unknown; readonly data: unknown }> = [];
  const hashCalls: string[] = [];
  let transactionCallsCount = 0;

  const webAccount = {
    findUnique: async (args: {
      readonly where: {
        readonly userId?: string;
        readonly loginNormalized?: string;
        readonly emailNormalized?: string;
      };
    }) => {
      if (args.where.emailNormalized !== undefined) {
        lookups.push({ by: 'emailNormalized', value: args.where.emailNormalized });
        return options.accountsByEmail?.get(args.where.emailNormalized) ?? null;
      }
      if (args.where.loginNormalized !== undefined) {
        lookups.push({ by: 'loginNormalized', value: args.where.loginNormalized });
        return options.accountsByLogin?.get(args.where.loginNormalized) ?? null;
      }
      // `userId` lookups belong to claim/change-password, not to these doors.
      return null;
    },
    create: async (args: { readonly data: CreatedWebAccountRecord }) => {
      createdWebAccounts.push(args.data);
      return { id: `web-account-${createdWebAccounts.length}` };
    },
    update: async (args: { readonly where: unknown; readonly data: unknown }) => {
      webAccountUpdates.push(args);
      return { id: 'web-account-1' };
    },
    updateMany: async (args: { readonly where: unknown; readonly data: unknown }) => {
      webAccountUpdates.push(args);
      return { count: 1 };
    },
  };

  const tx = {
    user: {
      findUnique: async () => null,
      create: async (args: { readonly data: Record<string, unknown> }) => {
        createdUsers.push(args.data);
        return { id: `user-${createdUsers.length}` };
      },
      updateMany: async () => ({ count: 1 }),
    },
    webAccount,
  };

  const prisma = {
    $transaction: async <T>(callback: (client: typeof tx) => Promise<T>): Promise<T> => {
      transactionCallsCount += 1;
      return callback(tx);
    },
    user: tx.user,
    webAccount,
  };

  const settingsService = {
    getInternalPlatformPolicy: async () => ({
      accessMode: 'PUBLIC' as const,
      emailRegistration: options.emailRegistration === true,
    }),
  };

  const passwordHashService = {
    hashPassword: async (input: { readonly plainTextPassword: string }): Promise<string> => {
      hashCalls.push(input.plainTextPassword);
      return `hashed:${input.plainTextPassword}`;
    },
    verifyPassword: async (input: {
      readonly plainTextPassword: string;
      readonly passwordHash: string;
    }): Promise<boolean> => input.passwordHash === `hashed:${input.plainTextPassword}`,
    // Not scrypt strings here; the upgrade-on-login path has its own spec.
    needsRehash: (): boolean => false,
  };

  const service = new WebAuthService(
    prisma as unknown as PrismaService,
    passwordHashService as unknown as PasswordHashService,
    {
      attachReferrerManually: async () => ({ attached: true }),
    } as unknown as ReferralManualAttachService,
    settingsService as unknown as SettingsService,
    { evaluate: (): null => null } as never,
    { set: async () => undefined, get: async () => null, del: async () => undefined } as never,
    { info: (): void => undefined } as never,
    { getSmtpSettings: async () => ({ enabled: true, host: 'smtp.example.com' }) } as never,
    { captureBestEffort: async () => undefined } as never,
    { listRequiredKeys: async () => [], recordConsents: async () => undefined } as never,
  );

  return {
    service,
    createdWebAccounts,
    createdUsers,
    lookups,
    webAccountUpdates,
    hashCalls,
    get transactionCallsCount(): number {
      return transactionCallsCount;
    },
  };
}

describe('«Регистрация по e-mail» — sign-up', () => {
  it('refuses a sign-up without an address when the switch is on', async () => {
    const h = harness({ emailRegistration: true });

    await assert.rejects(
      () => h.service.register({ login: 'valid-user', password: 'right-password' }),
      (error: unknown) => error instanceof BadRequestException && error.message === 'email is required',
    );

    assert.equal(h.transactionCallsCount, 0, 'a refused sign-up must not open a transaction');
    assert.deepEqual(h.hashCalls, [], 'nor hash a password it will not store');
    assert.deepEqual(h.createdWebAccounts, []);
  });

  it('stores the address as the row identity when the switch is on — and never as verified', async () => {
    const h = harness({ emailRegistration: true });

    const result = await h.service.register({
      login: 'valid-user',
      password: 'right-password',
      email: 'User@Example.COM',
    });

    assert.deepEqual(result, { userId: 'user-1', webAccountId: 'web-account-1' });
    assert.equal(h.createdWebAccounts.length, 1);
    const created = h.createdWebAccounts[0];
    assert.equal(created.login, 'valid-user');
    assert.equal(created.loginNormalized, 'valid-user');
    assert.equal(created.email, 'User@Example.COM', 'the raw address is kept as the caller wrote it');
    assert.equal(created.emailNormalized, 'user@example.com', 'the lookup key is trimmed and lower-cased');
    assert.equal(
      Object.prototype.hasOwnProperty.call(created, 'emailVerifiedAt'),
      false,
      'no confirmation is sent, so the address must not be marked verified',
    );
    // The canonical User row carries the normalized address, as before.
    assert.deepEqual(h.createdUsers[0], { name: '', email: 'user@example.com' });
  });

  it('keeps login + password registration working with the switch on', async () => {
    const h = harness({ emailRegistration: true });

    await h.service.register({ login: 'valid-user', password: 'right-password', email: 'user@example.com' });

    assert.equal(h.createdWebAccounts[0].login, 'valid-user');
    assert.equal(h.createdWebAccounts[0].passwordHash, 'hashed:right-password');
  });

  it('leaves the address optional when the switch is off, exactly as before', async () => {
    const withoutEmail = harness({ emailRegistration: false });
    await withoutEmail.service.register({ login: 'valid-user', password: 'right-password' });
    assert.equal(withoutEmail.createdWebAccounts[0].email, null);
    assert.equal(withoutEmail.createdWebAccounts[0].emailNormalized, null);

    const withEmail = harness({ emailRegistration: false });
    await withEmail.service.register({
      login: 'valid-user',
      password: 'right-password',
      email: 'User@Example.COM',
    });
    assert.equal(withEmail.createdWebAccounts[0].email, 'User@Example.COM');
    assert.equal(withEmail.createdWebAccounts[0].emailNormalized, 'user@example.com');
  });

  it('refuses an address another account already holds, case-insensitively', async () => {
    const h = harness({
      emailRegistration: true,
      accountsByEmail: new Map([['user@example.com', account()]]),
    });

    await assert.rejects(
      () =>
        h.service.register({
          login: 'another-user',
          password: 'right-password',
          email: 'USER@Example.com',
        }),
      (error: unknown) => error instanceof ConflictException && error.message === 'email is already taken',
    );

    assert.deepEqual(h.createdWebAccounts, [], 'nothing may be written past the refusal');
    // The `User` row is created inside the same transaction as the credentials,
    // so the real database rolls it back together with the refusal; this fake
    // records the call but cannot roll back, hence only the credential row is
    // asserted on.
    assert.equal(h.transactionCallsCount, 1);
  });
});

describe('«Вход по e-mail» — sign-in', () => {
  it('signs in by address when the switch is on, ignoring case and surrounding spaces', async () => {
    const h = harness({
      emailRegistration: true,
      accountsByEmail: new Map([['user@example.com', account()]]),
    });

    const result = await h.service.login({
      login: '  User@Example.COM ',
      password: 'right-password',
    });

    assert.deepEqual(result, {
      userId: 'user-1',
      requiresPasswordChange: false,
      telegramLinked: false,
      emailVerified: false,
    });
    assert.deepEqual(h.lookups, [{ by: 'emailNormalized', value: 'user@example.com' }]);
  });

  it('signs in by login with the switch on — both ways work', async () => {
    const h = harness({
      emailRegistration: true,
      accountsByLogin: new Map([['valid-user', account()]]),
    });

    const result = await h.service.login({ login: 'Valid-User', password: 'right-password' });

    assert.equal(result.userId, 'user-1');
    assert.deepEqual(h.lookups, [{ by: 'loginNormalized', value: 'valid-user' }]);
  });

  it('refuses an address with the switch off, without looking anything up', async () => {
    const h = harness({
      emailRegistration: false,
      accountsByEmail: new Map([['user@example.com', account()]]),
    });

    await assert.rejects(
      () => h.service.login({ login: 'user@example.com', password: 'right-password' }),
      (error: unknown) => error instanceof UnauthorizedException && error.message === 'Invalid login or password',
    );

    assert.deepEqual(h.lookups, [], 'the refusal must not even ask whether the address exists');
  });

  it('still signs in by login with the switch off', async () => {
    const h = harness({
      emailRegistration: false,
      accountsByLogin: new Map([['valid-user', account()]]),
    });

    assert.equal((await h.service.login({ login: 'valid-user', password: 'right-password' })).userId, 'user-1');
  });

  it('gives every address refusal the same generic answer', async () => {
    const scenarios: ReadonlyArray<{
      readonly name: string;
      readonly stored: StoredAccount | undefined;
      readonly password: string;
    }> = [
      { name: 'no such account', stored: undefined, password: 'right-password' },
      { name: 'blocked account', stored: account({ user: { telegramId: null, isBlocked: true } }), password: 'right-password' },
      { name: 'wrong password', stored: account(), password: 'wrong-password' },
    ];

    for (const scenario of scenarios) {
      const h = harness({
        emailRegistration: true,
        accountsByEmail:
          scenario.stored === undefined
            ? new Map()
            : new Map([['user@example.com', scenario.stored]]),
      });

      await assert.rejects(
        () => h.service.login({ login: 'user@example.com', password: scenario.password }),
        (error: unknown) =>
          error instanceof UnauthorizedException && error.message === 'Invalid login or password',
        scenario.name,
      );
    }
  });

  it('refuses an account that has no password yet instead of adopting the typed one', async () => {
    const h = harness({
      emailRegistration: true,
      accountsByEmail: new Map([
        [
          'user@example.com',
          account({ passwordHash: null, passwordBootstrapPending: true, emailVerifiedAt: null }),
        ],
      ]),
    });

    await assert.rejects(
      () => h.service.login({ login: 'user@example.com', password: 'typed-password' }),
      (error: unknown) => error instanceof UnauthorizedException && error.message === 'Invalid login or password',
    );

    assert.deepEqual(h.webAccountUpdates, [], 'the typed password must never be written');
    assert.deepEqual(h.hashCalls, []);
  });
});
