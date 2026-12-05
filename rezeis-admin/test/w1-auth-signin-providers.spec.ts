import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { OAuthConfigService } from '../src/modules/oauth/services/oauth-config.service';
import { PrismaService } from '../src/common/prisma/prisma.service';

/**
 * A1 — six provider cards, one working sign-in.
 *
 * `GET /admin/oauth/providers` answered every ENABLED provider, and the SPA
 * pointed each of them except GitHub and the Telegram stub at
 * `/api/admin/oauth/<type>/authorize`, a route that is not registered. The
 * public list is now filtered to providers whose flow exists end to end, so an
 * older client cannot resurrect the dead button either.
 */
describe('A1 sign-in providers are filtered to implemented flows', () => {
  it('returns only providers with a registered sign-in route', async () => {
    const prisma = {
      authProviderConfig: {
        findMany: async () => [
          { type: 'GITHUB', displayName: 'GitHub', isEnabled: true },
          { type: 'TELEGRAM', displayName: 'Telegram', isEnabled: true },
          { type: 'YANDEX', displayName: 'Yandex', isEnabled: true },
          { type: 'KEYCLOAK', displayName: 'Keycloak', isEnabled: true },
        ],
      },
    };
    const service = new OAuthConfigService(prisma as unknown as PrismaService);

    const providers = await service.getEnabledProviders();

    assert.deepEqual(providers.map((provider) => provider.type), ['GITHUB']);
  });

  it('still shows every provider in the admin configuration view', async () => {
    const prisma = {
      authProviderConfig: {
        findMany: async () => [
          {
            id: 'cfg-1',
            type: 'YANDEX',
            isEnabled: true,
            displayName: 'Yandex',
            clientId: 'client',
            frontendDomain: null,
            backendDomain: null,
            authorizationUrl: null,
            tokenUrl: null,
            realm: null,
            providerDomain: null,
            usePkce: false,
            allowedEmails: [],
            allowedTelegramIds: [],
          },
        ],
      },
    };
    const service = new OAuthConfigService(prisma as unknown as PrismaService);

    const configs = await service.getAllConfigs();
    assert.equal(configs.length, 1);
    assert.equal(configs[0]!.type, 'YANDEX');
  });
});
