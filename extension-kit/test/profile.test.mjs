import assert from 'node:assert/strict';
import test from 'node:test';
import {generateKeyPairSync} from 'node:crypto';
import {buildProfile,readProfile} from '../src/profile.mjs';

test('3.2 authenticates data separately from the native adapter and the numeric sandbox', () => {
  const keys=generateKeyPairSync('ed25519');
  const manifest={apiVersion:'3.2',type:'integration',permissions:['host.example.catalog']};
  const ui={catalog:{sections:['main']},component:'integration',defaults:{},slots:[]};
  const file=buildProfile(manifest,ui,keys.privateKey);
  assert.deepEqual(readProfile(file,keys.publicKey),{manifest,ui});
  assert.throws(()=>readProfile(file,generateKeyPairSync('ed25519').publicKey));
  assert.throws(()=>readProfile(Buffer.concat([file,file]),keys.publicKey));
  assert.throws(()=>buildProfile(manifest,{...ui,compute:{}},keys.privateKey));
  assert.throws(()=>buildProfile({...manifest,permissions:['sandbox.execute']},ui,keys.privateKey));
  assert.throws(()=>buildProfile({...manifest,apiVersion:'3.0'},ui,keys.privateKey));
  assert.throws(()=>buildProfile(manifest,{...ui,catalog:{text:'x'.repeat(18500)}},keys.privateKey));
  file[18]^=1;
  assert.throws(()=>readProfile(file,keys.publicKey));
});
