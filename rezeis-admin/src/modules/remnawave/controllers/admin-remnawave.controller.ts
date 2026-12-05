import { BadRequestException, Body, Controller, Get, Param, Post, Query, RawBodyRequest, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';

import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import { RemnawaveConfigProfileInterface } from '../interfaces/remnawave-config-profile.interface';
import {
  RemnawaveHealthInterface,
  RemnawaveHwidTopUserInterface,
  RemnawaveInfraBillRecordInterface,
  RemnawaveInfraBillingNodesInterface,
  RemnawaveInfraProviderInterface,
  RemnawaveNodePluginInterface,
  RemnawaveSnippetInterface,
  RemnawaveSubpageConfigInterface,
  RemnawaveSubscriptionRequestEntryInterface,
  RemnawaveSubscriptionSettingsInterface,
  RemnawaveSubscriptionTemplateInterface,
  RemnawaveUserSummaryInterface,
} from '../interfaces/remnawave-extended.interface';
import { RemnawaveHostInterface } from '../interfaces/remnawave-host.interface';
import { RemnawaveHwidStatsInterface } from '../interfaces/remnawave-hwid-stats.interface';
import { RemnawaveNodeInterface } from '../interfaces/remnawave-node.interface';
import {
  RemnawaveExternalSquadDetailInterface,
  RemnawaveInternalSquadDetailInterface,
} from '../interfaces/remnawave-squad-detail.interface';
import { RemnawaveSquadOptionInterface } from '../interfaces/remnawave-squad-option.interface';
import { RemnawaveStatusInterface } from '../interfaces/remnawave-status.interface';
import {
  RemnawaveBandwidthStatsInterface,
  RemnawaveSystemRecapInterface,
  RemnawaveSystemStatsInterface,
} from '../interfaces/remnawave-system-stats.interface';
import { RemnawaveApiService, type RemnawaveNodeUserIps, type RemnawaveUserNodeIps, type RemnawaveDropConnectionsInput } from '../services/remnawave-api.service';
import { OnlineRangeQueryDto } from '../dto/online-range-query.dto';
import { isNumericPanelIdentity } from '../services/stale-panel-link';
import {
  GeoDistribution,
  NodeUsageTrend,
  OnlineDistribution,
  OnlineOverview,
  RemnawaveMetricsCollectorService,
} from '../services/remnawave-metrics-collector.service';
import { RemnawaveCapabilities, RemnawaveVersionService } from '../services/remnawave-version.service';
import {
  RemnawaveWebhookService,
  WebhookEventSummary,
  WebhookHealthInterface,
} from '../services/remnawave-webhook.service';
import { Public } from '../../../common/decorators/public.decorator';

/**
 * Rows in the "top abusers" card. Five is what the panel's own `default(5)` used
 * to hand this endpoint by accident; it is kept as the card's deliberate size so
 * the widget looks the same, and is now stated instead of inherited.
 */
const HWID_TOP_USERS_CARD_ROWS = 5;

@Controller('admin/remnawave')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@RequirePermission('remnawave', 'view')
export class AdminRemnawaveController {
  public constructor(
    private readonly remnawaveApiService: RemnawaveApiService,
    private readonly metricsCollector: RemnawaveMetricsCollectorService,
    private readonly webhookService: RemnawaveWebhookService,
    private readonly versionService: RemnawaveVersionService,
  ) {}

  // ── Version & capabilities ──────────────────────────────────────────────────

  /**
   * Detected panel version + capability facts.
   *
   * The service's cache-bypassing `force` flag is deliberately NOT exposed as a
   * query parameter here. This route inherits the class-level
   * `remnawave:view` — the plain read permission that gates merely *looking* at
   * the tab — and carries no throttle beyond the global 600 req/min/IP, so a
   * forced re-detect would let any read-only viewer drive an unbounded number
   * of upstream panel calls (two per detect on a failing panel, which tries
   * both `/api/system/stats/recap` and `/api/system/metadata`). Worse, a forced
   * detect WRITES the shared in-process cache: a viewer forcing during a panel
   * restart would replace good capabilities with the all-false result, flipping
   * `liveIpControl` off and making `sharing-detectors.ts` skip the
   * concurrent-IP detector for any run landing in that window. A read-scoped
   * permission must not mutate shared server state.
   *
   * Nothing is lost by leaving it off: the 15s negative TTL
   * (`CAPABILITIES_NEGATIVE_CACHE_TTL_MS`) already bounds how long a bad cached
   * state survives, and no caller polls faster than the 5-minute positive TTL.
   */
  @Get('version')
  public async getCapabilities(): Promise<RemnawaveCapabilities> {
    return this.versionService.getCapabilities();
  }

  // ── Status ─────────────────────────────────────────────────────────────────

  @Get('status')
  public async getStatus(): Promise<RemnawaveStatusInterface> {
    return this.remnawaveApiService.getStatus();
  }

  // ── System Stats ───────────────────────────────────────────────────────────

  @Get('system/stats')
  public async getSystemStats(): Promise<RemnawaveSystemStatsInterface | null> {
    return this.remnawaveApiService.getSystemStats();
  }

  @Get('system/recap')
  public async getSystemRecap(): Promise<RemnawaveSystemRecapInterface | null> {
    return this.remnawaveApiService.getSystemRecap();
  }

  @Get('system/bandwidth')
  public async getBandwidthStats(): Promise<RemnawaveBandwidthStatsInterface | null> {
    return this.remnawaveApiService.getBandwidthStats();
  }

  // ── Metrics (stored trends) ────────────────────────────────────────────────

  /**
   * The dashboard's «Онлайн пользователей» card for `range` (`24h` or `7d`):
   * the chart, its peak, and Remnawave's own online-now and unique counts.
   *
   * Replaces `metrics/online-trend?hours=N`, which handed the card every raw
   * sample — 2016 of them for a week — and left it to find the peak itself.
   *
   * The query is a DTO so the global `ValidationPipe` checks all of it: an
   * unknown window, a repeated `range`, or any other parameter (`hours`
   * included) is a 400 before this runs. See `OnlineRangeQueryDto`.
   */
  @Get('metrics/online-overview')
  public async getOnlineOverview(@Query() query: OnlineRangeQueryDto): Promise<OnlineOverview> {
    return this.metricsCollector.getOnlineOverview(query.range ?? '24h');
  }

  /** The same card turned over by its globe button: online users by node and by country. */
  @Get('metrics/online-distribution')
  public async getOnlineDistribution(@Query() query: OnlineRangeQueryDto): Promise<OnlineDistribution> {
    return this.metricsCollector.getOnlineDistribution(query.range ?? '24h');
  }

  @Get('metrics/activity-feed')
  public async getActivityFeed(
    @Query('limit') limit?: string,
  ): Promise<WebhookEventSummary[]> {
    const l = limit ? Math.min(parseInt(limit, 10) || 50, 100) : 50;
    return this.webhookService.getRecentEvents(l);
  }

  @Get('metrics/geo-distribution')
  public async getGeoDistribution(): Promise<GeoDistribution[]> {
    return this.metricsCollector.getGeoDistribution();
  }

  /**
   * Node traffic and panel CPU/RAM over the same windows as the online card.
   *
   * The collector has stored one sample every five minutes since long before
   * anything read them back — `trafficUsedBytes` per node and the panel's own
   * memory figures. This is the reader the dashboard's capacity card uses.
   */
  @Get('metrics/node-usage')
  public async getNodeUsageTrend(@Query() query: OnlineRangeQueryDto): Promise<NodeUsageTrend> {
    return this.metricsCollector.getNodeUsageTrend(query.range ?? '24h');
  }

  // ── Nodes ──────────────────────────────────────────────────────────────────

  @Get('nodes')
  public async getAllNodes(): Promise<RemnawaveNodeInterface[]> {
    return this.remnawaveApiService.getAllNodes();
  }

  @Post('nodes/:uuid/enable')
  @RequirePermission('remnawave', 'edit')
  public async enableNode(@Param('uuid') uuid: string): Promise<void> {
    await this.remnawaveApiService.enableNode(uuid);
  }

  @Post('nodes/:uuid/disable')
  @RequirePermission('remnawave', 'edit')
  public async disableNode(@Param('uuid') uuid: string): Promise<void> {
    await this.remnawaveApiService.disableNode(uuid);
  }

  @Post('nodes/:uuid/restart')
  @RequirePermission('remnawave', 'edit')
  public async restartNode(@Param('uuid') uuid: string): Promise<void> {
    await this.remnawaveApiService.restartNode(uuid);
  }

  @Post('nodes/:uuid/reset-traffic')
  @RequirePermission('remnawave', 'edit')
  public async resetNodeTraffic(@Param('uuid') uuid: string): Promise<void> {
    await this.remnawaveApiService.resetNodeTraffic(uuid);
  }

  // ── Hosts ──────────────────────────────────────────────────────────────────

  @Get('hosts')
  public async getAllHosts(): Promise<RemnawaveHostInterface[]> {
    return this.remnawaveApiService.getAllHosts();
  }

  // ── Squads ─────────────────────────────────────────────────────────────────
  //
  // The admin "Remnawave → Squads" page consumes the *detail* shape (with
  // `membersCount` / `inboundsCount` counters that mirror Remnawave's own
  // UI). The plan-builder selects use the simpler `{uuid, name}` option
  // shape — it lives at `options/*` and is unchanged.

  @Get('internal-squads')
  public async getInternalSquads(): Promise<readonly RemnawaveInternalSquadDetailInterface[]> {
    return this.remnawaveApiService.getInternalSquadDetails();
  }

  @Get('external-squads')
  public async getExternalSquads(): Promise<readonly RemnawaveExternalSquadDetailInterface[]> {
    return this.remnawaveApiService.getExternalSquadDetails();
  }

  @Get('options/internal-squads')
  public async getInternalSquadOptions(): Promise<readonly RemnawaveSquadOptionInterface[]> {
    return this.remnawaveApiService.getInternalSquadOptions();
  }

  @Get('options/external-squads')
  public async getExternalSquadOptions(): Promise<readonly RemnawaveSquadOptionInterface[]> {
    return this.remnawaveApiService.getExternalSquadOptions();
  }

  // ── Config Profiles ────────────────────────────────────────────────────────

  @Get('config-profiles')
  public async getConfigProfiles(): Promise<RemnawaveConfigProfileInterface[]> {
    return this.remnawaveApiService.getConfigProfiles();
  }

  // ── HWID ───────────────────────────────────────────────────────────────────

  @Get('hwid/stats')
  public async getHwidStats(): Promise<RemnawaveHwidStatsInterface | null> {
    return this.remnawaveApiService.getHwidStats();
  }

  /**
   * The "top abusers" card on the users tab, which renders every row it is given
   * inside a half-width card. The size is stated here rather than left to the
   * panel's own `default(5)`: the adapter now walks the whole list for the fraud
   * detector, and a card that silently inherited that walk would render a
   * thousand rows.
   */
  @Get('hwid/top-users')
  public async getHwidTopUsers(): Promise<readonly RemnawaveHwidTopUserInterface[]> {
    return this.remnawaveApiService.getHwidTopUsers(HWID_TOP_USERS_CARD_ROWS);
  }

  // ── Health ─────────────────────────────────────────────────────────────────

  @Get('system/health')
  public async getRemnawaveHealth(): Promise<RemnawaveHealthInterface | null> {
    return this.remnawaveApiService.getRemnawaveHealth();
  }

  // ── Webhook health ─────────────────────────────────────────────────────────

  /**
   * What the operator could previously learn only from `.env` and the logs:
   * the address the panel must point at, whether a signing secret is
   * configured, whether delivery ever worked, and how many payloads this
   * process refused. Without it "no events" and "every event is being refused"
   * look identical on every screen.
   */
  @Get('webhook/health')
  public async getWebhookHealth(): Promise<WebhookHealthInterface> {
    return this.webhookService.getWebhookHealth();
  }

  // ── Subscription request history ───────────────────────────────────────────

  // `GET subscription-request-history/stats` used to sit here. It returned a
  // declared shape the panel does not send, no SPA screen ever called it, and
  // the service method behind it is gone — see the note in
  // `remnawave-api.service.ts`.

  @Get('subscription-request-history')
  public async getSubscriptionRequestHistory(
    @Query('userUuid') userUuid?: string,
    @Query('limit') limit?: string,
  ): Promise<readonly RemnawaveSubscriptionRequestEntryInterface[]> {
    const parsedLimit = typeof limit === 'string' ? Math.min(parseInt(limit, 10) || 100, 500) : undefined;
    // The query parameter keeps its historical name so the SPA contract does not
    // move, but the value is whatever identity the panel row carried — a uuid on
    // 2.x, a numeric id on 3.x. The adapter addresses it per version.
    return this.remnawaveApiService.getSubscriptionRequestHistory({
      user: typeof userUuid === 'string' && userUuid.length > 0 ? userUuid : undefined,
      limit: parsedLimit,
    });
  }

  // ── Catalog ────────────────────────────────────────────────────────────────

  @Get('snippets')
  public async getSnippets(): Promise<readonly RemnawaveSnippetInterface[]> {
    return this.remnawaveApiService.getSnippets();
  }

  @Get('subscription-page-configs')
  public async getSubscriptionPageConfigs(): Promise<readonly RemnawaveSubpageConfigInterface[]> {
    return this.remnawaveApiService.getSubscriptionPageConfigs();
  }

  @Get('subscription-templates')
  public async getSubscriptionTemplates(): Promise<readonly RemnawaveSubscriptionTemplateInterface[]> {
    return this.remnawaveApiService.getSubscriptionTemplates();
  }

  @Get('subscription-settings')
  public async getSubscriptionSettings(): Promise<RemnawaveSubscriptionSettingsInterface | null> {
    return this.remnawaveApiService.getSubscriptionSettings();
  }

  // ── Costs ──────────────────────────────────────────────────────────────────

  @Get('infra/providers')
  public async getInfraProviders(): Promise<readonly RemnawaveInfraProviderInterface[]> {
    return this.remnawaveApiService.getInfraProviders();
  }

  /**
   * Per-node billing lines — which provider bills which node, and when the next
   * charge is due. `null` = the panel did not answer, which the Costs tab shows
   * as such rather than as "no nodes".
   */
  @Get('infra/billing-nodes')
  public async getInfraBillingNodes(): Promise<RemnawaveInfraBillingNodesInterface | null> {
    return this.remnawaveApiService.getInfraBillingNodes();
  }

  /** Bill records. `null` = the panel did not answer; `[]` = it has none. */
  @Get('infra/billing-history')
  public async getInfraBillingHistory(
    @Query('limit') limit?: string,
  ): Promise<readonly RemnawaveInfraBillRecordInterface[] | null> {
    const parsed = typeof limit === 'string' ? Number.parseInt(limit, 10) : Number.NaN;
    const size = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 500) : 50;
    return this.remnawaveApiService.getInfraBillingHistory(size);
  }

  // ── Settings (read-only) ───────────────────────────────────────────────────

  @Get('node-plugins')
  public async getNodePlugins(): Promise<readonly RemnawaveNodePluginInterface[]> {
    return this.remnawaveApiService.getNodePlugins();
  }

  // ── User search ────────────────────────────────────────────────────────────

  @Get('users/resolve')
  public async resolveRemnawaveUser(
    @Query('telegramId') telegramId?: string,
    @Query('username') username?: string,
    @Query('email') email?: string,
    @Query('subscriptionUuid') subscriptionUuid?: string,
    @Query('panelId') panelId?: string,
  ): Promise<RemnawaveUserSummaryInterface | null> {
    return this.remnawaveApiService.resolveRemnawaveUser({
      telegramId,
      username,
      email,
      subscriptionUuid,
      panelId,
    });
  }

  /**
   * Names behind the numeric ids the Live tab is handed (`connections/*` says
   * `userId` and nothing else). `ids` is a comma-separated list; the adapter
   * reads at most `LIVE_SESSION_NAME_LIMIT` distinct decimal ids and answers
   * only what resolved, so a profile it could not read keeps its id in the UI
   * rather than borrowing a name.
   */
  @Get('users/by-panel-ids')
  public async resolveRemnawaveUsersByPanelIds(
    @Query('ids') ids?: string,
  ): Promise<readonly RemnawaveUserSummaryInterface[]> {
    const parsed = typeof ids === 'string' ? ids.split(',') : [];
    return this.remnawaveApiService.resolveRemnawaveUsersByPanelIds(parsed);
  }

  /**
   * Rotates the profile's subscription link — the same destructive verb the
   * subscriber's cabinet has had since it could wipe its own devices
   * (`POST /api/v1/devices/subscription/:id/regenerate`), and which the panel
   * side until now reached only through the internal subscriber route.
   *
   * Addresses the profile by its numeric panel id, the id the admin surface
   * already has at hand. A non-decimal id names no 3.x profile, so it is
   * refused before the adapter builds a path from it. There is NO "undo": the
   * panel discards the old short uuid and every link already handed out dies.
   */
  @Post('users/:panelId/revoke')
  @RequirePermission('remnawave', 'edit')
  public async revokeUserSubscription(
    @Param('panelId') panelId: string,
  ): Promise<{ readonly subscriptionUrl: string | null }> {
    if (!isNumericPanelIdentity(panelId)) {
      throw new BadRequestException('panelId must be the panel numeric user id');
    }
    return this.remnawaveApiService.regeneratePanelUserSubscription(panelId);
  }

  // ── Hosts (mutations beyond CRUD) ─────────────────────────────────────────

  @Post('hosts/reorder')
  @RequirePermission('remnawave', 'edit')
  public async reorderHosts(@Body() body: { readonly uuids: readonly string[] }): Promise<{ ok: true }> {
    await this.remnawaveApiService.reorderHosts(body?.uuids ?? []);
    return { ok: true };
  }

  /**
   * Adds or removes ONE tag on a host — this is how `REZEIS:SEPARATOR` is set
   * from the panel instead of by typing the tag in Remnawave's own UI. The
   * adapter reads the host's current tags first, because the panel's PATCH
   * replaces the whole array; `null` means no host carries that uuid.
   */
  @Post('hosts/:uuid/tags')
  @RequirePermission('remnawave', 'edit')
  public async setHostTag(
    @Param('uuid') uuid: string,
    @Body() body: { readonly tag?: string; readonly enabled?: boolean },
  ): Promise<{ readonly tags: readonly string[] } | null> {
    const tag = typeof body?.tag === 'string' ? body.tag.trim() : '';
    if (tag.length === 0) throw new BadRequestException('tag is required');
    return this.remnawaveApiService.setHostTag(uuid, tag, body?.enabled === true);
  }

  // ── Live (active sessions / source IPs) ─────────────────────────────────────
  //
  // Served from `connections/*`, which every Remnawave 3.x has (see
  // RemnawaveVersionService.liveIpControl, the historical name for "live
  // connections can be read"). The 2.x family these routes started on is gone:
  // a 2.x panel is refused on every path, so `fetchUsersIpsForNode` /
  // `fetchUserIps` / `dropConnections` have one family and no era to pick by.
  //
  // The SPA only surfaces the Live tab when the capability is on, but the
  // routes stay reachable so an operator can probe a single node/user on
  // demand.

  @Get('live/node/:uuid')
  public async getNodeLiveSessions(
    @Param('uuid') uuid: string,
  ): Promise<readonly RemnawaveNodeUserIps[]> {
    // `null` means the node could not be read. The operator is looking at ONE
    // node on demand here, so an empty list is the honest rendering — the
    // adapter has already logged why. The distinction matters to the detector,
    // which is a different caller. (`?? []` is not decoration: `strictNullChecks`
    // is off in this project, so nothing would have flagged the null leaking
    // into a declared array return.)
    return (await this.remnawaveApiService.fetchUsersIpsForNode(uuid)) ?? [];
  }

  @Get('live/user/:uuid')
  public async getUserLiveSessions(
    @Param('uuid') uuid: string,
  ): Promise<readonly RemnawaveUserNodeIps[]> {
    return this.remnawaveApiService.fetchUserIps(uuid);
  }

  @Post('live/drop-connections')
  @RequirePermission('remnawave', 'edit')
  public async dropConnections(
    @Body() body: RemnawaveDropConnectionsInput,
  ): Promise<{ ok: boolean }> {
    return this.remnawaveApiService.dropConnections(body);
  }
}

// ── Webhook Receiver (no JWT — uses HMAC signature) ──────────────────────────

@Controller('webhook/remnawave')
@Public()
export class RemnawaveWebhookController {
  public constructor(private readonly webhookService: RemnawaveWebhookService) {}

  @Post()
  public async handleWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Body() body: Record<string, unknown>,
  ): Promise<{ ok: boolean }> {
    // Remnawave signs the payload with HMAC-SHA256 over the JSON body and
    // sends it in `X-Remnawave-Signature`, per the official backend-contract.
    // Older/custom senders used `x-webhook-secret`, so we accept that as a
    // fallback for backward compatibility.
    const signature =
      (req.headers['x-remnawave-signature'] as string | undefined) ??
      (req.headers['x-webhook-secret'] as string | undefined);
    // Verify over the EXACT bytes Remnawave signed. Re-serialising the parsed
    // body (`JSON.stringify(body)`) can reorder keys / change spacing /
    // escaping, so the recomputed HMAC would never match and every event would
    // be silently dropped — which is exactly the "feed stays empty" symptom.
    // `rawBody` is populated by Nest (`rawBody: true` in main.ts).
    const rawBody =
      req.rawBody !== undefined ? req.rawBody.toString('utf8') : JSON.stringify(body);

    if (!this.webhookService.validateSignature(rawBody, signature)) {
      this.webhookService.logRejectedSignature(Boolean(signature), req.ip ?? null);
      return { ok: false };
    }

    const eventType = typeof body['event'] === 'string'
      ? body['event']
      : typeof body['type'] === 'string'
        ? body['type']
        : 'unknown';

    const sourceIp = req.ip ?? null;
    await this.webhookService.handleEvent(eventType, body, sourceIp);

    return { ok: true };
  }
}
