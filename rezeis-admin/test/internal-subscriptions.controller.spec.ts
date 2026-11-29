import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

import { InternalAdminAuthGuard } from '../src/modules/auth/guards/internal-admin-auth.guard';
import { InternalSubscriptionsController } from '../src/modules/subscriptions/controllers/internal-subscriptions.controller';
import { SubscriptionQuoteService } from '../src/modules/subscriptions/services/subscription-quote.service';

describe('InternalSubscriptionsController', () => {
  it('exposes action-policy and quote internal routes', () => {
    assert.equal(
      Reflect.getMetadata(PATH_METADATA, InternalSubscriptionsController),
      'internal/subscriptions',
    );
    assert.equal(
      Reflect.getMetadata(PATH_METADATA, InternalSubscriptionsController.prototype.getActionPolicy),
      'action-policy',
    );
    assert.equal(
      Reflect.getMetadata(
        METHOD_METADATA,
        InternalSubscriptionsController.prototype.getActionPolicy,
      ),
      RequestMethod.POST,
    );
    assert.equal(
      Reflect.getMetadata(PATH_METADATA, InternalSubscriptionsController.prototype.getQuote),
      'quote',
    );
    assert.equal(
      Reflect.getMetadata(METHOD_METADATA, InternalSubscriptionsController.prototype.getQuote),
      RequestMethod.POST,
    );
    assert.equal(
      Reflect.getMetadata(
        PATH_METADATA,
        InternalSubscriptionsController.prototype.deleteSubscription,
      ),
      'delete',
    );
    assert.equal(
      Reflect.getMetadata(
        METHOD_METADATA,
        InternalSubscriptionsController.prototype.deleteSubscription,
      ),
      RequestMethod.POST,
    );
    assert.deepStrictEqual(
      Reflect.getMetadata(GUARDS_METADATA, InternalSubscriptionsController),
      [InternalAdminAuthGuard],
    );
  });

  it('delegates action-policy and quote calls unchanged', async () => {
    const calls: unknown[] = [];
    const controller = new InternalSubscriptionsController({
      getActionPolicy: async (input: unknown) => {
        calls.push(['policy', input]);
        return { actions: { NEW: true } };
      },
      getQuote: async (input: unknown) => {
        calls.push(['quote', input]);
        return { isEligible: true };
      },
    } as never as SubscriptionQuoteService, {} as never, {} as never);

    assert.deepStrictEqual(await controller.getActionPolicy({ userId: 'user-1' } as never), {
      actions: { NEW: true },
    });
    assert.deepStrictEqual(await controller.getQuote({ userId: 'user-1' } as never), {
      isEligible: true,
    });
    assert.deepStrictEqual(calls, [
      ['policy', { userId: 'user-1' }],
      ['quote', { userId: 'user-1' }],
    ]);
  });

  it('reads the merged link as the customer\'s app: its x-client-* headers, never the cabinet\'s own', async () => {
    const calls: unknown[] = [];
    const controller = new InternalSubscriptionsController({} as never, {} as never, {} as never, {
      read: async (token: string, clientHeaders: unknown) => {
        calls.push([token, clientHeaders]);
        return { body: 'merged', headers: {} };
      },
    } as never);

    assert.equal(
      Reflect.getMetadata(PATH_METADATA, InternalSubscriptionsController.prototype.readMergedSubscription),
      'merged/:token',
    );
    assert.equal(
      Reflect.getMetadata(METHOD_METADATA, InternalSubscriptionsController.prototype.readMergedSubscription),
      RequestMethod.GET,
    );
    await controller.readMergedSubscription('token-1', {
      'user-agent': 'undici',
      authorization: 'Bearer internal',
      'x-forwarded-for': '203.0.113.7',
      'x-client-user-agent': 'Happ/3.1.0/ios',
      'x-client-x-hwid': 'UE42LJXu4DbiCaBv',
      'x-client-x-device-os': 'iOS',
      'x-client-x-ver-os': '18.3',
      'x-client-x-device-model': 'Iphone 14 Pro Max',
      'x-client-x-forwarded-for': '203.0.113.7',
    });
    // A cabinet from before the device headers sends the User-Agent alone.
    await controller.readMergedSubscription('token-2', { 'user-agent': 'undici', 'x-client-user-agent': 'v2rayN/7.0' });
    await controller.readMergedSubscription('token-3');

    assert.deepStrictEqual(calls, [
      [
        'token-1',
        {
          'user-agent': 'Happ/3.1.0/ios',
          'x-hwid': 'UE42LJXu4DbiCaBv',
          'x-device-os': 'iOS',
          'x-ver-os': '18.3',
          'x-device-model': 'Iphone 14 Pro Max',
        },
      ],
      ['token-2', { 'user-agent': 'v2rayN/7.0' }],
      ['token-3', {}],
    ]);
  });
});
