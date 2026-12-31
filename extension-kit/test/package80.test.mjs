import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { zipSync, unzipSync } from 'fflate';
import { build, inspect } from '../src/contract.mjs';
import { Preview } from '../src/preview.mjs';
import { types80, projectRoutes } from '../src/types80.mjs';
import { form80, fullstack80 } from '../src/platform-spec50.ts';
import { formsCases80, lookupCases80, sampleSet80 } from './contracts80.mjs';

const cwd = fileURLToPath(new URL('../',import.meta.url));
const dir = name => join(cwd,'examples',name);
const support = build(dir('app-support'));
const tournament = build(dir('app-tournament'));
function cli(ok,...args) {
  const cmd = spawnSync(process.execPath,['src/cli.mjs',...args],{cwd,encoding:'utf8',timeout:45000,windowsHide:true});
  assert.equal(cmd.status,ok?0:1,cmd.stdout+cmd.stderr);
  const out=JSON.parse(cmd.stdout);
  assert.equal(out.ok,ok);
  return out;
}
function change(bytes,fn) {
  const files=unzipSync(bytes);
  const m=JSON.parse(Buffer.from(files['manifest.json']));
  const u=JSON.parse(Buffer.from(files['ui.json']));
  fn(u.business.platform.fullstack,m,u.business);
  files['manifest.json']=Buffer.from(JSON.stringify(m));
  files['ui.json']=Buffer.from(JSON.stringify(u));
  return Buffer.from(zipSync(files,{level:0,mtime:new Date(2000,0,1)}));
}

function compile(project,source) {
  // An isolated Kit has its own pinned devDependency. A workspace checkout
  // can reuse the same compiler from the panel without changing node_modules.
  const candidates = ['node_modules/typescript/lib/tsc.js','../rezeis-admin/node_modules/typescript/lib/tsc.js'];
  const compiler=candidates.map(file=>join(cwd,file)).find(existsSync);
  assert.ok(compiler,'Install development dependencies with npm ci');
  const input=join(project,'usage.ts');
  writeFileSync(input,source);
  const files = ['50','60','70','80'].map(s=>join(project,'runtime/sdk'+s+'.d.ts')).filter(existsSync);
  const cmd=spawnSync(process.execPath,[compiler,'--ignoreConfig','--strict','--target','es2021','--lib',
    'es2021,webworker','--noEmit',...files,input],{cwd,encoding:'utf8',timeout:60000,windowsHide:true});
  assert.equal(cmd.status,0,cmd.stdout+cmd.stderr);
}
function debug(archive,step) {
  const {manifest}=inspect(archive);
  const host=new Preview(archive);
  const policy={grants:manifest.permissions,supported:['cabinet.profile']};
  host.enable(policy);
  return host.debug({steps:[step]},policy);
}

test('8.0 forms require a specific grant, valid app and version and cannot widen older formats',()=>{
  const {manifest,ui}=inspect(support);
  assert.ok(manifest.permissions.includes('fullstack.forms'));
  assert.ok(!manifest.permissions.includes('fullstack.integrations'));
  assert.ok(ui.business.sdk70 && ui.business.app);
  for (const patch of [
    (_,m)=>m.apiVersion='7.0',(_,m)=>m.kind='game',
    (_,m)=>m.permissions=m.permissions.filter(p=>p!=='fullstack.forms'),
    (_,m,b)=>delete b.sdk70,f=>delete f.forms,
    f=>f.trust='standard',f=>f.trust='extended',f=>f.forms=[],
    f=>f.forms.push(f.forms[0]),f=>f.forms[0].fields.push(f.forms[0].fields[0]),
    f=>f.forms[0].fields[1].required='yes',f=>f.forms[0].fields[0].options=[],
    f=>f.forms[0].fields[0].options=['one','one '],
    f=>f.forms[0].fields[1].options=['x','y'],
    f=>f.forms[0].fields[1].type='password',f=>f.forms[0].fields[1].autocomplete='on',
    f=>f.forms[0].fields[1].label.ru=' ',f=>f.forms[0].title.en='x'.repeat(81),
    f=>f.forms[0].route='control',f=>f.forms[0].url='https://invalid.test',
    f=>f.forms[0].fields[0].label.en='a\u202eb',
  ]) assert.throws(()=>inspect(change(support,patch)));
  const form=ui.business.platform.fullstack.forms[0];
  const ok=patch=>form80.safeParse({...form,...patch}).success;
  for(const name of ['pin','token','email','e_mail','phone','login','password','secret','session_id','user_id',
    'id','constructor','prototype','principal','api_key','auth_code','otp','private_key','a'.repeat(32),'camelCase']) {
    assert.equal(ok({fields:[{...form.fields[1],name}]}),false,name);
  }
  assert.equal(ok({id:'helpDesk'}),true);
  assert.equal(ok({id:'system'}),false);
  assert.equal(ok({fields:Array.from({length:9},(_,i)=>({...form.fields[1],name:'item'+i}))}),false);
  const full=inspect(tournament).ui.business.platform.fullstack;
  assert.equal(fullstack80.safeParse({...full,trust:'trusted'}).success,true);
  for(const patch of [
    f=>delete f.integrations,f=>f.integrations[0].fields.reverse(),
    f=>f.integrations[0].fields.push('extra'),f=>f.forms[0].fields[0].type='image',
  ]) assert.throws(()=>inspect(change(tournament,patch)));
  const game=change(build(dir('game-diary')),(f,m)=>{m.apiVersion='8.0';});
  assert.equal(inspect(game).manifest.kind,'game');
  assert.throws(()=>inspect(change(game,(f,m)=>{
    f.forms=[form];f.trust='server';m.permissions.push('fullstack.forms');
  })));
});

test('SDK 8 rejects impossible argument bindings without invalidating older installed packages',()=>{
  const textAndBoolean = (_full,_manifest,spec) => {
    const field=spec.platform.storage.tables[0].columns[0];
    field.type='bool';
    const route=spec.platform.routes.find(r=>r.name==='save');
    route.operations[0].id={arg:0};
  };
  assert.throws(()=>inspect(change(support,textAndBoolean)),e=>
    e.issue?.code==='TYPES_ARGUMENT' && e.issue.path==='routes/save/args/0');
  // A 7.0 host can still open the old declaration. Types cannot describe it.
  const legacy=inspect(change(build(dir('app-guide')),textAndBoolean));
  assert.equal(legacy.manifest.apiVersion,'7.0');
  assert.throws(()=>projectRoutes(legacy.ui.business.platform,'70'),e=>e.issue?.code==='TYPES_ARGUMENT');
  const game=build(dir('game-diary'));
  const numeric=change(game,(_full,manifest,spec)=>{
    manifest.apiVersion='8.0';
    spec.runtime.inputs=[{min:0,max:10}];
    const checkin=spec.platform.routes.find(r=>r.name==='checkin');
    checkin.operations[0].values.day={arg:0};
  });
  assert.equal(inspect(numeric).manifest.apiVersion,'8.0');
  const badMove=change(numeric,(_full,_manifest,spec)=>{
    const checkin=spec.platform.routes.find(r=>r.name==='checkin');
    delete checkin.operations[0].values.day;
    checkin.operations[0].id={arg:0};
  });
  assert.throws(()=>inspect(badMove),e=>e.issue?.code==='TYPES_ARGUMENT');
  const sameType=change(support,(_full,_manifest,spec)=>{
    spec.platform.routes[1].operations.push({op:'patch',table:'tips',id:'recent',values:{expanded:{arg:0}}});
  });
  assert.equal(inspect(sameType).manifest.apiVersion,'8.0');
});

test('common form and API fixtures keep host input out of every guest method and diagnostics',()=>{
  for(const [name,valid,values] of formsCases80) {
    const bytes=name==='support'?support:tournament;
    const step={hostForm:name,confirm:true,values};
    const result=debug(bytes,step);
    assert.equal(result.completed,valid);
    assert.doesNotMatch(JSON.stringify(result),/Fixture note|Player-03|base64|iVBOR/);
    if(valid) {
      assert.equal(result.trace[0].sent,false);
      assert.equal(debug(bytes,{...step,confirm:false}).completed,false);
    }
  }
  const lookup=build(dir('app-service'));
  for(const [valid,args,mockResult] of lookupCases80) {
    assert.equal(debug(lookup,{route:'lookup',args,mockResult}).completed,valid);
  }
  assert.equal(debug(tournament,{route:'register',args:['Demo','solo','1','true'],mockResult:{status:'ok'}})
    .failure.reason,'HOST_ONLY');
  const out=cli(true,'doctor',dir('app-tournament'),'@'+join(dir('app-tournament'),'scenario.json'));
  assert.ok(out.requiredCapabilities.includes('web.extension-forms-v80'));
  assert.deepEqual(out.approval.integrations,[]);
  assert.deepEqual(out.simulation.untestedForms,[]);
  assert.equal(out.approval.forms[0].route,'register');
  assert.doesNotMatch(JSON.stringify(out),/Demo-01/);
});

test('types --check is read-only, deterministic and refuses to overwrite edits',()=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'types80-'));
  const root=join(tmp.path,'app');
  cli(true,'create',root,'app-support');
  const target=join(root,'runtime/sdk80.d.ts');
  const original=readFileSync(target,'utf8');
  assert.equal(original,readFileSync(join(dir('app-support'),'runtime/sdk80.d.ts'),'utf8').replaceAll('\r\n','\n'));
  assert.equal(cli(true,'types',root,'--check').declarations.changed,false);
  const uiPath=join(root,'ui.json');
  const u=JSON.parse(readFileSync(uiPath,'utf8'));
  u.business.platform.routes[0].name='different';
  writeFileSync(uiPath,JSON.stringify(u));
  assert.equal(cli(false,'types',root,'--check').error.code,'TYPES_STALE');
  assert.equal(readFileSync(target,'utf8'),original);
  const archive=build(root);
  assert.equal(cli(true,'types',root).declarations.changed,true);
  assert.match(readFileSync(target,'utf8'),/"different"/);
  assert.deepEqual(build(root),archive);
  writeFileSync(target,'// Hand-written declaration\n');
  assert.equal(cli(false,'types',root).error.code,'TYPES_CONFLICT');
  assert.equal(readFileSync(target,'utf8'),'// Hand-written declaration\n');
});

test('app type check refuses a leftover declaration that grants game methods to an app',()=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'types80-game-'));
  const root=join(tmp.path,'app');
  cli(true,'create',root,'app-service');
  const gameFile=join(root,'runtime/sdk70-game.d.ts');
  const source=readFileSync(join(cwd,'src/sdk70-game.d.ts'));
  writeFileSync(gameFile,source);
  const pkg=inspect(build(root));
  for (const checking of [true,false]) {
    assert.throws(()=>types80(root,pkg,checking),e=>e.issue?.code==='TYPES_CONFLICT');
  }
  assert.deepEqual(readFileSync(gameFile),source);
});

test('TypeScript infers per-route arguments, projected rows, nullable columns, game grants and read-only watches',()=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'types-check-'));
  const cases={
    'app-service':[
      "const value: string = (await sdk.api('lookup',['device'])).rows[0][0].message",
      "const renderMode: 'none' = sdk.surface",
      "const canvas: null = sdk.canvas",
      "// @ts-expect-error a lookup requires a single string",
      "sdk.api('lookup',[1])",
      "// @ts-expect-error a required tuple cannot be omitted",
      "sdk.api('lookup')",
      "// @ts-expect-error external integrations do not support watch",
      "sdk.watch('lookup',['device'],()=>{})",
      "// @ts-expect-error unprojected backend fields never reach the app",
      "const absent = (await sdk.api('lookup',['device'])).rows[0][0].private",
    ],
    'app-tournament':[
      "const saved:boolean|null = (await sdk.api('save',[true])).rows[0][0].expanded",
      "sdk.watch('load',[],data=>data?.rows[0][0].expanded)",
      "const maybeSave = Math.random() > 0.5 ? 'save' : 'load'",
      "// @ts-expect-error a union route must be narrowed before passing write arguments",
      "sdk.api(maybeSave,[true])",
      "// @ts-expect-error the empty read tuple cannot be used for a possible write",
      "sdk.api(maybeSave,[])",
      "if (maybeSave === 'load') sdk.api(maybeSave)",
      "else sdk.api(maybeSave,[true])",
      "// @ts-expect-error the configured form endpoint is host-only",
      "sdk.api('register',['Demo','solo','1','true'])",
      "// @ts-expect-error mutations are not watchable",
      "sdk.watch('save',[false],()=>{})",
      "// @ts-expect-error app cannot execute a game move",
      'sdk.move(1)',
    ],
    'platform-tasks':[
      "const task:boolean|null = (await sdk.api('save',['task',true])).rows[1][0].done",
      "const key:string = (await sdk.api('remove',['task'])).rows[0][0].id",
      "const read = Math.random() > 0.5 ? 'list' : 'filter'",
      "// @ts-expect-error filter needs a boolean while list accepts no parameters",
      "sdk.watch(read,[],()=>{})",
      "if (read==='filter') sdk.watch(read,[true],()=>{})",
      "// @ts-expect-error deletes return identifiers only",
      "const missing = (await sdk.api('remove',['task'])).rows[0][0].done",
      "// @ts-expect-error argument order is checked",
      "sdk.api('save',[false,'task'])",
    ],
    'fullstack-guide':[
      "const device:string|null = (await sdk.api('load')).rows[0][0].device",
      "// @ts-expect-error undeclared method",
      "sdk.api('unknown')",
    ],
    'game-diary':[
      'sdk.move(1,[])',
      "sdk.watch('today',[],data=>data?.rows[0][0].day)",
      "const canvas: '2d' = sdk.surface",
      "const sameArgs = Math.random() > 0.5 ? 'today' : 'team'",
      "sdk.api(sameArgs)",
      "sdk.watch(sameArgs,[],()=>{})",
      "// @ts-expect-error server event route",
      "sdk.api('checkin')",
    ],
  };
  for (const [name,lines] of Object.entries(cases)) {
    const project=join(tmp.path,name);
    cli(true,'create',project,name);
    const info=inspect(build(project));
    const result=types80(project,info);
    assert.equal(types80(project,info,true).changed,false);
    assert.ok(result.routes.length);
    compile(project,'async function example(){\n'+lines.join('\n')+'\n}\n');
  }
  for(const name of sampleSet80) {
    const {ui}=inspect(build(dir(name)));
    assert.ok(projectRoutes(ui.business.platform,'80').every(r=>!r.name.includes('register')));
  }
});
