import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RequestMethod } from '@nestjs/common';

import { AdminIpAllowlistController } from '../src/modules/two-factor/controllers/admin-ip-allowlist.controller';
import { assertRoute, assertRoutePermission } from './helpers/controller-routes';

/**
 * A3 — the allowlist page promised to highlight the operator's IP and had no
 * field to highlight: `GET /admin/ip-allowlist` answered `{items, total}` only.
 *
 * The first active entry switches the allowlist ON for everyone, so the one
 * value the form cannot be used safely without is the caller's own address.
 */
describe('A3 operator IP in the allowlist response', () => {
  it('reports the request address beside the entries', async () => {
    const controller = new AdminIpAllowlistController({
      list: async () => [
        {
          id: 'entry-1',
          address: '198.51.100.0/24',
          label: 'Office',
          isActive: true,
          createdById: null,
          createdAt: '2026-12-05T10:00:00.000Z',
          updatedAt: '2026-12-05T10:00:00.000Z',
        },
      ],
    } as never);

    const response = await controller.list({
      ip: '::ffff:198.51.100.25',
      socket: { remoteAddress: '198.51.100.25' },
    } as never);

    assert.equal(response.clientIp, '198.51.100.25');
    assert.equal(response.total, 1);
  });

  it('keeps the route gated on admins:view', () => {
    const label = 'GET admin/ip-allowlist (list + caller IP)';
    assertRoute(
      AdminIpAllowlistController.prototype.list,
      { method: RequestMethod.GET, path: '/' },
      label,
    );
    assertRoutePermission(
      AdminIpAllowlistController.prototype.list,
      { resource: 'admins', action: 'view' },
      label,
    );
  });
});
