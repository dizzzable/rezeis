import { favorites80 } from './favorites80';
import { forms80 } from './forms80';
import { Catalog70, CATALOG_GRANT } from './catalog70';
import { boardBlocked35 } from './business35';
import { activeRound37, replaySlot37, reserve37 } from './studio-round37';
import { league40, podium37, prizeToken37, studioView } from './tournament37';
import type { Sample37 } from './studio37';
import type { Shot35 } from './arena35';
import { activeRound, makeTargets, podium35, podiumToken, scoreRound } from './arena35';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CABINET_CAPABILITY } from '../reiwa-peers/cabinet-capabilities';
import { readReiwaDeclaration, type HeaderBag } from '../reiwa-peers/reiwa-client-headers';
import { ReiwaPeerRegistry } from '../reiwa-peers/reiwa-peer-registry.service';
import { validate } from './extension-package';
import { recovery } from './extension-operations';
import { attempts35, facts35, perform35 } from './game35-ledger';
import { day, intDay, principal35, active35, identity35, input35, locked35, object35, paused35, subName35, type Active35, type Command35 } from './game35-shared';
import { eligible35, needsSub35 } from './policy35';
import { schemaId35, validMove40, view40 } from './runtime40';

import { connectorAllowed90, sectionLayout60 } from './fullstack60';
import { request70, reserve70, validArgs70 } from './integrations70';
import { apiInput50, call50, client50, policy50 } from './platform-data50';

const request = z.strictObject({ identity: identity35, input: input35 });
const capabilities = [CABINET_CAPABILITY.extensionBusiness, CABINET_CAPABILITY.extensionPackages,
  CABINET_CAPABILITY.extensionCards];
const playerKey = (game: Active35, userId: string) => ({
  installationId_userId_schemaId: { installationId: game.row.id, userId, schemaId: schemaId35(game.spec) },
});

@Injectable()
export class Game35Service {
  constructor(private readonly db: PrismaService, private readonly config: ConfigService,
    private readonly peers: ReiwaPeerRegistry) {}

  private get key() { return this.config.getOrThrow<string>('REZEIS_CRYPT_KEY'); }

  private readonly catalog = new Catalog70();

  private async directory(headers: HeaderBag) {
    const caller = readReiwaDeclaration(headers);
    const required = [...capabilities, CABINET_CAPABILITY.extensionCatalog, CABINET_CAPABILITY.extensionFullstack,
      CABINET_CAPABILITY.extensionRuntime, CABINET_CAPABILITY.extensionPlatform, CABINET_CAPABILITY.extensionCanvas];
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true ||
        caller?.surface !== 'api' || !required.every(k => caller.capabilities.includes(k))) return [];
    const peers = await this.peers.surfaceStatus('api');
    if (peers.state !== 'live' || !required.every(k => peers.view.can(k))) return [];
    const settings = await this.db.settings.findUnique({ where: { id: 1 }, select: { accessMode: true } });
    if (settings?.accessMode === 'RESTRICTED' || settings?.accessMode === 'PURCHASE_BLOCKED') return [];
    const items = await this.catalog.list(this.db, this.key);
    const compute = caller.capabilities.includes(CABINET_CAPABILITY.extensionCompute) &&
      peers.view.can(CABINET_CAPABILITY.extensionCompute);
    const forms = caller.capabilities.includes(CABINET_CAPABILITY.extensionForms) && peers.view.can(CABINET_CAPABILITY.extensionForms);
    const sdk = caller.capabilities.includes(CABINET_CAPABILITY.extensionSdk90) && peers.view.can(CABINET_CAPABILITY.extensionSdk90);
    return items.flatMap(({forms:needed,sdk90,...item})=>(!sdk90 || sdk) && (compute||item.kind==='app') && (!needed||forms) ? [item] : []);
  }

  private async games(headers: HeaderBag, target?: string, onlyCatalog = false) {
    const caller = readReiwaDeclaration(headers);
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true ||
        caller?.surface !== 'api' || capabilities.some(k => !caller.capabilities.includes(k))) return [];
    const peers = await this.peers.surfaceStatus('api');
    if (peers.state !== 'live' || !capabilities.every(k => peers.view.can(k))) return [];
    const platform = await this.db.settings.findUnique({ where: { id: 1 }, select: { accessMode: true } });
    if (platform?.accessMode === 'RESTRICTED' || platform?.accessMode === 'PURCHASE_BLOCKED') return [];
    const canOpen = target && caller.capabilities.includes(CABINET_CAPABILITY.extensionCatalog) &&
      peers.view.can(CABINET_CAPABILITY.extensionCatalog);
    const selected = canOpen ? await this.db.extensionInstallation.findFirst({
      where: { id: target, enabled: true, removed: false, grants: { has: CATALOG_GRANT } }, select: { id: true },
    }) : null;
    if (onlyCatalog && !selected) return [];
    const records = selected ? [selected] : await this.db.extensionInstallation.findMany({
      where: { enabled: true, removed: false, grants: { has: 'game.state' }, NOT: { grants: { has: CATALOG_GRANT } } }, take: 4, orderBy: { id: 'asc' }, select: { id: true },
    });
    const games = [];
    for (const { id } of records) {
      try {
        const game = await active35(this.db, id, this.key);
        if (game.spec.sdk90 && (!caller.capabilities.includes(CABINET_CAPABILITY.extensionSdk90) ||
            !peers.view.can(CABINET_CAPABILITY.extensionSdk90))) continue;
        if (game.spec.platform?.fullstack?.forms && (!caller.capabilities.includes(CABINET_CAPABILITY.extensionForms) ||
            !peers.view.can(CABINET_CAPABILITY.extensionForms))) continue;
        if (!!game.spec.sdk70 !== !!selected) continue;
        if (!game.spec.app && (!caller.capabilities.includes(CABINET_CAPABILITY.extensionCompute) ||
            !peers.view.can(CABINET_CAPABILITY.extensionCompute))) continue;
        if ((game.spec.arena || game.spec.board || game.spec.studio || game.spec.runtime) && (!caller.capabilities.includes(CABINET_CAPABILITY.extensionCanvas) ||
            !peers.view.can(CABINET_CAPABILITY.extensionCanvas))) continue;
        if (game.spec.runtime && (game.spec.runtime.placements.every(place => place === 'admin') ||
            !caller.capabilities.includes(CABINET_CAPABILITY.extensionRuntime) ||
            !peers.view.can(CABINET_CAPABILITY.extensionRuntime))) continue;
        if (game.spec.platform?.fullstack && (!caller.capabilities.includes(CABINET_CAPABILITY.extensionFullstack) ||
            !peers.view.can(CABINET_CAPABILITY.extensionFullstack))) continue;
        if (game.spec.platform && (!caller.capabilities.includes(CABINET_CAPABILITY.extensionPlatform) ||
            !peers.view.can(CABINET_CAPABILITY.extensionPlatform))) continue;
        if (game.spec.studio && (!caller.capabilities.includes(CABINET_CAPABILITY.extensionGameStudio) ||
            !peers.view.can(CABINET_CAPABILITY.extensionGameStudio))) continue;
        games.push(game);
      }
      catch { /* Invalid or obsolete revisions are never offered for play. */ }
    }
    return games;
  }

  private async project(game: Active35, userId: string, points: number, known: boolean) {
    const { row, policy, spec, pkg } = game;
    const player = await this.db.extensionPlayer.findUnique({ where: playerKey(game, userId) });
    const joined = player?.generation === row.generation;
    const requiresSubscription = needsSub35(spec, policy);
    const now = new Date();
    const subscriptions = requiresSubscription ? await this.db.subscription.findMany({
      where: { userId, status: 'ACTIVE', AND: [
        { OR: [{ startedAt: null }, { startedAt: { lte: now } }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      ] },
      select: { id: true, planSnapshot: true }, orderBy: { createdAt: 'asc' },
    }) : [];
    const facts = spec.runtime && joined && player && !await paused35(this.db, row.id)
      ? await facts35(this.db, game, userId, player.subscriptionId, now) : null;
    const mayRun = !!facts && (!requiresSubscription || facts.active) && !eligible35(spec, policy, facts, 0);
    const leaders = spec.leaderboard && joined && (!spec.runtime || (mayRun && !spec.runtime.tournament))
      ? await this.db.extensionPlayer.findMany({
      where: { installationId: row.id, schemaId: schemaId35(spec), generation: row.generation,
        user: { isBlocked: false, anonymizedAt: null } },
      select: { score: true, userId: true }, orderBy: [{ score: 'desc' }, { id: 'asc' }], take: 10,
    }) : [];
    const entry = joined && player && (!spec.runtime || mayRun) ? await this.db.extensionGameEntry.findFirst({
      where: { installationId: row.id, principal: principal35(row.id, userId), playerId: player.id,
        generation: row.generation, sequence: player.sequence, status: 'applied' },
      select: { snapshot: true },
    }) : null;
    const snapshot = object35(entry?.snapshot);
    const prize = spec.rewards[Number(snapshot.rewardIndex) - 1];
    const codeId = object35(snapshot.rewardReceipt).id;
    const promo = prize?.kind === 'promocode.issue' && typeof codeId === 'string'
      ? await this.db.promocode.findFirst({ where: { id: codeId, ownerUserId: userId, isActive: true }, select: { code: true } }) : null;
    const attempts = facts?.attempts ?? await attempts35(this.db, row.id, userId, new Date());
    const arena = spec.arena ? {
        ...spec.arena,
        round: joined && player ? await activeRound(this.db, game, player, new Date()) : null,
        rank: joined && player ? (await podium35(this.db, game, player, new Date()))?.rank ?? null : null,
        lastHits: typeof snapshot.hits === 'number' ? snapshot.hits : null,
    } : undefined;
    const studio = await studioView(this.db, game, player, now);
    const league = spec.runtime?.tournament && mayRun && player ? await league40(this.db, game, player, now) : null;
    const access = spec.platform ? await policy50(this.db, game) : null;
    const sections = spec.platform && access?.caps
      ? sectionLayout60(spec.platform, access.caps, spec.runtime!.placements) : null;
    const display = spec.runtime && sections ? { ...spec.runtime,
      placements: spec.runtime.placements.filter(place => !sections.some(item => item.place === place && item.position === 'hidden')),
    } : spec.runtime;
    const runtime = display ? {
      ...(spec.platform && access && { platform: client50(spec.platform, access.disabled, access.caps) }),
      ...await view40(this.db, display, mayRun ? player : null, known), ...(league && { league }),
    } : null;
    const live = await this.db.extensionInstallation.findFirst({
      where: { id: row.id, generation: row.generation, removed: false, enabled: true,
        ...(runtime && { grants: { equals: row.grants } }) }, select: { id: true },
    });
    if (!live || recovery()) return null;
    if ((studio || runtime) && joined) {
      // Ranking and replay reads can race a leave/revoke or a concurrent
      // settlement. Never expose a stale seed, claim or private receipt.
      const current = await this.db.extensionPlayer.findFirst({
        where: { id: player.id, userId, generation: row.generation, sequence: player.sequence,
          installation: { enabled: true, removed: false, generation: row.generation },
          user: { isBlocked: false, anonymizedAt: null } },
        select: { id: true },
      });
      if (!current) return null;
    }
    return {
      id: row.id, revision: row.generation, title: pkg.manifest.name,
      ...(spec.platform?.fullstack?.forms && {forms80:true as const}),
      ...(spec.sdk70 && { sdk70:true as const }), ...(spec.app && { app:true as const }),
      ...(runtime && { runtime }),
      ...(studio && { studio }),
      ...(arena && { arena }),
      ...(spec.board && { board: spec.board }),
      message: object35(row.settings).message ?? pkg.ui.defaults.message, moves: spec.moves, events: spec.events,
      readUser: spec.readUser, readSubscription: spec.readSubscription, joined, sequence: player?.sequence ?? 0,
      subscriptionId: joined ? player.subscriptionId : null, requiresSubscription,
      subscriptions: subscriptions.map((s, i) => ({ id: s.id, name: (subName35(s.planSnapshot) + ' #' + (i + 1)).trim() })),
      state: (runtime && !mayRun ? null : player)?.values.slice(0, 3) ?? [0, 0, 0],
      labels: spec.app ? [] : pkg.ui.compute!.outputs.slice(0, 3).map(o => o.label),
      remaining: Math.max(0, policy.attemptsPerDay - attempts),
      points: spec.moves.some(m => m.cost > 0) ? points : null,
      leaders: leaders.map((l, i) => ({ rank: i + 1, score: l.score, self: l.userId === userId })),
      last: prize ? { ...prize, ...(promo && { promoCode: promo.code }) } : null,
    };
  }

  private async membership(game: Active35, userId: string, cmd: Command35) {
    return this.db.$transaction(async tx => {
      await locked35(tx, game);
      const where = playerKey(game, userId);
      const player = await tx.extensionPlayer.findUnique({ where });
      if ((player?.sequence ?? 0) !== cmd.sequence) return 'stale';
      if (cmd.action === 'leave') {
        if (!player || player.generation !== cmd.revision) return 'stale';
        if (game.spec.platform?.fullstack?.forms) await tx.$executeRaw`UPDATE extension_submissions80
          SET state='withdrawn',payload=NULL WHERE player_id=${player.id} AND state='pending'`;
        await tx.extensionPlayer.update({ where, data: { generation: 0, subscriptionId: null, sequence: { increment: 1 } } });
        return null;
      }
      if (await paused35(tx, game.row.id)) return 'paused';
      const now = new Date();
      const f = await facts35(tx, game, userId, cmd.subscriptionId, now);
      if (!f || player?.generation === cmd.revision) return 'stale';
      if (!!cmd.subscriptionId !== needsSub35(game.spec, game.policy) || (cmd.subscriptionId && !f.active)) return 'subscription';
      const deny = eligible35(game.spec, game.policy, f, 0);
      if (deny) return deny;
      const data = { generation: cmd.revision, subscriptionId: cmd.subscriptionId,
        joinedAt: now, lastVisit: now, nextCheck: now, sequence: cmd.sequence + 1 };
      await tx.extensionPlayer.upsert({ where, update: data, create: {
        ...where.installationId_userId_schemaId, ...data, values: [0, 0, 0],
      } });
      return null;
    });
  }

  private async arenaCommand(game: Active35, userId: string,
    cmd: Extract<Command35, { action: 'start' | 'finish' | 'podium' }>) {
    const { arena, studio } = game.spec;
    const runtimePrize = game.spec.runtime?.tournament && cmd.action === 'podium';
    if (!arena && !studio && !runtimePrize) return 'invalid';
    if (cmd.action === 'start') {
      if (studio ? !studio.scenes.some(s => s.id === cmd.sceneId) : cmd.sceneId !== undefined) return 'invalid';
      return this.db.$transaction(async tx => {
        await locked35(tx, game);
        if (recovery() || await paused35(tx, game.row.id)) return 'paused';
        const platform = await tx.settings.findUnique({ where: { id: 1 }, select: { accessMode: true } });
        if (platform?.accessMode === 'RESTRICTED' || platform?.accessMode === 'PURCHASE_BLOCKED') return 'paused';
        const where = playerKey(game, userId);
        const player = await tx.extensionPlayer.findUnique({ where });
        if (!player || player.generation !== cmd.revision || player.sequence !== cmd.sequence ||
            player.subscriptionId !== cmd.subscriptionId) return 'stale';
        const now = new Date();
        if (arena && await activeRound(tx, game, player, now)) return 'stale';
        if (arena && now.getTime() + arena.seconds * 1000 + 3000 >= (intDay(now) + 1) * day) return 'busy';
        const facts = await facts35(tx, game, userId, player.subscriptionId, now);
        if (!facts || (player.subscriptionId && !facts.active)) return 'subscription';
        const deny = eligible35(game.spec, game.policy, facts, 1);
        if (deny) return deny;
        if (studio && cmd.sceneId) return reserve37(tx, game, player, cmd.sceneId, cmd.requestId, new Date());
        if (!arena) return 'invalid';
        const sequence = player.sequence + 1;
        await tx.extensionGameEntry.create({ data: {
          installationId: game.row.id, principal: principal35(game.row.id, userId), playerId: player.id,
          generation: cmd.revision, event: 'move', token: 'arena:start:' + player.id + ':' + sequence,
          sequence, createdAt: now, status: 'applied', snapshot: {
            before: player.values, after: player.values, targets: makeTargets(arena),
          },
        } });
        await tx.extensionPlayer.update({ where, data: { sequence } });
        return null;
      });
    }
    const player = await this.db.extensionPlayer.findUnique({ where: playerKey(game, userId) });
    if (!player || player.generation !== cmd.revision || player.sequence !== cmd.sequence ||
        player.subscriptionId !== cmd.subscriptionId) return 'stale';
    const now = new Date();
    if (cmd.action === 'podium' && (studio || runtimePrize)) {
      if (studio && await activeRound37(this.db, game, player, now)) return 'busy';
      const prize = await podium37(this.db, game, player, now);
      if (!prize) return 'stale';
      return perform35(this.db, game, player, {
        event: null, move: 1, token: prizeToken37(game, prize.season, prize.rank), studioPrize: prize,
      });
    }
    if (studio && cmd.action === 'finish') {
      if (!cmd.samples.every((sample): sample is Sample37 => sample.length === 6)) return 'invalid';
      const samples = cmd.samples;
      return replaySlot37('play:' + player.userId, () => perform35(this.db, game, player, {
        event: null, move: 1, token: 'studio:result:' + cmd.roundId,
        studioFinish: { id: cmd.roundId, samples },
      }));
    }
    if (!arena) return 'invalid';
    const round = await activeRound(this.db, game, player, now);
    if (cmd.action === 'podium') {
      if (round) return 'busy';
      const podium = await podium35(this.db, game, player, now);
      if (!podium) return 'stale';
      return perform35(this.db, game, player, { event: null, move: 1, token: podiumToken(podium), podium });
    }
    if (!round || round.id !== cmd.roundId) return 'stale';
    if (!cmd.samples.every((sample): sample is Shot35 => sample.length === 3)) return 'invalid';
    const verified = scoreRound(arena, round.targets, cmd.samples, round.serverNow - round.start);
    if (!verified) return 'invalid';
    return perform35(this.db, game, player, {
      move: verified.hits >= arena.threshold ? 2 : 1, event: null, token: 'arena:result:' + round.id,
      round: { ...verified, id: round.id, deadline: round.deadline, day: intDay(now) },
    });
  }

  private async command(game: Active35, userId: string, cmd: Command35) {
    if (cmd.revision !== game.row.generation) return { reason: 'stale' };
    if (game.spec.app && cmd.action !== 'join' && cmd.action !== 'leave') return { reason: 'invalid' };
    if (cmd.action === 'start' || cmd.action === 'finish' || cmd.action === 'podium')
      return { reason: await this.arenaCommand(game, userId, cmd) };
    if (cmd.action !== 'move') return { reason: await this.membership(game, userId, cmd) };
    if (game.spec.arena || game.spec.studio) return { reason: 'invalid' };
    if (!validMove40(game.spec.runtime, cmd)) return { reason: 'invalid' };
    const player = await this.db.extensionPlayer.findUnique({ where: playerKey(game, userId) });
    const move = game.spec.moves[cmd.move - 1];
    if (!player || player.generation !== cmd.revision || player.sequence !== cmd.sequence ||
        player.subscriptionId !== cmd.subscriptionId || !move) return { reason: 'stale' };
    if (boardBlocked35(game.spec, cmd.move, player.values)) return { reason: 'invalid' };
    if (move.cost) {
      const mac = (expires: number) => createHmac('sha256', this.key).update(JSON.stringify([
        'game35/confirm', userId, cmd.id, cmd.revision, cmd.sequence, cmd.subscriptionId, cmd.move, cmd.requestId,
        move.cost, game.pkg.sha256, expires, ...(game.spec.runtime ? [cmd.values ?? [], cmd.roomVersion ?? null] : []),
      ])).digest('hex');
      if (!cmd.confirmation) {
        const expires = Date.now() + 120_000;
        return { reason: 'confirm', confirmation: expires + '.' + mac(expires) };
      }
      const [expires, signature] = cmd.confirmation.split('.');
      if (Number(expires) <= Date.now() || !timingSafeEqual(Buffer.from(signature), Buffer.from(mac(Number(expires))))) {
        return { reason: 'stale' };
      }
    }
    return { reason: await perform35(this.db, game, player, {
      move: cmd.move, token: 'move:' + cmd.requestId, event: null,
      ...(game.spec.runtime && { values: cmd.values, roomVersion: cmd.roomVersion }),
    }) };
  }

  async platform(headers: HeaderBag, body: unknown) {
    const { identity, input } = validate(z.strictObject({ identity: identity35, input: apiInput50 }), body, 'platform');
    const game = (await this.games(headers,input.id)).find(item => item.row.id === input.id);
    if (!game?.spec.platform || game.row.generation !== input.revision || !game.row.grants.includes('platform.api')) return null;
    try {
      if (game.spec.platform.fullstack?.forms?.some(form=>form.route===input.route)) return null;
      const external = game.spec.platform.fullstack?.integrations?.find(r => r.route === input.route);
      // An invalid form cannot be dispatched. Do not spend a participant's
      // request ID or the installation's external budget on it.
      if (external && !validArgs70(external, input.args)) return null;
      const verify = (reserve: boolean) => this.db.$transaction(async tx => {
        await locked35(tx, game);
        if (recovery() || await paused35(tx, input.id)) return null;
        const settings = await tx.settings.findUnique({ where: { id: 1 }, select: { accessMode: true } });
        if (settings?.accessMode === 'RESTRICTED' || settings?.accessMode === 'PURCHASE_BLOCKED') return null;
        const user = await tx.user.findFirst({ where: { isBlocked: false, anonymizedAt: null, ...(
          'userId' in identity ? { id: identity.userId } : { telegramId: BigInt(identity.telegramId) }) }, select: { id: true } });
        if (!user) return null;
        const player = await tx.extensionPlayer.findUnique({ where: playerKey(game, user.id) });
        if (!player || player.generation !== input.revision) return null;
        const now = new Date();
        const f = await facts35(tx, game, user.id, player.subscriptionId, now);
        if (!f || (needsSub35(game.spec, game.policy) && !f.active) || eligible35(game.spec, game.policy, f, 0)) return null;
        if (external) {
          if (input.readonly || !game.row.grants.includes('fullstack.integrations')) return null;
          const policy = await policy50(tx, game);
          if (!connectorAllowed90(game.spec.platform!, policy.caps, input.route)) return null;
          const sealed = policy.caps?.apiKey;
          const origin = policy.caps?.origins?.find(t => t.alias === input.route);
          if (!sealed || !origin) return null;
          const grant = { installationId: input.id, generation: input.revision,
            principal: principal35(input.id, user.id), token: input.requestId };
          if (reserve && !await reserve70(tx, grant, input.route, policy.quota)) return null;
          const expiresAt = game.spec.platform?.fullstack?.connector?.route === input.route
            ? policy.caps?.connectorExpiresAt : undefined;
          return { grant, sealed, host: origin.host, joined: player.joinedAt.getTime(), sequence: player.sequence, expiresAt };
        }
        return call50(tx, { game, player, f, now, score: player.values[0], sequence: player.sequence, move: 0 }, input);
      });
      const prepared = await verify(true);
      if (!prepared || 'rows' in prepared) return prepared;
      if (!external) return null;
      // Do not hold database locks during DNS resolution or third-party I/O.
      return await request70(external, input.args, this.key, prepared.sealed, prepared.host, prepared.grant, async () => {
        const check = await verify(false);
        return !!check && 'grant' in check && check.grant.principal === prepared.grant.principal &&
          check.host === prepared.host && check.sealed === prepared.sealed &&
          check.joined === prepared.joined && check.sequence === prepared.sequence && check.expiresAt === prepared.expiresAt;
      }, prepared.expiresAt);
    } catch { return null; }
  }

  async play(headers: HeaderBag, body: unknown) {
    const { identity, input } = validate(request, body, 'game');
    const empty: {reason:null; games:NonNullable<Awaited<ReturnType<Game35Service['project']>>>[]; confirmation?:never} =
      {reason:null, games:[]};
    if (input.action === 'forms') {
      if (!('userId' in identity)) return null;
      const game = (await this.games(headers,input.id,true)).find(g=>g.row.id===input.id);
      if (!game) return null;
      try { return {...empty,forms:await forms80(this.db,this.key,game,identity.userId,input)}; }
      catch { return null; }
    }
    if (input.action === 'favorites' || input.action === 'favorite') {
      if (!('userId' in identity)) return null;
      const visible = await this.directory(headers);
      const favorites = await favorites80(this.db, identity.userId, visible, input);
      return favorites ? { ...empty, favorites } : null;
    }
    if (input.action === 'catalog') {
      const items = await this.directory(headers);
      const account = items.length && await this.db.user.findFirst({ where: { isBlocked: false, anonymizedAt: null,
        ...('userId' in identity ? { id:identity.userId } : { telegramId:BigInt(identity.telegramId) }) }, select: { id:true } });
      return { ...empty, catalog:{ version:1 as const, items:account ? items : [] } };
    }
    const games = await this.games(headers,input.action === 'list' ? undefined : input.id, input.action === 'open');
    if (input.action === 'open' && games[0]?.row.generation !== input.revision) return empty;
    if (!games.length) {
      // Only a new client can distinguish an empty catalog from a transport
      // failure. Keep the legacy null sentinel for older peers and commands.
      const caller = readReiwaDeclaration(headers);
      return input.action === 'list' && caller?.surface === 'api' &&
        caller.capabilities.includes(CABINET_CAPABILITY.extensionGameStudio)
        ? empty : null;
    }
    const user = await this.db.user.findFirst({ where: { isBlocked: false, anonymizedAt: null,
      ...('userId' in identity ? { id: identity.userId } : { telegramId: BigInt(identity.telegramId) }) },
      select: { id: true, points: true } });
    if (!user) throw new NotFoundException();
    let result: { reason: string | null; confirmation?: string } = { reason: null };
    if (input.action !== 'list' && input.action !== 'open') {
      const game = games.find(g => g.row.id === input.id);
      if (!game) return null;
      try { result = await this.command(game, user.id, input); }
      catch (e) {
        if (e instanceof ServiceUnavailableException) result.reason = 'busy';
        else if (e instanceof ConflictException) result.reason = 'stale';
        else throw e;
      }
    }
    const now = new Date();
    const profile = await this.db.user.findFirst({ where: { id: user.id, isBlocked: false, anonymizedAt: null },
      select: { points: true } });
    if (!profile) return null;
    const cards = [];
    const known = (input.action === 'list' || input.action === 'open' || input.action === 'move') ? input.knownRuntimes : undefined;
    for (const game of games) {
      if (game.spec.events.includes('login')) await this.db.extensionPlayer.updateMany({
        where: { userId: user.id, installationId: game.row.id, generation: game.row.generation,
          lastVisit: { lt: new Date(now.getTime() - 60_000) } }, data: { lastVisit: now },
      });
      const card = await this.project(game, user.id, profile.points,
        !!known?.some(item => item.id === game.row.id && item.revision === game.row.generation));
      if (card) cards.push(card);
    }
    return { ...result, games: cards };
  }
}
