import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { endpoint50, open50, publicAddress50, seal50 } from '../src/modules/extensions/platform-webhook50';
import { readControlReply60, sectionLayout60, type Approval60 } from '../src/modules/extensions/fullstack60';
import { client50 } from '../src/modules/extensions/platform-data50';
import { platform50, platform60 } from '../src/modules/extensions/platform-spec50';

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

test('SDK 6 agent responses confirm the requested effect and never leak arbitrary fields', () => {
  const start = { action: 'start', version: '1.0.1' } as const;
  const running = { state: 'running', version: start.version, previous: '1.0.0', backup: false, logs: [] };
  assert.deepEqual(readControlReply60(start, running), running);
  assert.throws(() => readControlReply60(start, { ...running, version: '1.0.0' }));
  assert.throws(() => readControlReply60(start, { ...running, state: 'failed' }));
  assert.throws(() => readControlReply60(start, { ...running, credentials: 'not-allowed' }));
  for (const action of ['restore', 'stop', 'backup'] as const) {
    assert.throws(() => readControlReply60({ ...start, action }, running));
  }
  assert.equal(readControlReply60({ ...start, action: 'rollback' }, { ...running, version: '1.0.0' }).version, '1.0.0');
  assert.equal(readControlReply60({ ...start, action: 'stop' }, { ...running, state: 'absent' }).state, 'absent');
});

test('only approved API route names and disclosure flags reach the client', () => {
  const read = { scope: 'personal', trigger: 'api', operations: [{ op: 'list', table: 'history' }] };
  const app = platform50.parse({ ui: 'dom', storage: { version: 1, maxBytes: 2048, maxRows: 10,
    tables: [{ name: 'history', columns: [{ name: 'value', type: 'int' }] }] },
    routes: [{ ...read, name: 'read' }, { ...read, name: 'disabled' },
      { ...read, name: 'internal', trigger: 'login', webhook: 'secret' }] });
  assert.deepEqual(client50(app, ['disabled']), { ui: 'dom', routes: ['read'], readonly: ['read'], shared: false, webhook: true });
});

test('keeps prior section defaults and requires a reachable membership screen for a custom layout', () => {
  const app = platform60.parse({ ui: 'dom', fullstack: { trust: 'trusted', replace: true },
    storage: { version: 1, maxBytes: 2048, maxRows: 10,
      tables: [{ name: 'history', columns: [{ name: 'value', type: 'int' }] }] },
    routes: [{ scope: 'personal', trigger: 'api', name: 'list', operations: [{ op: 'list', table: 'history' }] }] });
  const grant: Approval60 = { trust: 'trusted', sealed: null, maxRows: 10, maxBytes: 2048,
    tables: 1, columns: 1, routes: 1, hooks: [] };
  const hidden = { place: 'home', position: 'hidden', order: 0, replace: false } as const;
  const before = { place: 'plans', position: 'before', order: 99, replace: true } as const;
  assert.deepEqual(sectionLayout60(app, grant, ['admin','home','profile']),
    [{ place: 'home', position: 'after', order: 90, replace: true }]);
  assert.throws(() => sectionLayout60(app, { ...grant, layout: [hidden] }, ['home','admin']));
  assert.throws(() => sectionLayout60(app, { ...grant, layout: [{ ...hidden, replace: true }] }, ['home','profile']));
  assert.deepEqual(sectionLayout60(app, { ...grant, layout: [hidden, before] }, ['home','plans']), [hidden, before]);
  assert.deepEqual(sectionLayout60(app, { ...grant, layout: [hidden] }, ['home','profile']), [hidden]);
});
