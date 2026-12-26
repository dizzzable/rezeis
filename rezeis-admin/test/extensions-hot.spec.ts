import 'reflect-metadata';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { it } from 'node:test';
import { ServiceUnavailableException } from '@nestjs/common';
import { createHotReader, httpHotReader, type HotRequest } from '../src/modules/extensions/hot-broker';
import { hotPackage } from '../src/modules/extensions/hot-package';
import { inspectPackage } from '../src/modules/extensions/extension-package';
import { runCompute, verifyProgram } from '../src/modules/extensions/extension-compute';
import { HotController } from '../src/modules/extensions/hot.controller';
import { REQUIRE_STEP_UP_KEY } from '../src/modules/auth/decorators/require-step-up.decorator';

const fixture = (name:string) => readFileSync(join(__dirname,'fixtures/hot',name));
const policy = JSON.parse(fixture('test-trust.json').toString());
const env = { REZEIS_HOT_PUBLISHERS: JSON.stringify([policy]) };
const bytes = fixture('neix-hot-1.0.0.rzx');
const verified = hotPackage(bytes,env);
const req: HotRequest = { installationId:randomUUID(), extensionId:verified.display.extensionId, generation:2,
  version:verified.display.version, sha256:verified.display.sha256, ownerId:randomUUID(), operation:'premium.status' };

it('pins the exact publisher and identity, rejects unapproved operations, native privileges and executable fields', () => {
  for (const action of ['install','change'] as const) {
    assert.equal(Reflect.getMetadata(REQUIRE_STEP_UP_KEY,HotController.prototype[action]),true);
  }
  assert.throws(() => inspectPackage(bytes));
  assert.throws(() => hotPackage(bytes,{}));
  const altered = Buffer.from(bytes);
  altered[altered.length-1] ^= 1;
  assert.throws(() => hotPackage(altered,env));
  for (const patch of [{operations:[]},{extensionId:'org.other.app'},{publisher:'other'}]) {
    assert.throws(() => hotPackage(bytes,{ REZEIS_HOT_PUBLISHERS:JSON.stringify([{...policy,...patch}]) }));
  }
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  const signer = { REZEIS_HOT_PUBLISHERS: JSON.stringify([{...policy,
    publicKey:publicKey.export({type:'spki',format:'der'}).toString('base64url')}]) };
  const header = 'RZX/HOT/3.1\n';
  const original = JSON.parse(bytes.subarray(header.length,-64).toString());
  for (const patch of [{ operations:['campaigns.publish'] }, { grants:['host.native'] }, { url:'https://example.test' },
    { script:'anything' }, { slots:['cabinet.profile'] }, { version:'1.0.0-preview' }]) {
    const body = Buffer.from(header + JSON.stringify({...original,...patch}));
    assert.throws(() => hotPackage(Buffer.concat([body,sign(null,body,privateKey)]),signer));
  }
});

it('bounds CPU, forbids guest imports, memory and arbitrary formats and recovers after timeout', async () => {
  const valid = verified.compute;
  const header = Buffer.from(valid.wasm,'base64').subarray(0,42);
  const hostileSections = ['020100','0503010001','040401700001','080100'];
  for (const section of hostileSections) {
    const candidate = Buffer.concat([header.subarray(0,-1),Buffer.from(section,'hex'),Buffer.from('0a0601040041000b','hex')]);
    await assert.rejects(verifyProgram(candidate.toString('base64')));
  }
  await assert.rejects(verifyProgram(Buffer.from('not a WebAssembly module').toString('base64')));
  const loop = Buffer.concat([header,Buffer.from('0b01090003400c000b41000b','hex')]).toString('base64');
  await verifyProgram(loop);
  await assert.rejects(runCompute({...valid,wasm:loop},[50,3],[]),ServiceUnavailableException);
  assert.deepEqual(await runCompute(valid,[50,3],[]),[16]);
  assert.equal(await runCompute(valid,[50,0],[]),null);
});

it('only reads safe projections and stops on revocation, cancellation or extra fields', async () => {
  const good = { active:true, daysLeft:3 };
  for (const out of [{...good,secret:'blocked'},{active:false,daysLeft:0},{...good,daysLeft:-1}]) {
    await assert.rejects(createHotReader(async () => out)(req));
  }
  await assert.rejects(createHotReader(async () => good)({...req,extra:true} as HotRequest));
  await assert.rejects(createHotReader(async () => ({devices:1,online:2,push:1}))({...req,operation:'native.summary'}));
  const abort = new AbortController();
  const waiting = createHotReader(() => new Promise<never>(() => undefined))(req,abort.signal);
  abort.abort();
  await assert.rejects(waiting);
  assert.deepEqual(await createHotReader(async () => good)(req),good);
});

it('uses an exact server-only loopback endpoint and refuses redirects and oversized responses', async () => {
  const token = randomBytes(32).toString('base64url');
  let calls = 0;
  let mode = 'ok';
  const server = createServer((request,response) => {
    calls++;
    assert.equal(request.method,'POST');
    assert.equal(request.url,'/v1/read');
    assert.equal(request.headers.authorization,'Bearer '+token);
    assert.equal(request.headers.cookie,undefined);
    let body = '';
    request.on('data',part => {body+=part;});
    request.on('end',() => {
      assert.deepEqual(JSON.parse(body),req);
      response.setHeader('content-type','application/json');
      if (mode === 'redirect') response.writeHead(307,{location:'/other'});
      response.end(JSON.stringify({active:true,daysLeft:2})+(mode === 'large' ? ' '.repeat(2048) : ''));
    });
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  try {
    const addr = server.address();
    assert(addr && typeof addr !== 'string');
    const config = { REZEIS_HOT_BROKER_TOKEN:token,REZEIS_HOT_BROKER_URL:'http://127.0.0.1:'+addr.port+'/v1/read' };
    const read = httpHotReader(config);
    assert.deepEqual(await read(req),{active:true,daysLeft:2});
    for (mode of ['redirect','large']) await assert.rejects(read(req));
    await assert.rejects(httpHotReader({...config,REZEIS_HOT_BROKER_URL:config.REZEIS_HOT_BROKER_URL+'?x=1'})(req));
    assert.equal(calls,3);
  } finally { server.closeAllConnections();server.close(); }
});
