import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException } from '@nestjs/common';

import {
  OAuthLinksController,
  OAuthPublicController,
} from '../src/modules/oauth/controllers/admin-oauth.controller';
import { OAuthLoginService } from '../src/modules/oauth/services/oauth-login.service';
import { PasswordHashService } from '../src/modules/auth/services/password-hash.service';
import { GitHubAuthService } from '../src/modules/oauth/services/github-auth.service';
import { TelegramAuthService } from '../src/modules/oauth/services/telegram-auth.service';
import { OAuthConfigService } from '../src/modules/oauth/services/oauth-config.service';
import { PrismaService } from '../src/common/prisma/prisma.service';

/**
 * A2 — manual linking of an OAuth identity.
 *
 * The server answered "Ask an administrator to link your account manually" and
 * the method that would do it (`linkProvider`) had no caller at all: the links
 * controller exposed only GET and DELETE.
 */
describe('A2 manual OAuth linking', () => {
  it('starts a linking redirect only after the current password is verified', async () => {
    const signs: Array<{ payload: Record<string, unknown>; options: Record<string, unknown> }> = [];
    const controller = buildLinksController({
      verifyPassword: async () => true,
      signAsync: async (payload: Record<string, unknown>, options: Record<string, unknown>) => {
        signs.push({ payload, options });
        return 'signed-state';
      },
    });

    const result = await controller.startLinkAuthorization(
      { user: { id: 'admin-1' } } as never,
      'GITHUB' as never,
      { password: 'current-password' },
    );

    assert.equal(result.url, 'https://github.com/login/oauth/authorize?state=signed-state');
    assert.equal(signs[0]!.payload.sub, 'admin-1');
    assert.equal(signs[0]!.payload.purpose, 'oauth_link');
    assert.equal(signs[0]!.payload.provider, 'GITHUB');
    assert.equal(signs[0]!.options.audience, 'rezeis-admin:oauth-link');
  });

  it('refuses a wrong password', async () => {
    const controller = buildLinksController({ verifyPassword: async () => false });
    await assert.rejects(
      () =>
        controller.startLinkAuthorization(
          { user: { id: 'admin-1' } } as never,
          'GITHUB' as never,
          { password: 'wrong' },
        ),
      /Invalid password/,
    );
  });

  it('refuses a provider with no sign-in adapter instead of pointing at a dead URL', async () => {
    const controller = buildLinksController({ verifyPassword: async () => true });
    await assert.rejects(
      () =>
        controller.startLinkAuthorization(
          { user: { id: 'admin-1' } } as never,
          'YANDEX' as never,
          { password: 'current-password' },
        ),
      (err: unknown) => err instanceof BadRequestException,
    );
  });

  it('links the identity the provider returns to the admin named in the state', async () => {
    const linked: Array<{ adminId: string; providerId: string }> = [];
    const redirects: string[] = [];
    const controller = buildPublicController({
      verifyAsync: async () => ({ sub: 'admin-1', purpose: 'oauth_link', provider: 'GITHUB' }),
      handleCallback: async () => ({
        providerId: 'github-42',
        providerType: 'GITHUB' as never,
        email: null,
        name: null,
        avatarUrl: null,
        rawProfile: {},
      }),
      linkProvider: async (adminId: string, profile: { providerId: string }) => {
        linked.push({ adminId, providerId: profile.providerId });
      },
    });

    await controller.githubCallback(
      'code',
      'signed-state',
      {} as never,
      {
        status: () => ({ send: () => undefined }),
        redirect: (target: string) => redirects.push(target),
        clearCookie: () => undefined,
      } as never,
    );

    assert.deepEqual(linked, [{ adminId: 'admin-1', providerId: 'github-42' }]);
    assert.deepEqual(redirects, ['/#oauth_linked=GITHUB']);
  });
});

function buildLinksController(overrides: {
  verifyPassword: (input: { plainTextPassword: string; passwordHash: string }) => Promise<boolean>;
  signAsync?: (payload: Record<string, unknown>, options: Record<string, unknown>) => Promise<string>;
}): OAuthLinksController {
  const prisma = {
    adminUser: {
      findUnique: async () => ({ id: 'admin-1', passwordHash: 'hash', isActive: true }),
    },
  };
  return new OAuthLinksController(
    {} as OAuthLoginService,
    overrides as unknown as PasswordHashService,
    {
      getAuthorizationUrl: async (state: string) =>
        `https://github.com/login/oauth/authorize?state=${state}`,
    } as unknown as GitHubAuthService,
    { signAsync: overrides.signAsync ?? (async () => 'state') } as never,
    prisma as unknown as PrismaService,
  );
}

function buildPublicController(overrides: {
  verifyAsync: (state: string, options: unknown) => Promise<Record<string, unknown>>;
  handleCallback: (code: string) => Promise<unknown>;
  linkProvider: (adminId: string, profile: never) => Promise<void>;
}): OAuthPublicController {
  return new OAuthPublicController(
    {} as OAuthConfigService,
    {} as TelegramAuthService,
    { handleCallback: overrides.handleCallback } as unknown as GitHubAuthService,
    { linkProvider: overrides.linkProvider } as unknown as OAuthLoginService,
    { verifyAsync: overrides.verifyAsync } as never,
  );
}
