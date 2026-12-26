import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { buildNative, compileNative, stageNative, inspectNative, checkHostInputs, digest } from '../src/native.mjs';

test('native SDK requires a reviewed artifact, exact ABI and a new build tree', t => {
  const prior = process.env.NODE_ENV;
  const root = mkdtempSync(join(tmpdir(), 'sdk3-host-'));
  t.after(() => {
    if (prior === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prior;
    rmSync(root, { recursive:true, force:true });
  });
  const put = (file, value) => {
    const target = join(root, file);
    mkdirSync(join(target,'..'), { recursive:true });
    writeFileSync(target, value);
  };
  const entry = 'reiwa/src/app.ts';
  const page = 'reiwa/web/src/section.tsx';
  const base = 'before\nempty\nafter\n';
  const abi = { sdk:'3.0', modules:[page], inputs:{}, slots:{
    [entry]:{ base:digest(base), changes:[[1,1]] },
  } };
  put(entry,base);
  put('slots/'+entry+'.json', JSON.stringify([['inserted','']]));
  put('modules/'+page,'export const component = true;');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const identity = { id:'org.example.service', version:'3.1.0', publisher:'example', permissions:['host.example.ui'] };
  const manifest = { ...identity, apiVersion:'3.0', manifestVersion:1, type:'integration' };
  const pack = (changes={}) => buildNative(abi, root, { ...manifest, ...changes }, {}, privateKey);
  const bytes = pack();
  const review = { ...identity, testOnly:true, sha256:digest(bytes),
    publicKey:publicKey.export({ type:'spki', format:'pem' }) };
  process.env.NODE_ENV = 'production';
  assert.throws(() => inspectNative(bytes, abi, review), /Test kit/);
  process.env.NODE_ENV = 'test';
  const fake = Buffer.from(bytes);
  fake[fake.length-1] ^= 1;
  assert.throws(() => inspectNative(fake, abi, review), /Unapproved/);
  assert.throws(() => inspectNative(fake, abi, { ...review, sha256:digest(fake) }), /signature/);
  assert.throws(() => inspectNative(bytes, abi, { ...review, permissions:[] }), /grants/);
  assert.throws(() => inspectNative(bytes, { ...abi, slots:{} }, review), /ABI/);
  assert.throws(() => inspectNative(pack({version:'3.1.1'}), abi, review), /Unapproved/);
  assert.throws(() => pack({permissions:['shell']}), /manifest/);
  const staged = join(root,'output');
  stageNative(root, staged, [], bytes, abi, review);
  assert.equal(readFileSync(join(staged,entry),'utf8'),'before\ninserted\nafter\n');
  assert.equal(readFileSync(join(root,entry),'utf8'),base);
  assert(!existsSync(join(root,page)));
  assert.throws(() => stageNative(root, staged, [], bytes, abi, review), /EEXIST/);
  assert.throws(() => stageNative(root, join(root,'bad'), ['reiwa/../file.ts'], bytes, abi, review), /Unsafe/);
  put(entry,'changed');
  assert.throws(() => compileNative(root, bytes, abi, review), /Incompatible port/);
  put(entry,base);
  put(page,'occupied');
  assert.throws(() => compileNative(root, bytes, abi, review), /collision/);
});

test('reviewing dependencies pins the complete manifest and lock pair for this ABI only', t => {
  const root=mkdtempSync(join(tmpdir(),'sdk3-lock-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'reiwa'));
  const manifest='reiwa/package.json', lock='reiwa/package-lock.json', other='reiwa/schema.prisma';
  const put=(f,v)=>writeFileSync(join(root,f),v);
  const abi={sdk:'3.0',inputs:{[manifest]:digest('v1'),[other]:digest('schema')}};
  const files={[manifest]:digest('v2'),[lock]:digest('locked')};
  const review={abi:digest(JSON.stringify(abi)),files};
  put(manifest,'v1'); put(other,'schema'); put(lock,'locked');
  checkHostInputs(root,abi);
  assert.throws(()=>checkHostInputs(root,abi,review),/Incompatible host/);
  put(manifest,'v2');
  assert.throws(()=>checkHostInputs(root,abi),/Incompatible host/);
  checkHostInputs(root,abi,review);
  for (const invalid of [{...review,abi:digest('another')},{...review,files:{[manifest]:files[manifest]}},
    {...review,files:{...files,[other]:digest('unreviewed')}}]) {
    assert.throws(()=>checkHostInputs(root,abi,invalid),/Invalid dependency review/);
  }
  put(lock,'other');
  assert.throws(()=>checkHostInputs(root,abi,review),/package-lock/);
  put(lock,'locked'); put(other,'drift');
  assert.throws(()=>checkHostInputs(root,abi,review),/schema/);
});
