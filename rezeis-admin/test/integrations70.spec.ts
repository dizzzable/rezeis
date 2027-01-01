import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { test } from 'node:test';
import { platform70, platform60 } from '../src/modules/extensions/platform-spec50';
import { checkedTargets60, storeApproval60 } from '../src/modules/extensions/fullstack60';
import { client50 } from '../src/modules/extensions/platform-data50';
import { project70, request70, validArgs70 } from '../src/modules/extensions/integrations70';
import { open50 } from '../src/modules/extensions/platform-webhook50';

const schema = { route: 'lookup', fields: ['topic'], result: ['label'] };
const spec = { ui: 'dom', fullstack: { trust: 'extended', integrations: [schema] },
  storage: { version: 1, maxBytes: 2048, maxRows: 10,
    tables: [{ name: 'history', columns: [{ name: 'value', type: 'int' }] }] }, routes: [] };
const policy = { trust: 'extended', hooks: [], maxRows: 10, maxBytes: 2048, tables: 1, columns: 1, routes: 1 };

test('a connector deadline still applies while a successful access check commits', async t => {
  const key = randomUUID();
  const target = { alias: 'lookup', url: 'https://forms.example.org/search', secret: randomUUID() };
  const app = platform70.parse(spec);
  const sealed = storeApproval60(app, { ...policy, integrations:[target] }, key, 'one', 5).apiKey!;
  const grant = { installationId:'one', generation:5, principal:'synthetic', token:randomUUID() };
  t.mock.timers.enable({apis:['Date'],now:1000});
  t.mock.method(Resolver.prototype,'resolve4',async () => ['1.1.1.1']);
  const send = t.mock.method(https,'request',(_options:unknown, reply:(response:EventEmitter)=>void) => {
    const req = new EventEmitter();
    return Object.assign(req,{end(){
      const response = Object.assign(new EventEmitter(),{statusCode:200,headers:{'content-type':'application/json'}});
      reply(response);
      response.emit('data',Buffer.from('{"label":"ok"}'));
      response.emit('end');
    }});
  });
  const call = (expireAtCheck:number) => {
    let checks=0;
    return request70(schema,['topic'],key,sealed,'forms.example.org',grant,async () => {
      if (++checks===expireAtCheck) t.mock.timers.tick(100);
      return true;
    },Date.now()+100);
  };
  assert.equal(await call(1),null);
  assert.equal(send.mock.callCount(),0);
  assert.equal(await call(2),null);
  assert.equal(send.mock.callCount(),1);
  assert.deepEqual(await call(0),{rows:[[{label:'ok'}]]});
  assert.equal(send.mock.callCount(),2);
});

test('only signed host destinations explicitly approved for a 7.0 method become callable', () => {
  const app = platform70.parse(spec);
  assert.equal(platform60.safeParse(spec).success, false);
  assert.equal(platform70.safeParse({ ...spec, fullstack: { ...spec.fullstack, trust: 'standard' } }).success, false);
  const target = { alias: 'lookup', url: 'https://forms.example.org/search', secret: randomUUID() };
  const key = randomUUID();
  assert.deepEqual(client50(app, [], storeApproval60(app, policy, key, 'one', 5)).routes, []);
  const grant = storeApproval60(app, { ...policy, integrations: [target] }, key, 'one', 5);
  const view = client50(app, [], grant);
  assert.deepEqual(view.routes, ['lookup']);
  assert.deepEqual(view.readonly, []);
  assert.deepEqual(view.integrations, ['forms.example.org']);
  assert.ok(grant.apiKey && !JSON.stringify(grant).includes(target.secret));
  assert.deepEqual(open50(grant.apiKey, key, 'integration:one', 5), [target]);
  for (const id of ['one', 'integration:two', 'control:one']) assert.throws(() => open50(grant.apiKey!, key, id, 5));
  assert.throws(() => open50(grant.apiKey!, key, 'integration:one', 6));
  for (const item of [{ alias: 'unknown' }, { url: 'https://forms.example.org/v1/control' }, { url: 'https://localhost/' }]) {
    assert.throws(() => storeApproval60(app, { ...policy, integrations: [{ ...target, ...item }] }, key, 'one', 5));
  }
});

test('the app can only read declared result strings and cannot get back the signing secret', () => {
  const secret = randomUUID();
  assert.deepEqual(project70(schema, { label: 'ready', extra: 'internal' }, secret), { rows: [[{ label: 'ready' }]] });
  for (const label of [true, null, {}, 2, '\ud800', 'a'.repeat(257), 'line\n', 'prefix' + secret]) {
    assert.equal(project70(schema, { label }, secret), null);
  }
  assert.equal(project70({ ...schema, result: ['id'] }, { id: 'not an identifier' }, secret), null);
  assert.equal(project70(schema, Object.create({ label: 'inherited' }), secret), null);
});

test('invalid input does not qualify for a reservation or outbound call', () => {
  for (const args of [[], [123], [true], ['a','b'], ['line\n'], ['x'.repeat(257)]]) {
    assert.equal(validArgs70(schema, args), false);
  }
  assert.equal(validArgs70(schema, ['x'.repeat(256)]), true);
});

test('connection disclosure and activation must match the exact sealed destination', async () => {
  const app = platform70.parse(spec);
  const key = randomUUID();
  const target = { alias: 'lookup', url: 'https://forms.example.org/search', secret: randomUUID() };
  const approval = storeApproval60(app, { ...policy, integrations: [target] }, key, 'one', 5);
  const settings = { installationId: 'one', generation: 5, destinations: null, approval };
  assert.deepEqual(checkedTargets60(app, settings, key).grant?.origins, [{ alias: target.alias, host: 'forms.example.org' }]);
  assert.throws(() => checkedTargets60(app, { ...settings, generation: 6 }, key));
  assert.equal(await request70(schema, ['topic'], key, approval.apiKey!, 'other.example.org',
    { installationId: 'one', generation: 5, principal: 'member', token: randomUUID() },
    async () => { assert.fail('an undisclosed destination is not authorized'); }), null);
  assert.throws(() => checkedTargets60(app, { ...settings,
    approval: { ...approval, origins: [{alias: 'lookup', host: 'other.example.org'}] } }, key));
});
