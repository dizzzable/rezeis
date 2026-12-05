import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  API_TOKEN_JWT_EXPIRES_IN,
  API_TOKEN_TTL_DAYS,
  API_TOKEN_TTL_DAYS_MAX,
  API_TOKEN_TTL_MS,
} from '../src/modules/auth/constants/api-token-auth.constants';
import { ApiTokensService } from '../src/modules/api-tokens/services/api-tokens.service';
import { PrismaService } from '../src/common/prisma/prisma.service';

/**
 * B6 — API token lifetime, and the missing audit trail on issue/revoke.
 *
 * The lifetime was a hard 180 days baked into a constant and the DTO accepted
 * only a name; expiry had no warning anywhere, so the cabinet and the bot
 * simply stopped authenticating one day. Issuing and revoking wrote
 * `logger.log` and nothing else.
 */
describe('B6 API token lifecycle', () => {
  it('keeps the historical 180-day default when no lifetime is requested', async () => {
    const harness = createHarness();
    const before = Date.now();
    const result = await harness.service.create({ name: 'Reiwa', createdBy: 'admin-1' });

    assert.equal(harness.signCalls[0]!.options.expiresIn, API_TOKEN_JWT_EXPIRES_IN);
    const expiresAt = Date.parse(result.expiresAt);
    assert.ok(expiresAt >= before + API_TOKEN_TTL_MS);
    assert.ok(expiresAt <= Date.now() + API_TOKEN_TTL_MS);
  });

  it('issues a token with the requested lifetime', async () => {
    const harness = createHarness();
    const result = await harness.service.create({
      name: 'Monitor',
      createdBy: 'admin-1',
      ttlDays: 30,
    });

    assert.equal(harness.signCalls[0]!.options.expiresIn, '30d');
    const days = (Date.parse(result.expiresAt) - Date.now()) / (24 * 60 * 60 * 1000);
    assert.ok(days > 29 && days <= 30);
  });

  it('clamps an out-of-range lifetime instead of minting a decade-long credential', async () => {
    const harness = createHarness();
    await harness.service.create({ name: 'Too long', createdBy: 'admin-1', ttlDays: 99_999 });
    assert.equal(harness.signCalls[0]!.options.expiresIn, `${API_TOKEN_TTL_DAYS_MAX}d`);
    assert.equal(API_TOKEN_TTL_DAYS, 180);
  });

  it('audits issuance and revocation with the actor login', async () => {
    const harness = createHarness();
    const actor = { id: 'admin-1', login: 'root' };

    await harness.service.create({ name: 'Reiwa', createdBy: 'admin-1', audit: actor });
    await harness.service.delete('token-1', actor);

    assert.deepEqual(
      harness.audit.map((row) => row.action),
      ['admin.api_token.created', 'admin.api_token.revoked'],
    );
    assert.equal(harness.audit[0]!.metadata.actorLogin, 'root');
    assert.equal(harness.audit[1]!.metadata.tokenName, 'Reiwa');
  });
});

function createHarness() {
  const signCalls: Array<{ options: Record<string, unknown> }> = [];
  const audit: Array<{ action: string; metadata: Record<string, unknown> }> = [];
  const record = {
    id: 'token-1',
    name: 'Reiwa',
    audience: 'rezeis-internal-api',
    prefix: 'abcdef123456',
    createdBy: 'admin-1',
    lastUsedAt: null,
    expiresAt: new Date(Date.now() + API_TOKEN_TTL_MS),
    createdAt: new Date('2026-12-05T10:00:00.000Z'),
  };
  const prisma = {
    apiToken: {
      create: async (args: { data: Record<string, unknown> }) => ({
        ...record,
        id: args.data.id as string,
        name: args.data.name as string,
        expiresAt: args.data.expiresAt as Date,
      }),
      findUnique: async () => ({ id: 'token-1', name: 'Reiwa' }),
      delete: async () => undefined,
    },
    adminAuditLog: {
      create: async (args: { data: { action: string; metadata: Record<string, unknown> } }) => {
        audit.push(args.data);
        return args.data;
      },
    },
  };
  const jwtService = {
    signAsync: async (_payload: Record<string, unknown>, options: Record<string, unknown>) => {
      signCalls.push({ options });
      return 'signed-token';
    },
  };
  return {
    signCalls,
    audit,
    service: new ApiTokensService(
      prisma as unknown as PrismaService,
      jwtService as never,
      { jwtSecret: 'secret' } as never,
    ),
  };
}
