import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CLIENT_HEADER_MAX_LENGTH,
  CLIENT_HEADER_PREFIX,
  SUBSCRIPTION_CLIENT_HEADERS,
  readSubscriptionClientHeaders,
} from '../src/modules/subscription-parts/utils/subscription-client-headers.util';

// The five headers Remnawave documents for an app that supports the HWID device
// limit (https://docs.rw/docs/features/hwid-device-limit), with its own example values.
const DEVICE = {
  'user-agent': 'Happ/3.1.0/ios',
  'x-hwid': 'UE42LJXu4DbiCaBv',
  'x-device-os': 'iOS',
  'x-ver-os': '18.3',
  'x-device-model': 'Iphone 14 Pro Max',
};

describe('the headers of the customer\'s app that travel to Remnawave', () => {
  it('are exactly the five Remnawave reads the device from', () => {
    assert.deepEqual([...SUBSCRIPTION_CLIENT_HEADERS], ['user-agent', 'x-hwid', 'x-device-os', 'x-ver-os', 'x-device-model']);
  });

  it('are read from the cabinet\'s x-client-* headers, not from the cabinet\'s own', () => {
    const fromCabinet = {
      'user-agent': 'undici',
      'x-hwid': 'the-cabinets-own-if-it-had-one',
      ...Object.fromEntries(Object.entries(DEVICE).map(([name, value]) => [`${CLIENT_HEADER_PREFIX}${name}`, value])),
    };
    assert.deepEqual(readSubscriptionClientHeaders(fromCabinet, CLIENT_HEADER_PREFIX), DEVICE);
  });

  it('leave everything else behind - an address, a cookie, a header nobody documented', () => {
    const headers = readSubscriptionClientHeaders({
      ...DEVICE,
      'x-forwarded-for': '203.0.113.7',
      'x-real-ip': '203.0.113.7',
      cookie: 'session=1',
      authorization: 'Bearer token',
      'x-app-version': '3.1.0',
    });
    assert.deepEqual(headers, DEVICE);
  });

  it('drop a value that is not one printable ASCII line of at most 256 characters', () => {
    const longest = 'a'.repeat(CLIENT_HEADER_MAX_LENGTH);
    assert.deepEqual(readSubscriptionClientHeaders({ 'user-agent': longest }), { 'user-agent': longest });
    for (const value of [`${longest}a`, '', '   ', 'line\r\nx-injected: 1', 'tab\there', 'Телефон', 'nul\u0000', ['a', 'b'], 42, undefined]) {
      assert.deepEqual(readSubscriptionClientHeaders({ 'x-device-model': value }), {}, JSON.stringify(value));
    }
  });

  it('keep the good headers when one beside them is dropped', () => {
    assert.deepEqual(readSubscriptionClientHeaders({ ...DEVICE, 'x-device-model': 'Телефон' }), {
      'user-agent': DEVICE['user-agent'],
      'x-hwid': DEVICE['x-hwid'],
      'x-device-os': DEVICE['x-device-os'],
      'x-ver-os': DEVICE['x-ver-os'],
    });
  });
});
