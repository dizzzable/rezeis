import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';
import { calculate } from '../src/compute.mjs';
import { buildDeviceQuote } from '../recipes/device-quote.mjs';
import { buildHot } from '../src/hot.mjs';

test('SDK 3.1 signs only bounded compute guests and does not add native grants', () => {
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const label = {ru:'Пример',en:'Example'};
  const manifest = {sdk:'3.1', publisher:'example', extensionId:'org.example.math', version:'1.0.0',
    slots:['cabinet.profile'], operations:[], title:label,message:label,
    compute:{action:label,inputs:[{min:0,max:50,initial:1,label}],outputs:[{label}]}};
  const source = '(module (func (export "compute") (param i32 i32 i32 i32 i32 i32 i32 i32 i32) (result i32) local.get 1))';
  const file = buildHot(manifest,source,privateKey);
  assert(verify(null,file.subarray(0,-64),publicKey,file.subarray(-64)));
  assert(file.length < 18432);
  for (const patch of [{ permissions:['host.native'] },{ operations:['premium.status'] },
    { slots:['admin.dashboard'], operations:['network'] },{ slots:['cabinet.login'] }]) {
    assert.throws(() => buildHot({...manifest,...patch},source,privateKey));
  }
  assert.throws(() => buildHot(manifest,'(module (memory 1))',privateKey));
  assert.throws(() => buildHot(manifest,'(module (import "host" "read" (func)))',privateKey));
});

test('device quote uses the signed unit price and accepts bounded whole quantities', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const config = { publisher: 'example', extensionId: 'org.example.devices', version: '1.0.0', priceRub: 75 };
  const bytes = buildDeviceQuote(privateKey, config);
  assert(verify(null, bytes.subarray(0, -64), publicKey, bytes.subarray(-64)));
  const card = JSON.parse(bytes.subarray(Buffer.byteLength('RZX/HOT/3.1\n'), -64));
  assert.deepEqual(card.operations, []);
  assert.deepEqual(card.slots, ['admin.dashboard', 'cabinet.profile']);
  const program = { ...card.compute, parameters: [] };
  for (const n of [0, 3, 20]) assert.deepEqual(calculate(program, [n]), { results: [75 * n] });
  for (const n of [-1, 21, 1.5]) assert.equal(calculate(program, [n]), null);
  for (const priceRub of [0, 1.5, '75', 1000001]) {
    assert.throws(() => buildDeviceQuote(privateKey, { ...config, priceRub }), RangeError);
  }
});
