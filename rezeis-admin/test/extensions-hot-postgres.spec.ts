import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import { Test } from '@nestjs/testing';
import { noticeArchive } from './helpers/extension-fixture';
import { ConflictException, ExecutionContext, ForbiddenException } from '@nestjs/common';
import request from 'supertest';
import { HotController } from '../src/modules/extensions/hot.controller';
import { ExtensionPreviewGuard } from '../src/modules/extensions/admin-extensions.controller';
import { AdminJwtAuthGuard } from '../src/modules/auth/guards/admin-jwt-auth.guard';
import { AdminStepUpService } from '../src/modules/auth/services/admin-step-up.service';
import { RbacService } from '../src/modules/rbac/services/rbac.service';
import { ConfigService } from '@nestjs/config';
import { CompatibleExtensionRegistry } from '../src/modules/extensions/extensions.module';
import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createHotReader } from '../src/modules/extensions/hot-broker';
import { HotRegistry } from '../src/modules/extensions/hot-registry';

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'Requires TEST_DATABASE_URL (PostgreSQL concurrency job)';
const fixture = (name: string) => readFileSync(join(__dirname,'fixtures/hot',name));

it('loads signed hot modules, grants exact operations and revokes across running processes', { skip }, async () => {
  process.env.DATABASE_URL = url;
  const db = new PrismaService();
  const owner = { id: randomUUID(), tokenVersion: 0 };
  const other = { id: randomUUID(), tokenVersion: 0 };
  const trust = fixture('test-trust.json').toString();
  const env = { REZEIS_EXTENSIONS_PREVIEW: 'true', REZEIS_HOT_PUBLISHERS: '[' + trust + ']' };
  const first = fixture('neix-hot-1.0.0.rzx');
  const second = fixture('neix-hot-1.1.0.rzx');
  let calls = 0;
  let hold = false;
  function latch() {
    let release!: () => void;
    const promise = new Promise<void>(resolve => { release = resolve; });
    return { promise, resolve: release };
  }
  const gate = latch();
  const started = latch();
  const hot = new HotRegistry(db, env, createHotReader(async (request) => {
    calls++;
    assert.equal(request.ownerId, owner.id);
    assert.deepEqual(Object.keys(request).sort(), ['extensionId','generation','installationId','operation','ownerId','sha256','version']);
    if (hold) { started.resolve(); await gate.promise; }
    return request.operation === 'premium.status' ? { active:true, daysLeft:7 } : { devices:5, online:2, push:3 };
  }));
  const replica = new HotRegistry(db, env);
  const registry = new CompatibleExtensionRegistry(db, new ConfigService({ REZEIS_EXTENSIONS_PREVIEW: true }),
    { surfaceStatus: async () => ({ state:'live', view:CabinetView.all() }) } as never, replica);
  const headers = { 'x-reiwa-client':'surface=api; version=0.9.7.72; instance=reiwa',
    'x-reiwa-capabilities':'web.extension-cards,web.extension-compute' };
  await db.$connect();
  await db.adminUser.createMany({ data:[owner,other].map(({id}) => ({
    id,login:id,loginNormalized:id,passwordHash:'unused',role:UserRole.DEV,
  })) });
  let id: string | undefined;
  try {
    const install = async (archive: Buffer) => {
      const review = await hot.inspect(owner,archive);
      return hot.install(owner,archive,{ sha256:review.sha256,generation:review.generation });
    };
    const installed = await install(first);
    id = installed.installationId;
    assert.equal(installed.enabled,false);
    const command = (action: string, generation: number, extra = {}) => hot.command(owner,installed.installationId,
      { action,generation,...extra });
    const activate = (item: { generation:number; sha256:string; permissions:string[] }) =>
      command('activate',item.generation,{ sha256:item.sha256,grants:item.permissions });
    await assert.rejects(activate({ ...installed, permissions: installed.permissions.slice(1) }));
    const active = await activate(installed);
    const read = { generation:active.generation, operation:'premium.status' };
    assert.deepEqual(await hot.read(owner,id,read),{active:true,daysLeft:7});
    await assert.rejects(hot.read(other,id,read));
    await assert.rejects(hot.read(owner,id,{ ...read, operation:'campaigns.publish' }));
    await assert.rejects(hot.read(owner,id,{ ...read, projectId:'foreign' }));
    assert.equal(calls,1);
    const calculate = (revision: number) => replica.calculate(installed.installationId,{revision,inputs:[50,3]},'profile');
    assert.deepEqual((await calculate(active.generation))?.results,[16]);
    assert.equal(calls,1);
    await assert.rejects(registry.command(other,id,{action:'disable',generation:active.generation,requestId:randomUUID()}));
    assert.deepEqual(await registry.profile({}),[]);
    assert.deepEqual(await registry.list(),[]);
    const cards = await registry.profile(headers);
    assert.deepEqual(await registry.dashboard(),cards);
    assert.deepEqual((await registry.profileCompute(headers,{id, revision:active.generation,inputs:[50,3]}))?.results,[16]);
    assert.equal(cards.length,1);
    assert(!/wasm|ownerId|native.summary|sha256|broker/.test(JSON.stringify(cards)));
    hold = true;
    const pending = hot.read(owner,id,{ ...read, operation:'native.summary' });
    await started.promise;
    const update = await install(second);
    gate.resolve();
    await assert.rejects(pending);
    assert.deepEqual(await replica.cards('cabinet.profile',4),[]);
    await assert.rejects(calculate(active.generation));
    await assert.rejects(activate(installed));
    const updated = await activate(update);
    assert.deepEqual((await calculate(updated.generation))?.results,[17]);
    assert.deepEqual((await registry.profileCompute(headers,{id, revision:updated.generation,inputs:[50,3]}))?.results,[17]);
    assert.equal(await registry.profileCompute(headers,{id, revision:active.generation,inputs:[50,3]}),null);
    await assert.rejects(hot.versions(other, id));
    await assert.rejects(registry.versions(id));
    const history = await hot.versions(owner,id);
    assert.equal(history.versions.length, 2);
    assert((history.usage?.calls ?? 0) >= 2);
    assert.equal(history.totals?.bytes, first.length + second.length);
    assert.equal((await registry.diagnostics()).items.some(row => row.id === id), false);
    const recoveryHot = new HotRegistry(db, { ...env, REZEIS_EXTENSIONS_SAFE_MODE:'true' });
    assert.deepEqual(await recoveryHot.cards('cabinet.profile',4),[]);
    await assert.rejects(recoveryHot.read(owner,id,{...read,generation:updated.generation}));
    await assert.rejects(recoveryHot.inspect(owner,first));
    assert.equal((await recoveryHot.list(owner))[0].enabled,true);
    const target = { version:installed.version,sha256:installed.sha256 };
    await assert.rejects(command('rollback',updated.generation,{target:{...target,sha256:update.sha256}}));
    const rollback = await command('rollback',updated.generation,{target});
    assert(!rollback.enabled);
    const previous = await activate({ ...installed,generation:rollback.generation });
    assert.deepEqual((await calculate(previous.generation))?.results,[16]);
    await db.adminUser.update({where:{id:owner.id},data:{tokenVersion:1}});
    await assert.rejects(hot.list(owner));
    assert.deepEqual(await replica.cards('cabinet.profile',4),[]);
    assert.equal('unavailable' in (await hot.list({...owner,tokenVersion:1}))[0],true);
    await db.adminUser.update({where:{id:owner.id},data:{tokenVersion:0}});
    env.REZEIS_HOT_PUBLISHERS = '[]';
    await assert.rejects(calculate(previous.generation));
    const off = await command('disable',previous.generation);
    assert.deepEqual(await registry.dashboard(),[]);
    assert.deepEqual(await registry.profile(headers),[]);
    env.REZEIS_HOT_PUBLISHERS = '[' + trust + ']';
    await assert.rejects(calculate(previous.generation));
    const removed = await command('remove',off.generation);
    assert(removed.removed);
    await assert.rejects(install(second));
    const restored = await install(first);
    assert(!restored.enabled);
    await command('purge',restored.generation,{confirm:'erase-local-data'});
    assert.equal((await hot.list(owner)).length,0);
    assert.equal(await db.extensionPackage.count({where:{installationId:id}}),0);

    // HTTP path, same running Nest instance and Postgres. Only credentials are synthetic.
    let permitted = true;
    const module = await Test.createTestingModule({
      controllers:[HotController], providers:[ExtensionPreviewGuard,
        {provide:HotRegistry,useValue:hot},
        {provide:ConfigService,useValue:new ConfigService({REZEIS_EXTENSIONS_PREVIEW:true})},
        {provide:RbacService,useValue:{hasPermission:async () => permitted}},
        {provide:AdminStepUpService,useValue:{assertConfirmed:async (input:{credential:{password:string}}) => {
          if (input.credential.password !== 'test-only') throw new ForbiddenException();
        }}},
      ],
    }).overrideGuard(AdminJwtAuthGuard).useValue({canActivate(ctx:ExecutionContext) {
      ctx.switchToHttp().getRequest().user = {...owner,isActive:true,role:UserRole.DEV};
      return true;
    }}).compile();
    const app = module.createNestApplication({logger:false});
    try {
      await app.init();
      const http = request(app.getHttpServer());
      const base = '/admin/extensions/hot';
      const file = first.toString('base64');
      permitted = false;
      await http.post(base+'/inspect').send({file}).expect(403);
      permitted = true;
      const inspected = await http.post(base+'/inspect').send({file}).expect(200);
      const approval = {sha256:inspected.body.sha256,generation:0};
      await http.post(base+'/install').send({file,approval}).expect(403);
      const credential = {confirmPassword:'test-only'};
      const saved = await http.post(base+'/install').send({file,approval,...credential}).expect(200);
      id = saved.body.installationId;
      assert.notEqual(id,installed.installationId);
      const endpoint = base+'/'+id+'/command';
      const activeRow = await http.post(endpoint).send({...credential,command:{...approval,generation:1,
        action:'activate',grants:saved.body.permissions}}).expect(200);
      assert.equal(activeRow.body.profile.ownerId,owner.id);
      const newGeneration = activeRow.body.generation;
      const listed = await http.get(base).expect(200);
      assert(!/wasm|test-only|tokenVersion/.test(listed.text));
      assert.equal(listed.body.items[0].profile.generation,newGeneration);
      await http.post(endpoint).send({command:{generation:newGeneration,action:'disable'}}).expect(403);
      await http.post(endpoint).send({...credential,command:{generation:newGeneration,action:'disable'}}).expect(200);
      await http.post(base+'/'+id+'/read').send({generation:newGeneration,operation:'premium.status'}).expect(403);
    } finally { await app.close(); }
  } finally {
    gate.resolve();
    if (id) await db.extensionInstallation.deleteMany({where:{id}});
    await db.adminAuditLog.deleteMany({where:{adminUserId:owner.id}});
    await db.adminUser.deleteMany({where:{id:{in:[owner.id,other.id]}}});
    await db.$disconnect();
  }
});

// Both registries share the same card budget and transaction lock.
for (const slot of ['admin.dashboard', 'cabinet.profile']) {
  it('reserves the fourth ' + slot + ' card across both package formats', { skip }, async () => {
    process.env.DATABASE_URL = url;
    const db = new PrismaService();
    const owner = { id: randomUUID(), tokenVersion: 0 };
    const env = {
      REZEIS_EXTENSIONS_PREVIEW: 'true',
      REZEIS_HOT_PUBLISHERS: '[' + fixture('test-trust.json').toString() + ']',
    };
    const hot = new HotRegistry(db, env);
    const registry = new CompatibleExtensionRegistry(db, new ConfigService({
      REZEIS_CRYPT_KEY: randomUUID(), REZEIS_EXTENSIONS_PREVIEW: true,
    }), { surfaceStatus: async () => ({ state: 'live', view: CabinetView.all() }) } as never, hot);
    const ids: string[] = [];
    await db.adminUser.create({ data: {
      id: owner.id, login: owner.id, loginNormalized: owner.id, passwordHash: 'unused', role: UserRole.DEV,
    } });
    try {
      const file = fixture('neix-hot-1.0.0.rzx');
      const { sha256 } = await hot.inspect(owner, file);
      const sandbox = await hot.install(owner, file, { sha256, generation: 0 });
      ids.push(sandbox.installationId);
      const enableHot = (generation: number) => hot.command(owner, sandbox.installationId, {
        action: 'activate', generation, sha256, grants: sandbox.permissions,
      });
      const add = async () => {
        const bytes = noticeArchive('org.example.p' + randomUUID(), '1.0.0', [slot]);
        const { review } = await registry.inspect(owner, bytes);
        const row = await registry.confirm(owner, bytes, { review, requestId: randomUUID() });
        ids.push(row.id);
        const pkg = (await registry.detail(row.id)).current;
        return () => registry.command(owner, row.id, {
          action: 'activate', generation: row.generation, requestId: randomUUID(),
          sha256: pkg.sha256, grants: ['ui.' + slot],
        });
      };
      for (let i = 0; i < 3; i++) await (await add())();
      const last = await add();
      const enabled = await enableHot(sandbox.generation);
      const collision = (await registry.inspect(owner,
        noticeArchive('org.example.p' + randomUUID(), '1.0.0', [slot]))).preflight.conflicts[0];
      assert.equal(collision.used, 4);
      assert.equal(collision.occupants.length, 3);
      assert(!JSON.stringify(collision).includes(sandbox.extensionId));
      await assert.rejects(last(), ConflictException);
      const off = await hot.command(owner, sandbox.installationId, { action: 'disable', generation: enabled.generation });
      await last();
      await assert.rejects(enableHot(off.generation), ConflictException);
      assert.equal(await db.extensionInstallation.count({
        where: { id: { in: ids }, enabled: true },
      }), 4);
    } finally {
      await db.extensionInstallation.deleteMany({ where: { id: { in: ids } } });
      await db.adminAuditLog.deleteMany({ where: { adminUserId: owner.id } });
      await db.adminUser.deleteMany({ where: { id: owner.id } });
      await db.$disconnect();
    }
  });
}
