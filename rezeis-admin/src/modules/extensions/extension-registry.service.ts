import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import {
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ExtensionInstallation, ExtensionPackage, Prisma } from '@prisma/client';
import { z } from 'zod';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CurrentAdminInterface } from '../auth/interfaces/current-admin.interface';
import { active35 } from './game35-shared';
import { connectorAllowed90, readApproval60, sectionLayout60 } from './fullstack60';
import { rehearse80 } from './rehearsal80';
import { cancel50 } from './platform-data50';
import { activateGame35 } from './policy35';
import { calculateChain, diagnostics34, inspectChain } from './wasm-registry';
import { accepts, runCompute, verifyProgram } from './extension-compute';
import { runFlow, searchOverride, type PanelFix } from './extension-runtime';
import { PANEL_VERSION, panelAnnouncement } from '../reiwa-peers/panel-capabilities';
import { CABINET_CAPABILITY } from '../reiwa-peers/cabinet-capabilities';
import { ReiwaPeerRegistry } from '../reiwa-peers/reiwa-peer-registry.service';
import { NOT_ANONYMIZED_USER } from '../users/utils/anonymized-user.util';
import { readReiwaDeclaration, type HeaderBag } from '../reiwa-peers/reiwa-client-headers';
import {
  authSlots, isEntry, projectEntry, placementSlots, grantsSchema, readRegistered, registryBytes, noticeSettings, validate, type NoticePackage,
} from './extension-package';
import {
  checkLimits, permitsModules, inspectUpload, lockRegistry, readAsset, readLimits, referencesAsset, saveParts, updateLimits, validationMemory,
} from './extension-storage';

import { runtimeSlots, forPanel, activeGrants, archivedVersion, conflicts, measure, recovery, requestedPanel, storage, usageOf, versionPage } from './extension-operations';
import { studioEvent, applyEvent, type StudioApp, type Facts, type StudioEvent, type Surface } from './studio';

const subscriber = z.union([
  z.strictObject({ userId: z.string().min(1).max(96) }),
  z.strictObject({ telegramId: z.string().regex(/^[1-9]\d{0,17}$/) }),
]);

const resource = { slot: z.string().max(64), path: z.string().min(1).max(180), revision: z.int().positive() };
const cabinetResource = z.union([
  z.strictObject({ ...resource, slot: z.enum(['cabinet.login', 'cabinet.register']), sha256: z.hash('sha256') }),
  z.strictObject({ ...resource, id: z.uuid(), identity: subscriber }),
]);
const adminResource = z.strictObject({
  ...resource, revision: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.int().max(2147483647)),
});

const tabRequest = z.strictObject({
  identity: subscriber,
  answer: z.union([z.strictObject({
    id: z.uuid(), revision: z.int().positive(), accountId: z.string().min(1).max(96),
    step: z.int().min(0).max(11), choice: z.int().min(0).max(3),
  }), z.strictObject({
    id: z.uuid(), revision: z.int().positive(), accountId: z.string().min(1).max(96), event: studioEvent,
  })]).optional(),
});

const computeRequest = z.strictObject({
  revision: z.int().positive(),
  inputs: z.array(z.int().min(-1_000_000).max(1_000_000)).min(1).max(4),
});
const flowRequest = z.strictObject({
  id: z.uuid(), revision: z.int().positive(), path: z.array(z.int().min(0).max(3)).max(12),
});

const REVIEW_MS = 10 * 60 * 1000;
const commandBase = {
  requestId: z.uuid(),
  generation: z.int().positive(),
};
const commandSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...commandBase, action: z.literal('configure'), settings: noticeSettings }),
  z.strictObject({ ...commandBase, action: z.literal('activate'), grants: grantsSchema, sha256: z.hash('sha256') }),
  z.strictObject({ ...commandBase, action: z.literal('disable') }),
  z.strictObject({ ...commandBase, action: z.literal('rollback'),
    target: z.strictObject({ version: archivedVersion, sha256: z.hash('sha256') }).optional(),
  }),
  z.strictObject({ ...commandBase, action: z.literal('uninstall') }),
]);
const confirmation = z.strictObject({
  requestId: z.uuid(),
  review: z.string().regex(/^\d{13}\.\d{1,10}\.[a-f0-9]{64}(?:\.\d{1,4})?$/),
});
type Actor = Pick<CurrentAdminInterface, 'id' | 'tokenVersion'>;
type Tx = Prisma.TransactionClient;
type Registry = PrismaService | Tx;
type Receipt = Pick<ExtensionInstallation, 'id' | 'generation'>;

function conflict(code = 'EXTENSION_CONFLICT'): never {
  throw new ConflictException({ code, message: code });
}

// A version remains immutable after rollback. Preview and rehearsal must not
// approve replacement bytes that the install transaction is going to reject.
async function incompatibleUpdate(db: Registry, row: ExtensionInstallation, before: NoticePackage, pkg: NoticePackage) {
  const { version, publisher, type } = pkg.manifest;
  if (row.publisher !== publisher || before.manifest.type !== type ||
      before.ui.hotfix?.target !== pkg.ui.hotfix?.target ||
      !!before.ui.compute !== !!pkg.ui.compute || !!before.ui.business !== !!pkg.ui.business) return true;
  if (row.removed) return before.sha256 !== pkg.sha256;
  if (!newer(version, row.currentVersion)) return true;
  const archived = await db.extensionPackage.findUnique({
    where: { installationId_version: { installationId: row.id, version } },
    select: { sha256: true },
  });
  return !!archived && archived.sha256 !== pkg.sha256;
}

function newer(next: string, current: string): boolean {
  const baseline = current.split('.').map(Number);
  for (const [i, part] of next.split('.').entries()) {
    if (Number(part) !== baseline[i]) return Number(part) > baseline[i];
  }
  return false;
}

function checked(pkg: ExtensionPackage | null, key?: string): NoticePackage {
  if (!pkg) conflict();
  const parsed = readRegistered(Buffer.from(pkg.archive), pkg.sha256, key);
  if (parsed.sha256 !== pkg.sha256 || parsed.manifest.version !== pkg.version) conflict();
  return parsed;
}

type ProfileSupport = { sdk90?: boolean; forms?: boolean; catalog?: boolean; fullstack?: boolean; platform?: boolean; runtime?: boolean; gameStudio?: boolean; canvas?: boolean; business?: boolean; packages: boolean; studio: boolean; tabs: boolean; placements: boolean; cards: boolean; points: boolean; actions: boolean; flows: boolean; compute: boolean };

function supported({ ui, index }: NoticePackage, support: ProfileSupport): boolean {
  if ((ui.business?.arena || ui.business?.board || ui.business?.studio) && !support.canvas) return false;
  if (ui.business?.sdk90 && !support.sdk90) return false;
  if (ui.business?.platform?.fullstack?.forms && !support.forms) return false;
  if (ui.business?.sdk70 && (!support.catalog ||
      (!support.placements && ui.business.runtime?.placements.some(place => !['profile','admin'].includes(place))))) return false;
  if (ui.business?.platform?.fullstack && !support.fullstack) return false;
  if (ui.business?.platform && !support.platform) return false;
  if (ui.business?.runtime && (!support.runtime || !support.canvas)) return false;
  if (ui.business?.studio && !support.gameStudio) return false;
  if (ui.business && !support.business) return false;
  if (index && !support.packages && ui.slots.some(place => place.startsWith('cabinet.'))) return false;
  if ((ui.studio?.cabinet || ui.skin) && !support.studio) return false;
  if (ui.slots.includes('cabinet.tabs') && !support.tabs) return false;
  if (!support.placements && ui.slots.some(place => place.startsWith('cabinet.') && place !== 'cabinet.profile')) return false;
  return !ui.slots.includes('cabinet.profile') ||
    (support.cards && (!ui.pointsGoal || support.points) && (!ui.actions || support.actions) &&
      (!ui.compute || support.compute) && (!ui.flow || support.flows));
}

function checkGrants(pkg: NoticePackage, grants: string[]): void {
  if (pkg.manifest.permissions.length !== grants.length ||
      pkg.manifest.permissions.some(key => !grants.includes(key))) conflict('EXTENSION_GRANTS_REQUIRED');
}

// Only explicitly declared fields can override a package. The public projection never
// includes form definitions, unused scenarios, or the operator's raw settings object.
function resolveSettings(pkg: NoticePackage, stored: unknown) {
  const ui = pkg.ui;
  const settings = validate(noticeSettings, stored ?? ui.defaults, 'settings');
  const { values, parameters: overrides, auth, placement, audience, tabStyle, home, ...display } = settings;
  if (home && (!ui.home || !!home.admin !== !!ui.home.admin || !!home.cabinet !== !!ui.home.cabinet)) {
    conflict('EXTENSION_SETTINGS');
  }
  if ((audience && (!ui.slots.includes('cabinet.tabs') || (audience.plan && audience.subscription === 'inactive'))) || (tabStyle && !ui.tab) || (auth && (!ui.auth || (auth.collapse && auth.layout !== 'providers-first'))) ||
      (placement && !ui.placement)) conflict('EXTENSION_SETTINGS');
  const specs = ui.compute?.parameters ?? [];
  if (overrides?.some(item => !specs.some(spec => spec.key === item.key && accepts(spec, item.value)))) {
    conflict('EXTENSION_SETTINGS');
  }
  const parameters = specs.map(spec => overrides?.find(item => item.key === spec.key)?.value ?? spec.initial);
  const fields = ui.fields;
  const scenario = fields?.scenario?.options.find(option => option.id === values?.scenario);
  if (!!ui.flow !== (display.passPercent !== undefined) ||
      (values && (!fields || Object.keys(values).some(key => !Object.keys(fields).includes(key)))) ||
      (values?.scenario !== undefined && !scenario)) conflict('EXTENSION_SETTINGS');
  return {
    settings, display, parameters,
    title: values?.title ?? pkg.manifest.name,
    flow: scenario?.flow ?? ui.flow,
    page: ui.page && {
      ...ui.page, title: values?.pageTitle ?? ui.page.title, message: values?.pageMessage ?? ui.page.message,
      ...(values?.pageCode && { code: values.pageCode }),
    },
    goal: ui.pointsGoal && { ...ui.pointsGoal, target: values?.goal ?? ui.pointsGoal.target },
  };
}

@Injectable()
export class ExtensionRegistryService {
  public constructor(
    private readonly db: PrismaService,
    private readonly config: ConfigService,
    private readonly peers: ReiwaPeerRegistry,
  ) {}

  private get registryKey() {
    return this.config.get<string>('REZEIS_CRYPT_KEY');
  }

  public async developerSnapshot(actor: Actor, target?: unknown) {
    const input=target===undefined ? null : validate(z.strictObject({
      id:z.uuid(),generation:z.int().positive(),
    }),target,'snapshot');
    const status=await this.peers.surfaceStatus('api');
    if (recovery() || status.state!=='live' || !status.version || !/^\d+(?:\.\d+){1,3}$/.test(status.version)) conflict();
    const panel=panelAnnouncement(true);
    const scope = await this.db.$transaction(async tx=>{
      await lockRegistry(tx,actor);
      if (!input) return {};
      if (!this.registryKey) conflict();
      const {row,spec}=await active35(tx,input.id,this.registryKey);
      if (row.generation!==input.generation || !spec.platform?.fullstack || !spec.runtime) conflict();
      const policy=await tx.extensionPlatform.findFirst({where:{installationId:row.id,generation:row.generation}});
      if (!policy) conflict();
      const caps=readApproval60(spec.platform,policy.approval);
      const hidden=sectionLayout60(spec.platform,caps,spec.runtime.placements)
        .filter(p=>p.position==='hidden').map(p=>p.place);
      const disabled=new Set(policy.disabled);
      for(const entry of spec.platform.fullstack.integrations??[]) {
        if (!caps.origins?.some(o=>o.alias===entry.route) || !connectorAllowed90(spec.platform,caps,entry.route)) disabled.add(entry.route);
      }
      return {permissions:row.grants, hidden, disabled:[...disabled]};
    });
    return {
      panel: { version:panel.version, capabilities:panel.capabilities.filter(c=>c.startsWith('panel.extension-')) },
      cabinet: { version:status.version, capabilities:status.view.capabilities.filter(c=>c.startsWith('web.extension-')) },
      ...scope,
    };
  }

  public limits() {
    return readLimits(this.db);
  }

  public setLimits(actor: Actor, body: unknown) {
    return updateLimits(this.db, actor, body);
  }

  private async profileSupport() {
    const status = await this.peers.surfaceStatus('api');
    const cards = status.state === 'live' && status.view.can(CABINET_CAPABILITY.extensionCards);
    return {
      cards,
      business: cards && status.view.can(CABINET_CAPABILITY.extensionBusiness),
      canvas: cards && status.view.can(CABINET_CAPABILITY.extensionCanvas),
      sdk90: cards && status.view.can(CABINET_CAPABILITY.extensionSdk90),
      forms: cards && status.view.can(CABINET_CAPABILITY.extensionForms),
      catalog: cards && status.view.can(CABINET_CAPABILITY.extensionCatalog),
      fullstack: cards && status.view.can(CABINET_CAPABILITY.extensionFullstack),
      platform: cards && status.view.can(CABINET_CAPABILITY.extensionPlatform),
      runtime: cards && status.view.can(CABINET_CAPABILITY.extensionRuntime),
      gameStudio: cards && status.view.can(CABINET_CAPABILITY.extensionGameStudio),
      packages: status.state === 'live' && status.view.can(CABINET_CAPABILITY.extensionPackages),
      studio: status.state === 'live' && status.view.can(CABINET_CAPABILITY.extensionStudio),
      tabs: status.state === 'live' && status.view.can(CABINET_CAPABILITY.extensionTabs),
      placements: status.state === 'live' && status.view.can(CABINET_CAPABILITY.extensionPlacements),
      points: cards && status.view.can(CABINET_CAPABILITY.extensionPoints),
      compute: cards && status.view.can(CABINET_CAPABILITY.extensionCompute),
      flows: cards && status.view.can(CABINET_CAPABILITY.extensionFlows),
      actions: cards && status.view.can(CABINET_CAPABILITY.extensionActions),
    };
  }

  private async compatibility(pkg: NoticePackage) {
    const cabinet = pkg.ui.slots.filter(slot => slot.startsWith('cabinet.'));
    const waiting = cabinet.length && !supported(pkg, await this.profileSupport());
    const { index: _index, ...display } = pkg;
    return { ...display, ...(pkg.ui.hotfix && { panelVersion: PANEL_VERSION }), unsupported: waiting ? cabinet : [] };
  }

  private async authorize(pkg: NoticePackage, grants: string[]) {
    checkGrants(pkg, grants);
    if (pkg.ui.hotfix && pkg.ui.hotfix.panelVersion !== PANEL_VERSION) conflict('EXTENSION_PANEL_VERSION');
    if ((await this.compatibility(pkg)).unsupported.length) conflict('EXTENSION_UNSUPPORTED');
  }

  private signature(actor: Actor, digest: string, row: ExtensionInstallation | null, deadline: number): string {
    const key = this.config.get<string>('REZEIS_CRYPT_KEY');
    if (!key) throw new ServiceUnavailableException();
    const purposeKey = createHmac('sha256', key).update('rezeis/extension-review/1').digest();
    return createHmac('sha256', purposeKey)
      .update(JSON.stringify([actor.id, actor.tokenVersion, digest, row?.id, row?.generation, deadline]))
      .digest('hex');
  }

  public async trial(actor: Actor, id:string, body:unknown, bytes?:Buffer) {
    const input=validate(z.strictObject({ generation:z.coerce.number().int().positive(),
      version:archivedVersion, sha256:z.hash('sha256'), sample:z.literal('true').optional() }),body,'trial');
    if (recovery()) conflict();
    const upload=bytes && inspectUpload(bytes);
    return this.db.$transaction(async tx=>{
      await lockRegistry(tx,actor);
      const row=await tx.extensionInstallation.findUnique({where:{id}});
      if (!row || row.enabled || row.removed || row.generation!==input.generation ||
          row.currentVersion===input.version || row.extensionId.startsWith('hot:')) conflict();
      const a=await this.current(tx,row);
      const b=upload || await this.current(tx,row,input.version);
      if (b.sha256!==input.sha256 || b.manifest.version!==input.version || b.manifest.id!==row.extensionId ||
          b.manifest.publisher!==row.publisher || b.manifest.type!==a.manifest.type ||
          (upload && await incompatibleUpdate(tx, row, a, b))) conflict();
      if (upload) await checkLimits(tx,b);
      resolveSettings(b,row.settings);
      return rehearse80(tx,id,a,b,input.sample==='true');
    },{timeout:90_000}).catch(()=>conflict());
  }

  public async inspect(actor: Actor, bytes: Buffer) {
    if (recovery()) conflict('EXTENSION_RECOVERY');
    const pkg = inspectUpload(bytes);
    const policy = await checkLimits(this.db, pkg);
    if (pkg.ui.compute && 'wasm' in pkg.ui.compute) await verifyProgram(pkg.ui.compute.wasm);
    if (pkg.index?.modules && policy) {
      pkg.index.declaredPages = await inspectChain(pkg, bytes, policy.wasm);
      if (pkg.packageStats) {
        pkg.packageStats.memoryPages = pkg.index.declaredPages;
        pkg.packageStats.metadataBytes = registryBytes(pkg, bytes, this.registryKey).byteLength;
      }
    }
    const row = await this.db.extensionInstallation.findUnique({ where: { extensionId: pkg.manifest.id } });
    const previous = row ? await this.current(this.db, row) : null;
    const effectiveSettings = resolveSettings(pkg, row?.settings).settings;
    const prior = previous && resolveSettings(previous, row?.settings);
    const occupants = await activeGrants(this.db, pkg.ui.hotfix ? PANEL_VERSION : undefined, this.registryKey);
    const collisions = conflicts(pkg.manifest.permissions, occupants, row?.id);
    const invalidUpdate = !!row && !!previous && await incompatibleUpdate(this.db, row, previous, pkg);
    const disableFirst = !!row?.enabled && !!previous && (
      [pkg, previous].some(p => !!(p.ui.skin || p.ui.studio || p.ui.tab || p.ui.home || p.ui.hotfix || p.ui.business || p.ui.compute)) ||
      pkg.manifest.permissions.length !== row.grants.length || pkg.manifest.permissions.some(g => !row.grants.includes(g))
    );
    const deadline = Date.now() + REVIEW_MS;
    const pages = pkg.index?.declaredPages;
    const digest = pages === undefined ? pkg.sha256 : pkg.sha256 + '/v2/' + pages;
    const review = `${deadline}.${row?.generation ?? 0}.${this.signature(actor, digest, row, deadline)}` +
      (pages === undefined ? '' : '.' + pages);
    return {
      ...await this.compatibility(pkg), review, expiresAt: new Date(deadline),
      preflight: { conflicts: collisions, invalidUpdate, disableFirst },
      installationId: row?.id ?? null, currentVersion: row?.currentVersion ?? null,
      grants: row?.grants ?? [], beforePermissions: previous?.manifest.permissions ?? [],
      previousAudience: previous && prior && pkg.ui.slots.some(place => place.startsWith('cabinet.') && !previous.ui.slots.includes(place)) ? {
        title: prior.title,
        ...(prior.page && { page: prior.page }),
        ...(previous.ui.blocks && { blocks: previous.ui.blocks }),
        settings: prior.settings,
        enabled: row?.enabled,
      } : null,
      effectiveSettings,
      operation: !row ? 'install' : row.removed ? 'restore' : 'update',
    };
  }

  // Inspection of all standard extensions is explicit. Never infer a future
  // cabinet's capabilities from a target panel version alone.
  public async diagnostics(target?: string) {
    const panel = validate(requestedPanel, target ?? PANEL_VERSION, 'panelVersion');
    const rows = await this.db.extensionInstallation.findMany({
      orderBy: { extensionId: 'asc' }, take: 50,
      select: { id: true, extensionId: true, generation: true, grants: true, publisher: true,
        enabled: true, removed: true, currentVersion: true, settings: true, wasmUsage: true },
    });
    const standard = rows.filter(r => !r.extensionId.startsWith('hot:') &&
      !r.grants.some(g => g.startsWith('host.')) && grantsSchema.safeParse(r.grants).success);
    const [ready, packages, totals] = await Promise.all([
      this.profileSupport(), this.currentPackages(standard), storage(this.db, standard.map(row => row.id)),
    ]);
    const active = forPanel(rows.filter(r => r.enabled && !r.removed), packages, panel, this.registryKey);
    const items = [];
    for (const row of standard) {
      const { id, extensionId, currentVersion, enabled, removed, generation } = row;
      const base = { id, extensionId, currentVersion, enabled, removed, generation,
        ...totals.get(id), usage: usageOf(id, generation) };
      try {
        const pkg = checked(packages.get(id) ?? null, this.registryKey);
        const { manifest, ui } = pkg;
        if (!['declarative', 'hotfix', 'module'].includes(manifest.type)) continue;
        if (manifest.id !== row.extensionId || manifest.publisher !== row.publisher) conflict();
        resolveSettings(pkg, row.settings);
        if (enabled) checkGrants(pkg, row.grants);
        items.push({
          ...base, ...(pkg.index?.modules && { wasm: diagnostics34(row.wasmUsage, generation) }), sdk: manifest.apiVersion, required: ui.hotfix?.panelVersion ?? null,
          incompatible: !!ui.hotfix && ui.hotfix.panelVersion !== panel,
          waiting: !supported(pkg, ready), packageStats: pkg.packageStats,
          conflicts: conflicts(manifest.permissions, active, row.id),
        });
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        items.push({ ...base, broken: true });
      }
    }
    return { current: PANEL_VERSION, target: panel, recovery: recovery(), items, memory: validationMemory() };
  }

  public async versions(id: string, offset?: string) {
    const row = await this.db.extensionInstallation.findUnique({ where: { id } });
    if (!row || row.extensionId.startsWith('hot:') || row.grants.some(g => g.startsWith('host.'))) {
      throw new NotFoundException();
    }
    const current = await this.current(this.db, row);
    if (!['declarative', 'hotfix', 'module'].includes(current.manifest.type)) throw new NotFoundException();
    return { generation: row.generation, ...await versionPage(this.db, id, offset) };
  }

  // The Bot Map may link to the host's consent screen. No plugin URL,
  // code, user identity or capability token is copied into a Telegram button.
  public async botLinks60() {
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return [];
    const rows = await this.db.extensionInstallation.findMany({
      where: { enabled: true, removed: false, grants: { hasEvery: ['ui.cabinet.profile', 'fullstack.ui'] } },
      orderBy: { id: 'asc' }, take: 28,
    });
    const result = [];
    for (const row of rows) {
      try {
        const pkg = await this.current(this.db, row);
        checkGrants(pkg, row.grants);
        if (pkg.ui.business?.platform?.fullstack && pkg.ui.business.runtime?.placements.includes('profile')) {
          result.push({ id: row.id, generation: row.generation, name: pkg.manifest.name, ...(pkg.ui.business.sdk70 && {catalog:true}) });
        }
      } catch { /* No button for a damaged or replaced package. */ }
    }
    return result;
  }

  public async launches60() {
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return [];
    return this.db.extensionInstallation.findMany({
      where: { enabled: true, removed: false, grants: { hasEvery: ['runtime.admin', 'fullstack.ui'] } },
      select: { id: true, generation: true, extensionId: true, currentVersion: true },
      orderBy: { id: 'asc' }, take: 28,
    });
  }

  public async list() {
    const rows = await this.db.extensionInstallation.findMany({
      orderBy: { extensionId: 'asc' },
      select: {
        id: true, extensionId: true, publisher: true, generation: true, currentVersion: true,
        previousVersion: true, enabled: true, removed: true, updatedAt: true, grants: true,
        wasmUsage: { select: { autoDisabled: true, generation: true } },
      },
    });
    if (!rows.length) return [];
    const byId = await this.currentPackages(rows);
    const ready = await this.profileSupport();
    return rows.map(({ wasmUsage, ...row }) => {
      const autoDisabled = !!wasmUsage && wasmUsage.generation === row.generation && wasmUsage.autoDisabled;
      try {
        const pkg = checked(byId.get(row.id) ?? null, this.registryKey);
        const { manifest, ui } = pkg;
        if (manifest.id !== row.extensionId || manifest.publisher !== row.publisher) conflict();
        return {
          ...row, autoDisabled, name: manifest.name, slots: ui.slots, waiting: !supported(pkg, ready),
          kind: manifest.type, incompatible: !!ui.hotfix && ui.hotfix.panelVersion !== PANEL_VERSION,
        };
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        return { ...row, name: null, slots: [] };
      }
    });
  }

  private async currentPackages(rows: Pick<ExtensionInstallation, 'id' | 'currentVersion'>[]) {
    // Fetch only the current versions, not every archive in the version history.
    const packages = await this.db.extensionPackage.findMany({
      where: { OR: rows.map(row => ({ installationId: row.id, version: row.currentVersion })) },
    });
    return new Map(packages.map(pkg => [pkg.installationId, pkg]));
  }

  private async current(db: Registry, row: ExtensionInstallation, version = row.currentVersion) {
    const pkg = checked(await db.extensionPackage.findUnique({
      where: { installationId_version: { installationId: row.id, version } },
    }), this.registryKey);
    if (pkg.manifest.id !== row.extensionId || pkg.manifest.publisher !== row.publisher) conflict();
    return pkg;
  }

  public async detail(id: string) {
    const row = await this.db.extensionInstallation.findUnique({ where: { id } });
    if (!row) throw new NotFoundException();
    const current = await this.current(this.db, row);
    const usage = current.index?.modules ? await this.db.extensionWasmUsage.findUnique({ where: { installationId: id } }) : null;
    return { ...row, autoDisabled: usage?.generation === row.generation && usage.autoDisabled, current: await this.compatibility(current), effectiveSettings: row.settings ?? current.ui.defaults };
  }

  // Match a single revision for this exact running panel. Never cache overrides across requests.
  private async activeFixes(db: Registry, target: PanelFix['target']) {
    const rows = await db.extensionInstallation.findMany({
      where: { enabled: true, removed: false, grants: { has: 'fix.' + target } },
    });
    const fixes: PanelFix[] = [];
    for (const row of rows) {
      const current = await this.current(db, row);
      checkGrants(current, row.grants);
      const fix = current.ui.hotfix;
      if (fix?.target === target && fix.panelVersion === PANEL_VERSION) fixes.push(fix);
    }
    return fixes;
  }

  private async activeFix(target: PanelFix['target']) {
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return null;
    try {
      const fixes = await this.activeFixes(this.db, target);
      return fixes.length === 1 ? fixes[0] : null;
    } catch {
      // A damaged or unreadable installation must leave native behavior available.
      return null;
    }
  }

  public async userSearch(input?: string) {
    if (!input?.trim()) return null;
    const fix = await this.activeFix('users.search');
    return fix?.target === 'users.search' ? searchOverride(fix, input) : null;
  }

  public async partnerSearch(target: 'partners.search' | 'withdrawals.search', input: string) {
    const fix = await this.activeFix(target);
    return fix?.target === target ? searchOverride(fix, input) : null;
  }

  public async transactionSearch(input: string) {
    const fix = await this.activeFix('transactions.search');
    return fix?.target === 'transactions.search' ? searchOverride(fix, input)?.value : undefined;
  }

  public async userCsvHeader() {
    const fix = await this.activeFix('users.csv');
    return fix?.target === 'users.csv' ? { bom: fix.bom } : undefined;
  }

  public dashboard() {
    return this.cards('ui.admin.dashboard');
  }

  // Only serve a file referenced by the approved surface. Reading the same
  // archive from the other surface is not permission to enumerate its assets.
  private async asset(id: string, { revision, slot, path }: z.infer<typeof cabinetResource> | z.infer<typeof adminResource>,
    expectedDigest?: string) {
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) throw new NotFoundException();
    const where = { id, enabled: true, removed: false, generation: revision };
    const row = await this.db.extensionInstallation.findFirst({ where });
    if (!row) throw new NotFoundException();
    const pkg = await this.current(this.db, row);
    checkGrants(pkg, row.grants);
    const allowed = pkg.ui.slots.some(place => place === slot || (place === 'cabinet.auth' && isEntry(slot)));
    if (!allowed || (expectedDigest && pkg.sha256 !== expectedDigest) ||
        !referencesAsset(pkg, slot, path)) throw new NotFoundException();
    const file = await readAsset(this.db, id, pkg, path);
    if (recovery() || !await this.db.extensionInstallation.findFirst({
      where: { ...where, currentVersion: row.currentVersion, grants: { equals: row.grants } }, select: { id: true },
    })) throw new NotFoundException();
    return file;
  }

  public async adminAsset(id: string, query: unknown) {
    const args = validate(adminResource, query, 'asset');
    if (!args.slot.startsWith('admin.')) throw new NotFoundException();
    return this.asset(id, args);
  }

  public async cabinetAsset(headers: HeaderBag, body: unknown) {
    const args = validate(cabinetResource, body, 'asset');
    const { slot, revision } = args;
    if (!slot.startsWith('cabinet.') || recovery() ||
        this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) throw new NotFoundException();
    let id: string;
    if ('sha256' in args) {
      const current = (await this.placement(slot, headers)).find(card =>
        card.revision === revision && card.sha256 === args.sha256);
      if (!current) throw new NotFoundException();
      id = current.id;
    } else {
      if (isEntry(slot)) throw new NotFoundException();
      id = args.id;
      if (slot === 'cabinet.tabs') {
        // Reuse the full audience, subscription and account eligibility check.
        const tabs = await this.tabs(headers, { identity: args.identity });
        if (!tabs?.cards.some(card => card.id === id && card.revision === revision)) throw new NotFoundException();
      } else {
        const cards = await this.placement(slot, headers);
        if (!cards.some(card => card.id === id && card.revision === revision)) throw new NotFoundException();
        const identity = args.identity;
        const match = 'userId' in identity ? { id: identity.userId } : { telegramId: BigInt(identity.telegramId) };
        if (!await this.db.user.findFirst({
          where: { ...match, ...NOT_ANONYMIZED_USER, isBlocked: false }, select: { id: true },
        })) throw new NotFoundException();
      }
    }
    const file = await this.asset(id, args, 'sha256' in args ? args.sha256 : undefined);
    return { mime: file.mime, base64: file.bytes.toString('base64') };
  }

  private async studioState(db: Registry, row: ExtensionInstallation, side: Surface, id: string,
    app: StudioApp, facts: Facts, event?: StudioEvent) {
    const key = { installationId: row.id, version: row.currentVersion, principal: side + ':' + id };
    const where = { installationId_version_principal: key };
    const prior = await db.extensionState.findUnique({ where, select: { sequence: true, values: true } });
    const state = prior ?? { sequence: 0, values: app.initial };
    if (!event) return state;
    const next = applyEvent(app, state, event, facts);
    if (!next) conflict();
    await db.extensionState.upsert({
      where, update: next,
      create: { ...key, ...next, ...(side === 'admin' ? { adminId: id } : { userId: id }) },
    });
    return next;
  }

  public async adminEvent(actor: Actor, id: string, body: unknown) {
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) throw new NotFoundException();
    const { revision, event } = validate(z.strictObject({ revision: z.int().positive(), event: studioEvent }), body, 'event');
    return this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM extension_installations WHERE id = ${id} FOR SHARE`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'studio:' + id + ':' + actor.id})::bigint)`;
      const row = await tx.extensionInstallation.findFirst({ where: { id, enabled: true, removed: false, generation: revision } });
      if (!row) conflict();
      const pkg = await this.current(tx, row);
      checkGrants(pkg, row.grants);
      const app = pkg.ui.studio?.admin;
      if (!app?.persist) conflict();
      return this.studioState(tx, row, 'admin', actor.id, app, {}, event);
    });
  }

  public async placement(name: string, headers?: HeaderBag, actor?: Actor) {
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return [];
    const slot = placementSlots.find(value => value === name);
    if (!slot) return [];
    if (slot === 'cabinet.tabs') return [];
    if (!headers) return slot.startsWith('admin.') ? this.cards('ui.' + slot, undefined, actor) : [];
    const caller = readReiwaDeclaration(headers);
    if (!slot.startsWith('cabinet.') || caller?.surface !== 'api' ||
        !caller.capabilities.includes(CABINET_CAPABILITY.extensionPlacements)) return [];
    const support = await this.profileSupport();
    if (!support.placements) return [];
    support.sdk90 &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionSdk90);
    support.forms &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionForms);
    support.catalog &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionCatalog);
    support.fullstack &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionFullstack);
    support.platform &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionPlatform);
    support.studio &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionStudio);
    support.packages &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionPackages);
    if (slot === 'cabinet.auth') return [];
    if (Object.prototype.hasOwnProperty.call(runtimeSlots, slot)) {
      const current = support.runtime && [CABINET_CAPABILITY.extensionRuntime, CABINET_CAPABILITY.extensionBusiness,
        CABINET_CAPABILITY.extensionCanvas, CABINET_CAPABILITY.extensionCompute, CABINET_CAPABILITY.extensionCards]
        .every(feature => caller.capabilities.includes(feature));
      if (current) return this.cards(['ui.' + slot, runtimeSlots[slot as keyof typeof runtimeSlots]], support);
    }
    // Login/register and their mutually exclusive fallback must see the same installation snapshot.
    return this.cards(isEntry(slot) ? ['ui.' + slot, 'ui.cabinet.auth'] : 'ui.' + slot, support);
  }

  // Private per subscriber. Never put eligibility, keys or answers into shared placements.
  public async tabs(headers: HeaderBag, body: unknown) {
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return null;
    const caller = readReiwaDeclaration(headers);
    if (caller?.surface !== 'api' || !caller.capabilities.includes(CABINET_CAPABILITY.extensionTabs) ||
        !caller.capabilities.includes(CABINET_CAPABILITY.extensionPlacements)) return null;
    const support = await this.profileSupport();
    if (!support.tabs || !support.placements) return null;
    support.sdk90 &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionSdk90);
    support.forms &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionForms);
    support.catalog &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionCatalog);
    support.fullstack &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionFullstack);
    support.platform &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionPlatform);
    support.studio &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionStudio);
    support.packages &&= caller.capabilities.includes(CABINET_CAPABILITY.extensionPackages);
    const { identity, answer } = validate(tabRequest, body, 'tabs');
    return this.db.$transaction(async tx => {
      const match = 'userId' in identity ? { id: identity.userId } : { telegramId: BigInt(identity.telegramId) };
      if (answer) {
        // Order writes on the same step. Disable/update must wait for an in-flight answer.
        await tx.$queryRaw`SELECT id FROM extension_installations WHERE id = ${answer.id} FOR SHARE`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'tab:' + answer.id + ':' + answer.accountId})::bigint)`;
      }
      const activeTabs = { enabled: true, removed: false, grants: { has: 'ui.cabinet.tabs' } };
      const rows = await tx.extensionInstallation.findMany({
        where: activeTabs,
        orderBy: { id: 'asc' }, take: 4,
      });
      if (!rows.length) return null;
      const user = await tx.user.findFirst({
        where: { ...match, ...NOT_ANONYMIZED_USER, isBlocked: false },
        select: {
          id: true, language: true, points: true,
          subscriptions: {
            where: { status: 'ACTIVE', OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
            select: { planSnapshot: true, deviceLimit: true },
          },
        },
      });
      if (!user || (answer && user.id !== answer.accountId)) return null;
      const candidates = [];
      let accepted = !answer;
      for (const row of rows) {
        try {
          const pkg = await this.current(tx, row);
          checkGrants(pkg, row.grants);
          const tab = pkg.ui.tab;
          if (!tab || !pkg.ui.slots.includes('cabinet.tabs') || !supported(pkg, support)) continue;
          const { settings, display, title, page } = resolveSettings(pkg, row.settings);
          const filter = settings.audience;
          if (filter && (
            (filter.users.length && !filter.users.includes(user.id)) ||
            (filter.language !== 'all' && user.language !== filter.language) ||
            (filter.subscription !== 'all' && (filter.subscription === 'active') !== !!user.subscriptions.length) ||
            (filter.plan && !user.subscriptions.some(s => (s.planSnapshot as Prisma.JsonObject | null)?.id === filter.plan))
          )) continue;
          const app = pkg.ui.studio?.cabinet;
          const facts: Facts = {};
          if (app) {
            if (row.grants.includes('display.self.points')) facts.points = user.points;
            if (row.grants.includes('read.self.subscriptions')) facts.subscriptions = user.subscriptions.length;
            if (row.grants.includes('read.self.deviceLimit')) facts.deviceLimit = Math.min(2147483647,
              user.subscriptions.reduce((sum, sub) => sum + Math.max(0, sub.deviceLimit), 0));
          }
          const event = answer?.id === row.id && 'event' in answer ? answer.event : undefined;
          if (event && (!app?.persist || answer?.revision !== row.generation)) return null;
          const state = app?.persist ? await this.studioState(tx, row, 'cabinet', user.id, app, facts, event) : undefined;
          if (event) accepted = true;
          const questions = tab.questions ?? [];
          const key = { installationId: row.id, version: row.currentVersion, userId: user.id };
          const where = { installationId_version_userId: key };
          const prior = questions.length ? await tx.extensionProgress.findUnique({ where }) : null;
          const answers = prior?.answers ?? [];
          if (answer?.id === row.id && 'step' in answer) {
            if (answer.revision !== row.generation || answer.step > answers.length ||
                !questions[answer.step]?.choices[answer.choice]) return null;
            if (answer.step === answers.length) {
              answers.push(answer.choice);
              await tx.extensionProgress.upsert({ where, create: { ...key, answers }, update: { answers } });
            } else if (answers[answer.step] !== answer.choice) return null;
            accepted = true;
          }
          const next = answers.length < questions.length ? questions[answers.length] : undefined;
          const scored = questions.filter(q => q.correct !== undefined).length;
          candidates.push({
            id: row.id, revision: row.generation, component: 'notice' as const, title, ...display,
            ...(app && { app, facts, state }),
            page, blocks: pkg.ui.blocks, destination: tab.destination,
            icon: settings.tabStyle?.icon ?? tab.icon, order: settings.tabStyle?.order ?? tab.order,
            total: questions.length, step: answers.length,
            ...(next && { prompt: { label: next.label, choices: next.choices } }),
            ...(!next && scored > 0 && {
              scored, score: questions.filter((q, i) => q.correct === answers[i]).length,
            }),
          });
        } catch (error) {
          if (!(error instanceof HttpException)) throw error;
        }
      }
      if (recovery()) return null;
      // Only the answered tab is locked. Other tabs can be revoked or
      // reconfigured while we load their archive and user-specific state.
      const live = accepted && candidates.length ? await tx.extensionInstallation.findMany({
        where: { ...activeTabs, id: { in: candidates.map(card => card.id) } },
        select: { id: true, generation: true },
      }) : [];
      const cards = candidates.filter(card => live.some(row => row.id === card.id && row.generation === card.revision));
      return accepted ? { accountId: user.id, cards: cards.sort((a, b) => a.order - b.order) } : null;
    });
  }

  public async tabReport(id: string) {
    const row = await this.db.extensionInstallation.findFirst({ where: { id, removed: false } });
    if (!row) throw new NotFoundException();
    const { ui } = await this.current(this.db, row);
    if (!ui.tab?.questions) throw new NotFoundException();
    const counts = await this.db.$queryRaw<{ step: number; choice: number; count: number }[]>`
      SELECT a.ord::int AS step, a.choice, count(*)::int AS count
      FROM extension_progress p CROSS JOIN LATERAL
        unnest(p.answers) WITH ORDINALITY AS a(choice, ord)
      WHERE p.installation_id = ${id} AND p.version = ${row.currentVersion}
      GROUP BY a.ord, a.choice`;
    return {
      revision: row.generation,
      totals: ui.tab.questions.map((q, i) => q.choices.map((_, j) =>
        counts.find(c => c.step === i + 1 && c.choice === j)?.count ?? 0)),
    };
  }

  public async profile(headers: HeaderBag) {
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return [];
    const caller = readReiwaDeclaration(headers);
    if (caller?.surface !== 'api' || !caller.capabilities.includes(CABINET_CAPABILITY.extensionCards)) return [];
    const support = await this.profileSupport();
    if (!support.cards) return [];
    return this.cards('ui.cabinet.profile', {
      packages: support.packages && caller.capabilities.includes(CABINET_CAPABILITY.extensionPackages),
      studio: false, tabs: false, cards: true, placements: support.placements && caller.capabilities.includes(CABINET_CAPABILITY.extensionPlacements),
      points: support.points && caller.capabilities.includes(CABINET_CAPABILITY.extensionPoints),
      compute: support.compute && caller.capabilities.includes(CABINET_CAPABILITY.extensionCompute),
      flows: support.flows && caller.capabilities.includes(CABINET_CAPABILITY.extensionFlows),
      actions: support.actions && caller.capabilities.includes(CABINET_CAPABILITY.extensionActions),
    });
  }

  public async profileCompute(headers: HeaderBag, body: unknown) {
    const { id, revision, inputs } = validate(computeRequest.extend({ id: z.uuid() }), body, 'compute');
    const card = (await this.profile(headers)).find(item => item.id === id && item.revision === revision);
    if (card?.component !== 'compute') return null;
    return this.calculate(id, { revision, inputs }, 'profile');
  }

  public async calculate(id: string, body: unknown, mode: 'preview' | 'profile' | 'dashboard') {
    const { revision, inputs } = validate(computeRequest, body, 'compute');
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return null;
    const where = { id, enabled: mode !== 'preview', removed: false, generation: revision };
    const row = await this.db.extensionInstallation.findFirst({ where });
    if (!row) return null;
    const pkg = await this.current(this.db, row);
    if (!pkg.ui.compute || pkg.ui.business) return null;
    if (mode !== 'preview') {
      checkGrants(pkg, row.grants);
      const slot = mode === 'profile' ? 'cabinet.profile' : 'admin.dashboard';
      if (!pkg.ui.slots.includes(slot)) return null;
    }
    const { parameters } = resolveSettings(pkg, row.settings);
    const program = pkg.ui.compute;
    const result = await measure(row.id, revision, () => 'wasm' in program
      ? runCompute(program, inputs, parameters)
      : calculateChain(this.db, row, pkg, inputs, parameters));
    if (!result) return null;
    // Do not deliver a result for a revision revoked during the child process.
    const live = await this.db.extensionInstallation.findFirst({ where, select: { id: true } });
    return live ? { revision, results: result } : null;
  }

  public async flow(headers: HeaderBag, body: unknown) {
    const { id, revision, path } = validate(flowRequest, body, 'flow');
    const card = (await this.profile(headers)).find(item => item.id === id && item.revision === revision);
    if (!card || card.component !== 'flow') return null;
    const row = await this.db.extensionInstallation.findFirst({
      where: { id, enabled: true, removed: false, generation: revision },
    });
    if (!row) return null;
    const pkg = await this.current(this.db, row);
    checkGrants(pkg, row.grants);
    const { flow } = resolveSettings(pkg, row.settings);
    if (!flow || !card.passPercent) return null;
    return runFlow(flow, card.passPercent, path);
  }

  // This response is private. Recheck active grants independently of the shared card request.
  public async profilePoints(headers: HeaderBag, body: unknown) {
    const identity = validate(subscriber, body, 'subscriber');
    const ids = (await this.profile(headers)).filter(card => card.pointsGoal).map(card => card.id);
    if (!ids.length) return null;
    const user = await this.db.user.findFirst({
      where: {
        ...NOT_ANONYMIZED_USER, isBlocked: false,
        ...('userId' in identity ? { id: identity.userId } : { telegramId: BigInt(identity.telegramId) }),
      },
      select: { id: true, points: true },
    });
    return user && { accountId: user.id, points: user.points, ids };
  }

  private async cards(request: string | string[], support?: ProfileSupport, actor?: Actor) {
    if (recovery()) return [];
    const grants = typeof request === 'string' ? [request] : request;
    const active = () => this.db.extensionInstallation.findMany({
      where: { enabled: true, removed: false, grants: { hasSome: grants }, NOT: { grants: { has: 'catalog.launch' } } },
      orderBy: { id: 'asc' }, take: 4,
    });
    // Package and Studio reads can straddle a disable, update or reactivation.
    // Rebuild once from the new generation, then withhold only still-changing cards.
    let rows = await active();
    for (let attempt = 0; rows.length; attempt++) {
      const cards = await this.projectCards(rows, grants, support, actor);
      const latest = await active();
      const unchanged = new Set(rows.filter(row => latest.some(next =>
        next.id === row.id && next.generation === row.generation)).map(row => row.id));
      if (attempt || (unchanged.size === rows.length && unchanged.size === latest.length)) {
        return cards.filter(card => unchanged.has(card.id));
      }
      rows = latest;
    }
    return [];
  }

  private async projectCards(rows: ExtensionInstallation[], grants: string[], support?: ProfileSupport, actor?: Actor) {
    const byId = await this.currentPackages(rows);
    const cards = [];
    for (const row of rows) {
      try {
        const pkg = checked(byId.get(row.id) ?? null, this.registryKey);
        if (pkg.manifest.id !== row.extensionId || pkg.manifest.publisher !== row.publisher) conflict();
        checkGrants(pkg, row.grants);
        if (support && !supported(pkg, support)) continue;
        const { settings, display, title, page, goal } = resolveSettings(pkg, row.settings);
        const grant = grants.find(key => pkg.ui.slots.some(place => 'ui.' + place === key));
        // Shared placements carry only a launch hint, never a program or personal data.
        // On open, Reiwa rechecks the installation through the per-account game API.
        const runtime = support?.runtime && (!pkg.ui.business?.platform || support.platform) && pkg.ui.business?.runtime?.placements.find(place =>
          grants.includes('runtime.' + place));
        if (pkg.ui.hotfix || (pkg.ui.business ? !runtime : !grant)) continue;
        let placement: { position: 'before' | 'after'; order: number } = { position: 'after', order: 90 };
        let replace = false;
        const business = pkg.ui.business;
        if (runtime && business?.platform?.fullstack) {
          const policy = await this.db.extensionPlatform.findFirst({
            where: { installationId: row.id, generation: row.generation }, select: { approval: true },
          });
          const grant = readApproval60(business.platform, policy?.approval);
          const chosen = sectionLayout60(business.platform, grant, business.runtime!.placements).find(item => item.place === runtime);
          if (!chosen || chosen.position === 'hidden') continue;
          placement = { position: chosen.position, order: chosen.order };
          replace = chosen.replace;
        }
        const app = grant?.startsWith('ui.admin.') ? pkg.ui.studio?.admin : pkg.ui.studio?.cabinet;
        if (app?.persist && !actor) continue;
        const state = app?.persist && actor ? await this.studioState(this.db, row, 'admin', actor.id, app, {}) : undefined;
        cards.push({
          ...(app && { app, state, revision: row.generation }),
          ...(pkg.ui.flow && { revision: row.generation }),
          ...(runtime && { runtime, ...(replace && { replace: true as const }), revision: row.generation, placement }),
          ...(!runtime && pkg.ui.compute && {
            revision: row.generation,
            compute: { action: pkg.ui.compute.action, inputs: pkg.ui.compute.inputs, outputs: pkg.ui.compute.outputs },
          }),
          id: row.id, component: runtime ? 'notice' as const : pkg.ui.component, title, ...display,
          ...(pkg.ui.home && { home: grant === 'ui.admin.dashboard'
            ? { admin: (settings.home ?? pkg.ui.home).admin }
            : { cabinet: (settings.home ?? pkg.ui.home).cabinet } }),
          ...(pkg.ui.tab && { tabStyle: settings.tabStyle ?? { icon: pkg.ui.tab.icon, order: pkg.ui.tab.order } }),
          ...(pkg.ui.auth && projectEntry(settings.auth ?? pkg.ui.auth)),
          ...(pkg.ui.skin?.bannerAsset && { revision: row.generation, sha256: pkg.sha256 }),
          ...(pkg.ui.skin && { skin: pkg.ui.skin }),
          ...(pkg.ui.placement && { placement: settings.placement ?? pkg.ui.placement }),
          ...(pkg.ui.actions && { actions: pkg.ui.actions }),
          ...(goal && { pointsGoal: goal }),
          ...(page && { page }),
          ...(pkg.ui.blocks && { blocks: pkg.ui.blocks }),
        });
      } catch (error) {
        // A broken stored notice must not suppress the other dashboard notices.
        if (!(error instanceof HttpException)) throw error;
      }
    }
    return cards.sort((a, b) => (a.tabStyle?.order ?? a.placement?.order ?? 50) - (b.tabStyle?.order ?? b.placement?.order ?? 50));
  }

  public async confirm(actor: Actor, bytes: Buffer, body: unknown): Promise<Receipt> {
    if (recovery()) conflict('EXTENSION_RECOVERY');
    const { requestId, review } = validate(confirmation, body, 'confirmation');
    const pkg = inspectUpload(bytes);
    const { id: extensionId, publisher, version } = pkg.manifest;
    const [expiry, generation, signature, pages] = review.split('.');
    if (!!pkg.index?.modules !== (pages !== undefined) || Number(pages) > 2048) conflict('EXTENSION_REVIEW_EXPIRED');
    const digest = pages === undefined ? pkg.sha256 : pkg.sha256 + '/v2/' + pages;
    if (pkg.index?.modules) pkg.index.declaredPages = Number(pages);
    return this.write(actor, requestId, ['confirm', pkg.sha256, review], async tx => {
      const row = await tx.extensionInstallation.findUnique({ where: { extensionId } });
      if ((row?.generation ?? 0) !== Number(generation)) conflict();
      const expected = this.signature(actor, digest, row, Number(expiry));
      if (Number(expiry) <= Date.now() || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) {
        conflict('EXTENSION_REVIEW_EXPIRED');
      }
      await checkLimits(tx, pkg);
      const archive = { version, sha256: pkg.sha256, archive: registryBytes(pkg, bytes, this.registryKey) };
      if (!row) {
        if (await tx.extensionInstallation.count() >= 50) conflict('EXTENSION_LIMIT');
        const created = await tx.extensionInstallation.create({
          data: { extensionId, publisher, currentVersion: version, packages: { create: archive } },
        });
        if (pkg.index) await saveParts(tx, created.id, version, bytes);
        return { action: 'install', row: created, digest: pkg.sha256 };
      }
      if (row.publisher !== publisher) conflict();
      const installed = await this.current(tx, row);
      resolveSettings(pkg, row.settings);
      if (installed.manifest.type !== pkg.manifest.type || installed.ui.hotfix?.target !== pkg.ui.hotfix?.target) conflict('EXTENSION_KIND');
      if (!!installed.ui.compute !== !!pkg.ui.compute || !!installed.ui.business !== !!pkg.ui.business) conflict('EXTENSION_KIND');
      if ((pkg.ui.skin || installed.ui.skin || pkg.ui.studio || installed.ui.studio || pkg.ui.hotfix || pkg.ui.business || pkg.ui.compute || pkg.ui.tab || installed.ui.tab || pkg.ui.home || installed.ui.home) && row.enabled) conflict('EXTENSION_DISABLE_FIRST');
      const existing = await tx.extensionPackage.findUnique({
        where: { installationId_version: { installationId: row.id, version } },
      });
      if (existing && existing.sha256 !== pkg.sha256) conflict();
      if (row.removed) {
        // Reattaching retained settings requires the exact previously accepted artifact.
        if (version !== row.currentVersion || !existing) conflict();
      } else {
        if (!newer(version, row.currentVersion)) conflict();
        if (row.enabled) await this.authorize(pkg, row.grants);
      }
      if (!existing) {
        await tx.extensionPackage.create({ data: { ...archive, installationId: row.id } });
        if (pkg.index) await saveParts(tx, row.id, version, bytes);
      }
      if (installed.ui.business?.platform) await cancel50(tx, row.id);
      const updated = await tx.extensionInstallation.update({
        where: { id: row.id },
        data: {
          generation: { increment: 1 }, removed: false, currentVersion: version,
          previousVersion: row.removed ? row.previousVersion : row.currentVersion,
        },
      });
      return { action: row.removed ? 'restore' : 'update', row: updated, digest: pkg.sha256 };
    });
  }

  public async command(actor: Actor, id: string, body: unknown): Promise<Receipt> {
    const cmd = validate(commandSchema, body, 'command');
    return this.write(actor, cmd.requestId, [id, cmd], async tx => {
      const row = await tx.extensionInstallation.findUnique({ where: { id } });
      if (!row || row.removed) throw new NotFoundException();
      if (row.generation !== cmd.generation) conflict();
      const data: Prisma.ExtensionInstallationUpdateInput = { generation: { increment: 1 } };
      let digest: string | undefined;
      switch (cmd.action) {
        case 'configure': {
          if (row.enabled) conflict();
          const pkg = await this.current(tx, row);
          if (pkg.ui.hotfix) conflict();
          resolveSettings(pkg, cmd.settings);
          data.settings = cmd.settings;
          break;
        }
        case 'activate': {
          if (recovery()) conflict('EXTENSION_RECOVERY');
          if (row.enabled) conflict();
          const pkg = await this.current(tx, row);
          if (pkg.sha256 !== cmd.sha256) conflict();
          resolveSettings(pkg, row.settings);
          await this.authorize(pkg, cmd.grants);
          if (pkg.ui.business) await activateGame35(tx, row, pkg.ui.business, this.registryKey);
          if (pkg.index?.modules && !permitsModules((await readLimits(tx)).wasm, pkg)) conflict('EXTENSION_UNSUPPORTED');
          if (pkg.ui.hotfix && (await this.activeFixes(tx, pkg.ui.hotfix.target)).length) conflict('EXTENSION_FIX_OCCUPIED');
          if (pkg.ui.auth) {
            const overlap = authSlots.filter(place => place === 'cabinet.auth' || pkg.ui.slots.includes('cabinet.auth') ||
              pkg.ui.slots.includes(place)).map(place => 'ui.' + place);
            if (await tx.extensionInstallation.count({ where: { enabled: true, grants: { hasSome: overlap } } })) {
              conflict('EXTENSION_ENTRY_OCCUPIED');
            }
          }
          const catalog = cmd.grants.includes('catalog.launch');
          if (catalog && await tx.extensionInstallation.count({
            where: { enabled: true, removed: false, grants: { has: 'catalog.launch' } },
          }) >= 24) conflict('EXTENSION_LIMIT');
          for (const grant of cmd.grants) {
            if (grant.startsWith('layout.') &&
                await tx.extensionInstallation.count({ where: { enabled: true, grants: { has: grant } } })) {
              conflict('EXTENSION_LAYOUT_OCCUPIED');
            }
            if (catalog || !grant.startsWith('ui.')) continue;
            // Regular and sandboxed cards share the same four places in the renderer.
            const placements = [grant, 'sandbox.' + grant.slice('ui.'.length)];
            if (await tx.extensionInstallation.count({ where: { enabled: true, grants: { hasSome: placements }, NOT: { grants: { has: 'catalog.launch' } } } }) >= 4) {
              conflict('EXTENSION_LIMIT');
            }
          }
          digest = pkg.sha256;
          data.enabled = true;
          data.grants = cmd.grants;
          break;
        }
        case 'rollback': {
          const version = cmd.target?.version ?? row.previousVersion;
          if (!version || version === row.currentVersion || (cmd.target && row.enabled)) conflict();
          // Do not publish a previous profile text that the operator has not seen.
          if (row.enabled && (row.grants.some(grant => grant.startsWith('ui.cabinet.')) || row.grants.includes('run.studio') || row.grants.includes('run.module.compute') || row.grants.some(grant => grant.startsWith('fix.')))) conflict();
          const pkg = await this.current(tx, row, version);
          if (cmd.target && (pkg.sha256 !== cmd.target.sha256 ||
            !['declarative','hotfix','module'].includes(pkg.manifest.type))) conflict();
          resolveSettings(pkg, row.settings);
          if (row.enabled) await this.authorize(pkg, row.grants);
          digest = pkg.sha256;
          data.currentVersion = version;
          data.previousVersion = cmd.target ? row.currentVersion : null;
          break;
        }
        case 'uninstall':
        case 'disable':
          data.enabled = false;
          data.grants = [];
          data.removed = cmd.action === 'uninstall';
          break;
      }
      // Serialize with locked35 before clearing requests. A concurrent submit can
      // still commit while this command waits for the installation row.
      const updated = await tx.extensionInstallation.update({ where: { id }, data });
      if (row.grants.includes('fullstack.forms')) {
        await tx.$executeRaw`UPDATE extension_submissions80 SET state='withdrawn',payload=NULL
          WHERE installation_id=${id} AND state='pending'`;
      }
      if (cmd.action !== 'activate' && (row.grants.includes('platform.storage') ||
          (!row.enabled && await tx.extensionPlatform?.findUnique({ where: { installationId: id } })))) await cancel50(tx, id);
      return { row: updated, action: cmd.action, digest, previousGrants: row.grants };
    });
  }

  private async write(
    actor: Actor,
    requestId: string,
    intent: unknown,
    apply: (tx: Tx) => Promise<{
      row: ExtensionInstallation; action: string; digest?: string; previousGrants?: string[];
    }>,
  ): Promise<Receipt> {
    const fingerprint = createHash('sha256').update(JSON.stringify(intent)).digest('hex');
    return this.db.$transaction(async tx => {
      // Rare operator writes share one lock: the installation and visible-card limits span rows.
      await lockRegistry(tx, actor);
      const key = { actorId: actor.id, requestId };
      const receipt = await tx.extensionReceipt.findUnique({ where: { actorId_requestId: key } });
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) conflict();
        return { id: receipt.installationId, generation: receipt.generation };
      }
      const { row, action, digest, previousGrants } = await apply(tx);
      await tx.adminAuditLog.create({
        data: {
          adminUserId: actor.id, action: `extensions.${action}`,
          metadata: {
            requestId, installationId: row.id, extensionId: row.extensionId, version: row.currentVersion,
            generation: row.generation, sha256: digest ?? null, grants: row.grants,
            previousGrants: previousGrants ?? [], enabled: row.enabled,
          },
        },
      });
      await tx.extensionReceipt.create({
        data: { ...key, fingerprint, installationId: row.id, generation: row.generation },
      });
      return { id: row.id, generation: row.generation };
    }, { timeout: 30_000 });
  }
}
