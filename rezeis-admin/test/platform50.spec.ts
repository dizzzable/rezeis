import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { endpoint50, open50, publicAddress50, seal50 } from '../src/modules/extensions/platform-webhook50';
import { client50 } from '../src/modules/extensions/platform-data50';
import { platform50 } from '../src/modules/extensions/platform-spec50';

test('webhooks use only canonical operator HTTPS endpoints and pinned public IPv4', () => {
  for (const url of ['http://hooks.example.org/test', 'https://hooks.example.org:1234/test',
    'https://example.org/a?user=1', 'https://other.example.org/#secret', 'https://user:pass@example.org/hook',
    'https://[::1]/', 'https://localhost/', 'https://other.local/', 'https://a.internal/',
    'https://a.invalid/', 'https://127.0.0.1/', 'https://2130706433/', 'https://example.org/../hook',
    'https://example.org/path%0d']) assert.equal(endpoint50(url), false, url);
  assert.ok(endpoint50('https://hooks.example.org/incoming/alpha-1'));
  for (const address of ['127.1.1.1', '192.168.10.1', '100.64.5.4', '172.20.1.3', '10.0.0.1', '0.0.0.0',
    '169.254.169.254', '168.63.129.16', '255.255.255.255', '198.18.1.1', '::ffff:10.0.0.1', '::1',
    '192.0.2.5', '203.0.113.1']) assert.equal(publicAddress50(address), false, address);
  assert.ok(publicAddress50('8.8.8.8'));
});

test('operator secrets are authenticated for one installation and one generation', () => {
  const values = [{ alias: 'audit', url: 'https://hooks.example.org/test', secret: randomUUID() }];
  const key = randomUUID();
  const blob = seal50(values, key, 'one', 5);
  assert.ok(blob && !blob.includes(values[0].secret));
  assert.deepEqual(open50(blob, key, 'one', 5), values);
  assert.throws(() => open50(blob, key, 'other', 5));
  assert.throws(() => open50(blob, key, 'one', 6));
  assert.throws(() => open50(blob.slice(8), key, 'one', 5));
  assert.equal(seal50([], key, 'one', 5), null);
});

test('only approved API route names and disclosure flags reach the client', () => {
  const read = { scope: 'personal', trigger: 'api', operations: [{ op: 'list', table: 'history' }] };
  const app = platform50.parse({ ui: 'dom', storage: { version: 1, maxBytes: 2048, maxRows: 10,
    tables: [{ name: 'history', columns: [{ name: 'value', type: 'int' }] }] },
    routes: [{ ...read, name: 'read' }, { ...read, name: 'disabled' },
      { ...read, name: 'internal', trigger: 'login', webhook: 'secret' }] });
  assert.deepEqual(client50(app, ['disabled']), { ui: 'dom', routes: ['read'], readonly: ['read'], shared: false, webhook: true });
});
