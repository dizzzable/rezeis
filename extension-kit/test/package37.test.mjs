import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { build, inspect } from '../src/contract.mjs';
import { Preview } from '../src/preview.mjs';
import { position37, seasonWindow37, replay37, replayCooperative37, shot37, studio37, studioView37 } from '../src/studio37.ts';

const dir = fileURLToPath(new URL('../', import.meta.url));
const pkg = build(join(dir,'examples/studio-arcade'));
const descriptor = inspect(pkg);
const config = descriptor.ui.business.studio;
const [tap, swipe, hold, launch] = config.scenes;
const sample = [250,280,250,280,0,50];
const shots = Array.from({length:5}, (_,i) => [250,280,250,280,i*500,i*500+50]);
const policy = { grants: descriptor.manifest.permissions, supported: ['cabinet.profile'] };
function changed(change) {
  const zip = unzipSync(pkg);
  const manifest = JSON.parse(Buffer.from(zip['manifest.json']));
  const ui = JSON.parse(Buffer.from(zip['ui.json']));
  change(manifest,ui);
  zip['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  zip['ui.json'] = Buffer.from(JSON.stringify(ui));
  return Buffer.from(zipSync(zip, {level:0,mtime:new Date(2000,0,1)}));
}

function cli(pass, ...args) {
  const run = spawnSync(process.execPath,['src/cli.mjs',...args],{cwd:dir,encoding:'utf8',timeout:30000});
  assert.equal(run.status,pass?0:1,run.stderr+run.stdout);
  const json = JSON.parse(run.stdout);
  assert.equal(json.ok,pass);
  return json;
}

test('Game Studio imports validated scenes, round trips the signed-input shape and never overwrites on failure', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(),'studio37-'));
  const root = join(tmp.path,'local'), file = join(tmp.path,'scenes.json');
  cli(true,'create',root,'studio-arcade');
  assert.deepEqual(build(root),pkg);
  writeFileSync(file, JSON.stringify(studio37.parse(config)));
  assert.equal(cli(true,'studio',root,file).sha256,descriptor.sha256);
  assert.deepEqual(build(root),pkg);
  const fresh = {...config,scenes:[tap]};
  writeFileSync(file,JSON.stringify(fresh));
  const result = cli(true,'studio',root,file);
  const made = cli(true,'build',root);
  assert.equal(made.sha256,result.sha256);
  assert.equal(made.sha256,createHash('sha256').update(readFileSync(made.file)).digest('hex'));
  assert.deepEqual(cli(true,'inspect',made.file).business.studio,fresh);
  assert.equal(cli(true,'preview',made.file).simulation.ru[0].business.scenes[0].title,tap.title.ru);
  const source = readFileSync(join(root,'ui.json'));
  for (const bad of [{...fresh,src:'https://remote.invalid'}, {...fresh,tournament:{...fresh.tournament,prizes:[1]}},
    {...fresh,scenes:[]}, {...fresh,scenes:[{...tap,objects:[]}]}]) {
    writeFileSync(file, JSON.stringify(bad));
    cli(false,'studio',root,file);
    assert.deepEqual(readFileSync(join(root,'ui.json')),source);
  }
  const round = cli(true,'simulate',made.file,JSON.stringify({steps:[{sceneId:'sky',samples:shots}]})).simulation;
  assert.deepEqual(round.state,[50,1,50]);
  assert.equal(round.steps[0].rewardIndex,1);
  cli(false,'simulate',made.file,'2');
});

test('rejects spoofed version, shape, unauthorized grants, raw code and reserved prizes', () => {
  const invalid = [
    m=>m.apiVersion='3.5', m=>m.permissions.push('points.debit'),
    (m,u)=>u.business.moves.pop(), (m,u)=>u.business.moves.push(u.business.moves[0]),
    m=>m.permissions.splice(m.permissions.indexOf('game.studio'),1),
    (m,u)=>delete u.business.studio, (m,u)=>u.business.arena={},
    (m,u)=>u.business.moves[0].cost=1, (m,u)=>u.business.leaderboard=false,
    (m,u)=>u.business.studio.tournament.prizes=[99],
    (m,u)=>u.business.studio.scenes[0].objects[0].href='file:///bad',
    (m,u)=>u.business.studio.scenes[0].script='alert(1)',
    (m,u)=>u.business.studio.sprites[0].frames[0][0]='<svg>',
  ];
  for (const edit of invalid) assert.throws(()=>inspect(changed(edit)));
  const reserved = changed((m,u)=>u.business.studio.tournament.prizes=[1]);
  const sim = new Preview(reserved);
  sim.enable(policy);
  assert.equal(sim.simulate({steps:[{sceneId:'sky',samples:shots}]},policy),null);
});

test('limits bad scenes and sprite data identically before use in the browser or host', () => {
  for (const value of [
    {...config,scenes:[tap,tap]}, {...config,scenes:Array(9).fill(tap)},
    {...config,scenes:[{...tap,objects:[tap.objects[0],tap.objects[0]]}]},
    {...config,scenes:[{...tap,seconds:5,shots:200}]},
    {...config,scenes:[{...tap,objects:[{...tap.objects[0],fromMs:31000}]}]},
    {...config,sprites:[]},
    {...config,sprites:[{id:'star',fps:1,frames:[['111','22']]}]},
    {...config,sprites:[{id:'star',fps:1,frames:[['...']]}]},
  ]) assert.equal(studio37.safeParse(value).success,false);
  const view = {config,round:null,lastScore:null,standings:[],rank:null};
  assert.ok(studioView37.safeParse(view).success);
  assert.equal(studioView37.safeParse({...view,rank:5}).success,false);
  assert.equal(studioView37.safeParse({...view,standings:[{rank:1,score:1,self:false,userId:'other'}]}).success,false);
});

test('gesture timing, exact shot count, hit windows, points and streaks are authoritative', () => {
  assert.deepEqual(replay37(tap,shots,2050,1),{score:50,hits:5,elapsed:2050,streak:5});
  const mixed = structuredClone(shots);
  mixed[2].splice(0,4,500,500,500,500);
  assert.deepEqual(replay37(tap,mixed,2050,1),{score:35,hits:4,elapsed:2050,streak:2});
  for(const rows of [shots.slice(1),[...shots,sample],[sample,...shots.slice(1).reverse()],
    [sample,[250,280,250,280,30,480],...shots.slice(2)],[[0,0,250,280,0,0],...shots.slice(1)]])
    assert.equal(replay37(tap,rows,3000,1),null);
  for(const elapsed of [2049,33001,NaN]) assert.equal(replay37(tap,shots,elapsed,1),null);
  assert.equal(shot37(hold,[500,500,500,500,0,649],1),null);
  assert.equal(shot37(hold,[500,500,500,500,0,650],1).delta,10);
  assert.equal(shot37(tap,[250,280,250,280,16000,16000],1).delta,0);
  assert.equal(shot37(swipe,[15,400,985,400,0,10],1),null);
  assert.equal(shot37(swipe,[15,400,985,400,0,120],1200).delta,10);
  assert.notDeepEqual(position37(swipe.objects[0],200,1),position37(swipe.objects[0],200,900));
});

test('a swipe can hit a target that appears under it within one physics step', () => {
  const target = { ...tap.objects[0], shape:'box', motion:'none', x:500, y:500, w:60, h:60,
    vx:0, vy:0, fromMs:15, toMs:16 };
  const trace = [0,500,1000,500,0,30];
  for (const shape of ['box','circle']) {
    const scene = { ...swipe, objects:[{ ...target, shape }] };
    const hit = shot37(scene,trace,1200);
    assert.equal(hit.id,target.id);
    assert.ok(Math.abs(hit.path.at(-1).x-500) < 1e-8);
  }
  const earlier = { ...target, id:'earlier', x:480, fromMs:0, toMs:30 };
  assert.equal(shot37({ ...swipe, objects:[target,earlier] },trace,1200).id,'earlier');
  const expired = { ...target, x:530, fromMs:0, toMs:15 };
  assert.equal(shot37({ ...swipe, objects:[expired] },trace,1200).id,null);
});

test('projectile paths account for gravity, wind and elastic collision with a thin wall', () => {
  const target = {...tap.objects[0],x:100,y:500,w:60,h:60};
  const wall = {...launch.objects[1],x:700,y:500,w:10,h:600};
  const scene = {...launch,wind:0,gravity:0,bounce:100,objects:[target,wall]};
  const drag = [320,500,960,500,0,200];
  const hit = shot37(scene,drag,1);
  assert.equal(hit.id,target.id);
  assert.ok(hit.path.some(p=>p.x===685));
  assert.equal(shot37({...scene,bounce:0},drag,1).id,wall.id);
  const arc = shot37({...scene,gravity:600,wind:-100},drag,1);
  assert.ok(arc.path[10].y>500 && arc.path[10].x<hit.path[10].x);
  assert.ok(arc.path.length<=201);
  assert.equal(shot37(scene,[20,10,20,10,50,180],1),null);
});

test('server replay yields while preserving exact results for complex scenes', async () => {
  const scene = {...launch,shots:40,seconds:120,objects:Array.from({length:30},(_,i)=>
    ({...tap.objects[0],id:'o'+i,x:100+i*25,y:110}))};
  const inputs = Array.from({length:40},(_,i)=>[120,500,740,500,i*2000,i*2000+200]);
  let yields = 0;
  const result = await replayCooperative37(scene,inputs,81000,15,async()=>{yields++});
  assert.ok(yields>0);
  assert.deepEqual(result,replay37(scene,inputs,81000,15));
});

test('only Studio rounds increment the attempt counter across preview calls', () => {
  const preview = new Preview(pkg);
  preview.enable(policy);
  const round = { sceneId:'sky', samples:shots }, tick = { event:'schedule' };
  const run = (...steps) => preview.simulate({ steps },policy);
  assert.equal(run(tick,round).storage[63],1);
  assert.equal(run(tick).storage[63],1);
  assert.equal(run(round,{ ...round, samples:[] }),null);
  assert.equal(run(round).storage[63],2);
  assert.equal(run(round,tick,round).storage[63],4);
});

test('new templates preserve old saves only on the same schema and require fresh permissions on update', () => {
  const preview = new Preview(pkg);
  preview.enable(policy);
  const run=()=>preview.simulate({steps:[{sceneId:'sky',samples:shots},{event:'schedule'}]},policy);
  assert.deepEqual(run().state,[50,1,50]);
  preview.disable();
  assert.equal(run(),null);
  preview.update(changed(m=>m.version='1.0.1'),policy);
  assert.throws(()=>preview.enable({...policy,grants:policy.grants.filter(g=>g!=='game.studio')}));
  preview.enable(policy);
  assert.deepEqual(run().state,[100,2,50]);
  preview.disable();
  preview.rollback(policy);
  preview.enable(policy);
  assert.deepEqual(run().state,[150,3,50]);
});

test('UTC seasons start on the selected date, support practice scenes and reject malformed allowlists', () => {
  const league = {...config.tournament,startsOn:'2027-01-04',sceneIds:['sky'],days:7};
  const day = 86400000, start = Date.UTC(2027,0,4);
  assert.equal(seasonWindow37(league,start-1).active,false);
  assert.deepEqual(seasonWindow37(league,start),{active:true,index:0,start,end:start+7*day});
  assert.equal(seasonWindow37(league,start+7*day).index,1);
  assert.ok(studio37.safeParse({...config,tournament:league}).success);
  for(const patch of [{days:0},{startsOn:'2027-02-29'},{startsOn:'1969-12-31'},{sceneIds:[]},{sceneIds:['absent']},{sceneIds:['sky','sky']}]){
    assert.equal(studio37.safeParse({...config,tournament:{...league,...patch}}).success,false);
  }
});
