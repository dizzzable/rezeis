import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';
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
