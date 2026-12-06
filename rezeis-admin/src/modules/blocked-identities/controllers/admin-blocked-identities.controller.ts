import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BlockedIdentity } from '@prisma/client';
import type { Request } from 'express';

import { CurrentAdmin } from '../../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import { extractRequestMetadata } from '../../auth/utils/request-metadata.util';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  RequireAllPermissions,
  RequirePermission,
} from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import {
  AddBlockedIdentitiesDto,
  ListBlockedIdentitiesDto,
  SyncRemoteBlocklistDto,
  UpdateBlocklistSyncSettingsDto,
} from '../dto/blocked-identity.dto';
import { BlockedIdentityService } from '../services/blocked-identity.service';
import {
  BlocklistSyncService,
  BlocklistSyncSettingsError,
  type BlocklistSyncResult,
} from '../services/blocklist-sync.service';

/**
 * Identity blocklist — the pre-emptive half of banning.
 *
 * `POST /admin/users/:telegramId/block` can only refuse somebody who already
 * exists. This surface takes a LIST of identities and refuses them whether or
 * not an account has ever been created, which is the case an operator actually
 * has: a set of ids handed over from another install, a raid, a name they never
 * want to see sign up.
 *
 * Permissions mirror `blocked_ips`, the sibling list, so an operator trusted
 * with one blocklist is not surprised by the other.
 */
@ApiTags('admin/blocked-identities')
@ApiBearerAuth('JWT')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@Controller('admin/blocked-identities')
/**
 * The class-level `view` is the FLOOR, not the rule.
 *
 * `RbacGuard` resolves the metadata with `getAllAndOverride`, so a handler's
 * own decorator REPLACES this one — which is why the routes below that need
 * more than `view` (adding entries, removing them, running a sync) say so
 * themselves. What this buys is the other direction: a handler added later
 * without a decorator falls to `view` rather than to nothing, because the
 * guard waves an undecorated route straight through by design.
 */
@RequirePermission('blocked_identities', 'view')
export class AdminBlockedIdentitiesController {
  public constructor(
    private readonly blockedIdentityService: BlockedIdentityService,
    private readonly blocklistSyncService: BlocklistSyncService,
    private readonly prismaService: PrismaService,
  ) {}

  @Get()
  @RequirePermission('blocked_identities', 'view')
  @ApiOperation({ summary: 'Lists blocklist entries' })
  public async list(
    @Query() query: ListBlockedIdentitiesDto,
  ): Promise<{
    readonly items: readonly BlockedIdentity[];
    readonly total: number;
    readonly page: number;
    readonly pageSize: number;
  }> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;
    const result = await this.blockedIdentityService.list({
      ...(query.kind === undefined ? {} : { kind: query.kind }),
      ...(query.search === undefined ? {} : { search: query.search }),
      ...(query.source === undefined ? {} : { source: query.source }),
      page,
      pageSize,
    });
    return { items: result.items, total: result.total, page, pageSize };
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequirePermission('blocked_identities', 'create')
  @ApiOperation({ summary: 'Adds one or many identities to the blocklist' })
  public async add(
    @Body() dto: AddBlockedIdentitiesDto,
    @CurrentAdmin() admin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<{
    readonly added: number;
    readonly duplicates: readonly string[];
    readonly rejected: ReadonlyArray<{ readonly value: string; readonly reason: string }>;
  }> {
    const result = await this.blockedIdentityService.addMany({
      kind: dto.kind,
      values: dto.values,
      reason: dto.reason ?? null,
      expiresAt: dto.expiresAt ?? null,
      source: 'manual',
      createdById: admin.id,
    });

    // 200, not 201, and a per-row report rather than the created rows: a paste
    // with three typos in two hundred lines must not fail as a unit, and the
    // operator has to be able to see WHICH three.
    //
    // Audited like every other mutating admin route. The count is recorded
    // rather than the values — a blocklist entry is about a person, and the
    // audit log is read by more people than the blocklist is.
    await this.audit(admin, req, {
      kind: dto.kind,
      added: result.added.length,
      // Kept apart from `added` in the AUDIT, because the two are different
      // acts: one listed somebody new, the other took a row a ban had created
      // automatically and made it an operator's own decision. The second is the
      // one worth being able to find later.
      promoted: result.promoted.length,
      duplicates: result.duplicates.length,
      rejected: result.rejected.length,
    });

    // Promotions count as ADDED here, unlike in the audit above. The operator's
    // question at this screen is "did my paste take effect?", and for a row
    // that was cascade a moment ago and is now theirs the answer is yes.
    // Reporting it as neither added nor duplicate — which is what it was before
    // promotion existed — showed a paste that changed something as a paste that
    // did nothing at all.
    return {
      added: result.added.length + result.promoted.length,
      duplicates: result.duplicates,
      rejected: result.rejected,
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('blocked_identities', 'delete')
  @ApiOperation({ summary: 'Removes an entry from the blocklist' })
  public async remove(
    @Param('id') id: string,
    @CurrentAdmin() admin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<void> {
    await this.blockedIdentityService.remove(id);
    await this.audit(admin, req, { removedId: id });
  }

  /**
   * Fetches the remote blocklist and reconciles the table against it.
   *
   * `dryRun` computes the same difference and writes none of it: the preview
   * is how an operator sees what fifteen thousand entries would do BEFORE it
   * does it.
   *
   * Gated on BOTH `create` and `delete`, because a run does both — it
   * writes the entries the upstream list carries and removes the ones it
   * dropped. A permission that only said "add" would let an operator trigger
   * a removal they never asked for.
   */
  @Post('sync')
  @HttpCode(HttpStatus.OK)
  @RequireAllPermissions(['blocked_identities', 'create'], ['blocked_identities', 'delete'])
  @ApiOperation({ summary: 'Syncs the remote blocklist into the identity blocklist' })
  public async sync(
    @Body() dto: SyncRemoteBlocklistDto,
    @CurrentAdmin() admin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<BlocklistSyncResult> {
    // A body that says nothing gets a PREVIEW. The endpoint that changes
    // fifteen thousand rows asks for that explicitly (`dryRun: false`), and
    // the safe reading of an absent flag is the one that writes nothing.
    const dryRun = dto.dryRun !== false;
    const result = await this.blocklistSyncService.run({ dryRun });
    await this.audit(
      admin,
      req,
      {
        status: result.status,
        dryRun,
        total: result.total,
        added: result.added,
        removed: result.removed,
        skipped: result.skipped,
      },
      'blocked_identity.sync',
    );
    return result;
  }

  /**
   * What the last run did, what the next one will use, and how many entries
   * the panel holds from this source.
   *
   * Readable on `view`: it is the operator's own screen, and it names no
   * identity — only counts.
   */
  @Get('sync/status')
  @RequirePermission('blocked_identities', 'view')
  @ApiOperation({ summary: 'Remote blocklist sync status' })
  public async syncStatus(): Promise<{
    readonly settings: {
      readonly enabled: boolean;
      readonly url: string;
    };
    readonly lastResult: BlocklistSyncResult | null;
    readonly heldEntries: number;
  }> {
    return this.blocklistSyncService.getStatus();
  }

  /**
   * The sync's own settings: whether the SCHEDULED run happens, and where the
   * list comes from.
   *
   * Gated like the run itself: this URL decides what is written and what is
   * removed, so pointing it somewhere else is the same power the button has.
   */
  @Patch('sync/settings')
  @RequireAllPermissions(['blocked_identities', 'create'], ['blocked_identities', 'delete'])
  @ApiOperation({ summary: 'Update the remote blocklist sync settings' })
  public async updateSyncSettings(
    @Body() dto: UpdateBlocklistSyncSettingsDto,
    @CurrentAdmin() admin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<{ readonly enabled: boolean; readonly url: string }> {
    try {
      const settings = await this.blocklistSyncService.updateSettings({
        ...(dto.enabled === undefined ? {} : { enabled: dto.enabled }),
        ...(dto.url === undefined ? {} : { url: dto.url }),
      });
      await this.audit(
        admin,
        req,
        { enabled: settings.enabled, url: settings.url },
        'blocked_identity.sync_settings',
      );
      return settings;
    } catch (error) {
      // A URL the outbound policy refuses is the OPERATOR'S INPUT being wrong,
      // not the panel breaking: it must read as 400 with the policy's own
      // sentence, because the sentence says which URL was refused and why.
      // Left as a plain Error it became a 500 with no body, which tells the
      // operator nothing and sends them to the logs for an answer the panel
      // already had.
      if (error instanceof BlocklistSyncSettingsError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  private async audit(
    admin: CurrentAdminInterface,
    req: Request,
    metadata: Record<string, unknown>,
    action = 'blocked_identity.changed',
  ): Promise<void> {
    const requestMetadata = extractRequestMetadata(req);
    await this.prismaService.adminAuditLog
      .create({
        data: {
          adminUserId: admin.id,
          action,
          ipAddress: requestMetadata.remoteAddress,
          userAgent: requestMetadata.userAgent,
          metadata: metadata as never,
        },
      })
      // Best-effort: losing the audit row must not undo a block the operator
      // just made. The block is the thing with a security consequence.
      .catch(() => undefined);
  }
}
