// Offline contract parity with the real panel inspector and optional Reiwa
// parsers. No customer accounts, HTTP, database, external jobs or secret files.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { build, inspect } from '../extension-kit/src/contract.mjs';
import { projectRoutes } from '../extension-kit/src/types80.mjs';
import { Preview } from '../extension-kit/src/preview.mjs';
import { formsCases80, lookupCases80, sampleSet80 } from '../extension-kit/test/contracts80.mjs';

const root = dirname(fileURLToPath(new URL('../package.json',import.meta.url)));
const panelDir = join(root,'rezeis-admin');
const require = createRequire(join(panelDir,'package.json'));
require('ts-node').register({project:join(panelDir,'tsconfig.json'),transpileOnly:true});
const load = name => require('./src/modules/extensions/' + name + '.ts');
const {inspectPackage,registryBytes,readRegistered} = load('extension-package');
const {formAction80} = load('form-command80');
const {values80} = load('forms80');
const {client50,apiInput50} = load('platform-data50');
const {project70,validArgs70} = load('integrations70');
const peers = [];
if (process.argv[2] !== '--panel-only') {
  const reiwa = resolve(process.argv[2] ?? join(root,'..','reiwa'));
  for (const dir of ['src/api/lib','web/src/lib/api-client']) {
    const file = name => pathToFileURL(join(reiwa,dir,name+'.ts'));
    peers.push({ ...await import(file('forms80')), ...await import(file('runtime40')) });
  }
}
const identity = {id:randomUUID(),revision:3,accountId:'synthetic'};
const secret = randomUUID();
let operations=0;
function debug(pkg, steps) {
  const instance = new Preview(pkg.bytes);
  const permissions={grants:pkg.manifest.permissions,supported:pkg.ui.slots};
  instance.enable(permissions);
  return instance.debug({steps},permissions);
}
const samples = {};
for (const name of sampleSet80) {
  const path = join(root,'extension-kit/examples',name);
  const bytes = build(path);
  const pkg = { ...inspect(bytes),bytes };
  samples[name]=pkg;
  const accepted = inspectPackage(bytes);
  const installed = readRegistered(Buffer.from(registryBytes(accepted,bytes,secret)),accepted.sha256,secret);
  assert.deepEqual(installed.manifest,pkg.manifest);
  assert.deepEqual(installed.ui.business,pkg.ui.business);
  const spec = installed.ui.business.platform;
  const routes=projectRoutes(spec,pkg.manifest.apiVersion.replace('.',''));
  const origins=(spec.fullstack?.integrations ?? []).map(i=>({alias:i.route,host:'example.test'}));
  const service=client50(spec,[],{ origins });
  assert.deepEqual(service.routes,routes.map(r=>r.name));
  assert.deepEqual(service.readonly,routes.filter(r=>r.read).map(r=>r.name));
  const scenario = JSON.parse(readFileSync(join(path,'scenario.json'),'utf8'));
  const run = debug(pkg,scenario.steps);
  assert.ok(run.completed);
  for (const [i,step] of scenario.steps.entries()) {
    if (!step.route) continue;
    const cmd = { id:identity.id, revision:identity.revision, requestId:randomUUID(),
      route:step.route, args:step.args ?? [], ...(step.readonly && {readonly:true}) };
    assert.deepEqual(apiInput50.parse(cmd),cmd);
    const call=run.trace[i].calls[0];
    assert.equal(call.readonly,service.readonly.includes(step.route));
    for (const peer of peers) {
      const input={...cmd,accountId:identity.accountId};
      assert.deepEqual(peer.input50.parse(input),input);
      if (!call.unavailable) assert.deepEqual(peer.reply50({rows:call.rows}),{rows:call.rows});
    }
    operations++;
  }
}
for (const [form,valid,values] of formsCases80) {
  const pkg=samples['app-'+form];
  const [spec]=pkg.ui.business.platform.fullstack.forms;
  const host=spec.route?'example.test':null;
  const action={action:'forms',id:identity.id,revision:identity.revision,sequence:0,
    command:{type:'submit',form,requestId:randomUUID(),host,confirm:true,values}};
  assert.equal(debug(pkg,[{hostForm:form,confirm:true,values}]).completed,valid);
  const cmd=formAction80.parse(action);
  const evaluate=()=>values80(spec,cmd.command.values);
  if(valid) assert.deepEqual(evaluate(),spec.fields.map(field=>values[field.name]));
  else assert.throws(evaluate);
  const denied={...action,command:{...action.command,confirm:false}};
  assert.ok(!formAction80.safeParse(denied).success);
  for(const peer of peers) {
    // The transport can validate only the envelope. The host checks values.
    assert.deepEqual(peer.formAction80.parse(action),cmd);
    assert.ok(!peer.formAction80.safeParse(denied).success);
    const {route,...declaration}=spec;
    const reply={...identity,sequence:0,forms:[{...declaration,host}],requests:[]};
    assert.deepEqual(peer.formsReply80.parse(reply),reply);
  }
}
const service=samples['app-service'];
const [integration]=service.ui.business.platform.fullstack.integrations;
for(const [ok,args,mockResult] of lookupCases80) {
  const result=debug(service,[{route:'lookup',args,mockResult}]);
  assert.equal(result.completed,ok);
  const projected=validArgs70(integration,args) && project70(integration,mockResult,secret);
  assert.equal(!!projected,ok);
  if (!ok) continue;
  assert.deepEqual(projected.rows,result.trace[0].calls[0].rows);
  for(const peer of peers) assert.deepEqual(peer.reply50(projected),projected);
}
console.log(JSON.stringify({packages:sampleSet80.length,operations,forms:formsCases80.length,
  external:lookupCases80.length,cabinetParsers:peers.length,ok:true}));
