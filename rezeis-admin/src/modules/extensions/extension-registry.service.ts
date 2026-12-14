import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import {
  ConflictException,
  ForbiddenException,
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
import { accepts, runCompute, verifyProgram } from './extension-compute';
import { runFlow, searchOverride, type PanelFix } from './extension-runtime';
import { PANEL_VERSION } from '../reiwa-peers/panel-capabilities';
import { CABINET_CAPABILITY } from '../reiwa-peers/cabinet-capabilities';
import { ReiwaPeerRegistry } from '../reiwa-peers/reiwa-peer-registry.service';
import { NOT_ANONYMIZED_USER } from '../users/utils/anonymized-user.util';
import { readReiwaDeclaration, type HeaderBag } from '../reiwa-peers/reiwa-client-headers';
import {
  grantsSchema, inspectPackage, noticeSettings, validate, type NoticePackage,
} from './extension-package';

const subscriber = z.union([
  z.strictObject({ userId: z.string().min(1).max(96) }),
  z.strictObject({ telegramId: z.string().regex(/^[1-9]\d{0,17}$/) }),
]);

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
  z.strictObject({ ...commandBase, action: z.literal('rollback') }),
  z.strictObject({ ...commandBase, action: z.literal('uninstall') }),
]);
const confirmation = z.strictObject({
  requestId: z.uuid(),
  review: z.string().regex(/^\d{13}\.\d{1,10}\.[a-f0-9]{64}$/),
});
type Actor = Pick<CurrentAdminInterface, 'id' | 'tokenVersion'>;
type Tx = Prisma.TransactionClient;
type Registry = PrismaService | Tx;
type Receipt = Pick<ExtensionInstallation, 'id' | 'generation'>;

function conflict(code = 'EXTENSION_CONFLICT'): never {
  throw new ConflictException({ code, message: code });
}

function newer(next: string, current: string): boolean {
  const baseline = current.split('.').map(Number);
  for (const [i, part] of next.split('.').entries()) {
    if (Number(part) !== baseline[i]) return Number(part) > baseline[i];
  }
  return false;
}

function checked(pkg: ExtensionPackage | null): NoticePackage {
  if (!pkg) conflict();
  const parsed = inspectPackage(Buffer.from(pkg.archive));
  if (parsed.sha256 !== pkg.sha256 || parsed.manifest.version !== pkg.version) conflict();
  return parsed;
}

type ProfileSupport = { cards: boolean; points: boolean; actions: boolean; flows: boolean; compute: boolean };

function supported(ui: NoticePackage['ui'], support: ProfileSupport): boolean {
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
  const { values, parameters: overrides, ...display } = settings;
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

  private async profileSupport() {
    const status = await this.peers.surfaceStatus('api');
    const cards = status.state === 'live' && status.view.can(CABINET_CAPABILITY.extensionCards);
    return {
      cards,
      points: cards && status.view.can(CABINET_CAPABILITY.extensionPoints),
      compute: cards && status.view.can(CABINET_CAPABILITY.extensionCompute),
      flows: cards && status.view.can(CABINET_CAPABILITY.extensionFlows),
      actions: cards && status.view.can(CABINET_CAPABILITY.extensionActions),
    };
  }

  private async compatibility(pkg: NoticePackage) {
    const waiting = pkg.ui.slots.includes('cabinet.profile') &&
      !supported(pkg.ui, await this.profileSupport());
    return { ...pkg, ...(pkg.ui.hotfix && { panelVersion: PANEL_VERSION }), unsupported: waiting ? ['cabinet.profile'] : [] };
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

  public async inspect(actor: Actor, bytes: Buffer) {
    const pkg = inspectPackage(bytes);
    if (pkg.ui.compute) await verifyProgram(pkg.ui.compute.wasm);
    const row = await this.db.extensionInstallation.findUnique({ where: { extensionId: pkg.manifest.id } });
    const previous = row && pkg.ui.slots.includes('cabinet.profile') ? await this.current(this.db, row) : null;
    const effectiveSettings = resolveSettings(pkg, row?.settings).settings;
    const prior = previous && resolveSettings(previous, row?.settings);
    const deadline = Date.now() + REVIEW_MS;
    const review = `${deadline}.${row?.generation ?? 0}.${this.signature(actor, pkg.sha256, row, deadline)}`;
    return {
      ...await this.compatibility(pkg), review, expiresAt: new Date(deadline),
      installationId: row?.id ?? null, currentVersion: row?.currentVersion ?? null,
      grants: row?.grants ?? [],
      previousAudience: previous && prior && !previous.ui.slots.includes('cabinet.profile') ? {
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

  public async list() {
    const rows = await this.db.extensionInstallation.findMany({
      orderBy: { extensionId: 'asc' },
      select: {
        id: true, extensionId: true, publisher: true, generation: true, currentVersion: true,
        previousVersion: true, enabled: true, removed: true, updatedAt: true, grants: true,
      },
    });
    if (!rows.length) return [];
    const byId = await this.currentPackages(rows);
    const ready = await this.profileSupport();
    return rows.map(row => {
      try {
        const { manifest, ui } = checked(byId.get(row.id) ?? null);
        if (manifest.id !== row.extensionId || manifest.publisher !== row.publisher) conflict();
        return {
          ...row, name: manifest.name, slots: ui.slots, waiting: !supported(ui, ready),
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
    }));
    if (pkg.manifest.id !== row.extensionId || pkg.manifest.publisher !== row.publisher) conflict();
    return pkg;
  }

  public async detail(id: string) {
    const row = await this.db.extensionInstallation.findUnique({ where: { id } });
    if (!row) throw new NotFoundException();
    const current = await this.current(this.db, row);
    return { ...row, current: await this.compatibility(current), effectiveSettings: row.settings ?? current.ui.defaults };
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
    if (this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return null;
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

  public async userCsvHeader() {
    const fix = await this.activeFix('users.csv');
    return fix?.target === 'users.csv' ? { bom: fix.bom } : undefined;
  }

  public dashboard() {
    return this.cards('ui.admin.dashboard');
  }

  public async profile(headers: HeaderBag) {
    if (this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return [];
    const caller = readReiwaDeclaration(headers);
    if (caller?.surface !== 'api' || !caller.capabilities.includes(CABINET_CAPABILITY.extensionCards)) return [];
    const support = await this.profileSupport();
    if (!support.cards) return [];
    return this.cards('ui.cabinet.profile', {
      cards: true,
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
    if (this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return null;
    const where = { id, enabled: mode !== 'preview', removed: false, generation: revision };
    const row = await this.db.extensionInstallation.findFirst({ where });
    if (!row) return null;
    const pkg = await this.current(this.db, row);
    if (!pkg.ui.compute) return null;
    if (mode !== 'preview') {
      checkGrants(pkg, row.grants);
      const slot = mode === 'profile' ? 'cabinet.profile' : 'admin.dashboard';
      if (!pkg.ui.slots.includes(slot)) return null;
    }
    const { parameters } = resolveSettings(pkg, row.settings);
    const result = await runCompute(pkg.ui.compute, inputs, parameters);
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

  private async cards(grant: 'ui.cabinet.profile' | 'ui.admin.dashboard', support?: ProfileSupport) {
    const rows = await this.db.extensionInstallation.findMany({
      where: { enabled: true, removed: false, grants: { has: grant } },
      orderBy: { id: 'asc' }, take: 4,
    });
    if (!rows.length) return [];
    const byId = await this.currentPackages(rows);
    const cards = [];
    for (const row of rows) {
      try {
        const pkg = checked(byId.get(row.id) ?? null);
        if (pkg.manifest.id !== row.extensionId || pkg.manifest.publisher !== row.publisher) conflict();
        checkGrants(pkg, row.grants);
        if (support && !supported(pkg.ui, support)) continue;
        const { display, title, page, goal } = resolveSettings(pkg, row.settings);
        if (pkg.ui.hotfix) continue;
        cards.push({
          ...(pkg.ui.flow && { revision: row.generation }),
          ...(pkg.ui.compute && {
            revision: row.generation,
            compute: { action: pkg.ui.compute.action, inputs: pkg.ui.compute.inputs, outputs: pkg.ui.compute.outputs },
          }),
          id: row.id, component: pkg.ui.component, title, ...display,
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
    return cards;
  }

  public async confirm(actor: Actor, bytes: Buffer, body: unknown): Promise<Receipt> {
    const { requestId, review } = validate(confirmation, body, 'confirmation');
    const pkg = inspectPackage(bytes);
    const { id: extensionId, publisher, version } = pkg.manifest;
    const [expiry, generation, signature] = review.split('.');
    return this.write(actor, requestId, ['confirm', pkg.sha256, review], async tx => {
      const row = await tx.extensionInstallation.findUnique({ where: { extensionId } });
      if ((row?.generation ?? 0) !== Number(generation)) conflict();
      const expected = this.signature(actor, pkg.sha256, row, Number(expiry));
      if (Number(expiry) <= Date.now() || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) {
        conflict('EXTENSION_REVIEW_EXPIRED');
      }
      const archive = { version, sha256: pkg.sha256, archive: new Uint8Array(bytes) };
      if (!row) {
        if (await tx.extensionInstallation.count() >= 50) conflict('EXTENSION_LIMIT');
        const created = await tx.extensionInstallation.create({
          data: { extensionId, publisher, currentVersion: version, packages: { create: archive } },
        });
        return { action: 'install', row: created, digest: pkg.sha256 };
      }
      if (row.publisher !== publisher) conflict();
      const installed = await this.current(tx, row);
      resolveSettings(pkg, row.settings);
      if (installed.manifest.type !== pkg.manifest.type || installed.ui.hotfix?.target !== pkg.ui.hotfix?.target) conflict('EXTENSION_KIND');
      if (!!installed.ui.compute !== !!pkg.ui.compute) conflict('EXTENSION_KIND');
      if ((pkg.ui.hotfix || pkg.ui.compute) && row.enabled) conflict('EXTENSION_DISABLE_FIRST');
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
      }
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
          if (row.enabled) conflict();
          const pkg = await this.current(tx, row);
          if (pkg.sha256 !== cmd.sha256) conflict();
          resolveSettings(pkg, row.settings);
          await this.authorize(pkg, cmd.grants);
          if (pkg.ui.hotfix && (await this.activeFixes(tx, pkg.ui.hotfix.target)).length) conflict('EXTENSION_FIX_OCCUPIED');
          for (const grant of cmd.grants) {
            if (!grant.startsWith('ui.')) continue;
            if (await tx.extensionInstallation.count({ where: { enabled: true, grants: { has: grant } } }) >= 4) {
              conflict('EXTENSION_LIMIT');
            }
          }
          digest = pkg.sha256;
          data.enabled = true;
          data.grants = cmd.grants;
          break;
        }
        case 'rollback': {
          if (!row.previousVersion) conflict();
          // Do not publish a previous profile text that the operator has not seen.
          if (row.enabled && (row.grants.includes('ui.cabinet.profile') || row.grants.includes('run.module.compute') || row.grants.some(grant => grant.startsWith('fix.')))) conflict();
          const pkg = await this.current(tx, row, row.previousVersion);
          resolveSettings(pkg, row.settings);
          if (row.enabled) await this.authorize(pkg, row.grants);
          digest = pkg.sha256;
          data.currentVersion = row.previousVersion;
          data.previousVersion = null;
          break;
        }
        case 'uninstall':
        case 'disable':
          data.enabled = false;
          data.grants = [];
          data.removed = cmd.action === 'uninstall';
          break;
      }
      const updated = await tx.extensionInstallation.update({ where: { id }, data });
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
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('rezeis:extension-registry')::bigint)`;
      const actors = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM admin_users WHERE id = ${actor.id} AND role = 'DEV'
          AND is_active AND NOT must_change_password AND token_version = ${actor.tokenVersion} FOR SHARE
      `;
      if (!actors.length) throw new ForbiddenException();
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
    });
  }
}
