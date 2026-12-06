import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';

import { CurrentAdmin } from '../../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import { RbacService } from '../../rbac/services/rbac.service';
import { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import { extractRequestMetadata } from '../../auth/utils/request-metadata.util';
import {
  CreateBroadcastDraftDto,
  EditBroadcastDto,
  ListBroadcastRecipientsQueryDto,
  SendBroadcastDto,
  SendTestBroadcastDto,
  UpdateBroadcastDraftDto,
} from '../dto/broadcast-payload.dto';
import {
  BroadcastAudiencePreviewInterface,
  BroadcastInterface,
  BroadcastRecipientPageInterface,
} from '../interfaces/broadcast.interface';
import { BroadcastService } from '../services/broadcast.service';
import { BroadcastDeliveryService } from '../services/broadcast-delivery.service';
import {
  BroadcastQueueService,
  PartialEnqueueError,
} from '../services/broadcast-queue.service';
import {
  BroadcastMediaUploadService,
  UploadedMediaInterface,
} from '../services/broadcast-media-upload.service';
import {
  BROADCAST_AUDIT_ACTIONS,
  changedBroadcastFields,
  changedSentBroadcastFields,
} from '../utils/broadcast-audit.util';

@ApiTags('admin/broadcast')
@ApiBearerAuth('JWT')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@RequirePermission('broadcasts', 'view')
@Controller('admin/broadcast')
// ── THE AUDIT TRAIL ────────────────────────────────────────────────────────
// Every handler that changes a broadcast writes ONE admin-audit row
// (`BROADCAST_AUDIT_ACTIONS`) after the whole mutation has succeeded: actor =
// the calling admin, target = the broadcast, and a few numbers and statuses —
// never the message text. `uploadMedia` writes none: it stores a file in the
// Telegram stash and changes no broadcast until a draft save references it.
export class AdminBroadcastController {
  public constructor(
    private readonly broadcastService: BroadcastService,
    private readonly broadcastMediaUploadService: BroadcastMediaUploadService,
    private readonly broadcastQueueService: BroadcastQueueService,
    private readonly broadcastDeliveryService: BroadcastDeliveryService,
    private readonly rbacService: RbacService,
  ) {}

  /**
   * Whether this caller may destroy a broadcast.
   *
   * Asked here rather than with a second `@RequirePermission` because the
   * elevated permission must not gate the ENDPOINT: test-sending a preview is
   * `broadcasts:run` and must stay available to a role that holds run and not
   * delete — the default `operator` is exactly that shape. `@RequirePermission`
   * can only allow or refuse the whole route, so the distinction lives in what
   * the handler does afterwards. Same reasoning, same shape as
   * `AdminPaymentGatewaysController.canRevealSecrets`.
   */
  private async canDeleteBroadcasts(admin: CurrentAdminInterface): Promise<boolean> {
    return this.rbacService.hasPermission(
      { id: admin.id, role: admin.role, rbacRoleId: admin.rbacRoleId ?? null },
      'broadcasts',
      'delete',
    );
  }

  // ── CRUD ────────────────────────────────────────────────────────────────

  @Get('drafts')
  @ApiOperation({ summary: 'List broadcast drafts and historical entries' })
  public listDrafts(): Promise<readonly BroadcastInterface[]> {
    return this.broadcastService.listDrafts();
  }

  @Get(':broadcastId')
  @ApiOperation({ summary: 'Get a broadcast by id' })
  public getBroadcast(
    @Param('broadcastId') broadcastId: string,
  ): Promise<BroadcastInterface> {
    return this.broadcastService.getBroadcast(broadcastId);
  }

  @Post('drafts')
  @RequirePermission('broadcasts', 'create')
  @ApiOperation({ summary: 'Create a new broadcast draft' })
  public async createDraft(
    @Body() dto: CreateBroadcastDraftDto,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<BroadcastInterface> {
    const created = await this.broadcastService.createDraft({ dto, currentAdmin });
    await this.broadcastService.recordAdminAction(
      currentAdmin,
      extractRequestMetadata(req),
      BROADCAST_AUDIT_ACTIONS.CREATED,
      created.id,
      {
        audience: created.audience,
        audienceFiltered: created.audienceFilter !== null,
        statusAfter: created.status,
      },
    );
    return created;
  }

  @Patch('drafts/:broadcastId')
  @RequirePermission('broadcasts', 'edit')
  @ApiOperation({ summary: 'Update a broadcast draft' })
  public async updateDraft(
    @Param('broadcastId') broadcastId: string,
    @Body() dto: UpdateBroadcastDraftDto,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<BroadcastInterface> {
    // Read first, so the trail can name what really moved — the request names
    // the whole form (`changedBroadcastFields`).
    const before = await this.broadcastService.getBroadcast(broadcastId);
    const updated = await this.broadcastService.updateDraft({ broadcastId, dto });
    const changedFields = changedBroadcastFields(before, updated);
    // A save that moved nothing writes nothing. The panel re-saves the whole
    // form before every audience count and every test send, and a row per
    // click would bury the edits that did happen.
    if (changedFields.length > 0) {
      await this.broadcastService.recordAdminAction(
        currentAdmin,
        extractRequestMetadata(req),
        BROADCAST_AUDIT_ACTIONS.DRAFT_UPDATED,
        broadcastId,
        { changedFields, status: updated.status },
      );
    }
    return updated;
  }

  @Get(':broadcastId/audience-preview')
  @ApiOperation({ summary: 'Compute the recipient count for a broadcast audience' })
  public previewAudience(
    @Param('broadcastId') broadcastId: string,
  ): Promise<BroadcastAudiencePreviewInterface> {
    return this.broadcastService.previewAudience(broadcastId);
  }

  // ── SEND (async via BullMQ) ─────────────────────────────────────────────

  @Post(':broadcastId/send')
  @RequirePermission('broadcasts', 'run')
  @ApiOperation({ summary: 'Start async delivery (supports scheduled send via delayMinutes)' })
  public async sendBroadcast(
    @Param('broadcastId') broadcastId: string,
    @Body() dto: SendBroadcastDto,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<{ jobId: string; message: string; scheduledFor?: string }> {
    const broadcast = await this.broadcastService.getBroadcast(broadcastId);
    // A SCHEDULED broadcast is re-sendable: that is how an operator moves the
    // time. The enqueue below REPLACES any pending start job for this
    // broadcast, so the new time is the one that fires and the old job cannot
    // go out behind it.
    if (broadcast.status !== 'DRAFT' && broadcast.status !== 'SCHEDULED') {
      throw new BadRequestException('Only draft or scheduled broadcasts can be sent');
    }

    // Dispatch-time promo gate: block the send if the tagged promo drifted
    // into EXPIRED/DEPLETED (or was deleted) since compose time.
    await this.broadcastService.assertPromoCodeDispatchable(broadcastId);

    const delayMs = dto.delayMinutes ? dto.delayMinutes * 60_000 : undefined;
    // Computed BEFORE the enqueue. A `delayMinutes` big enough to overflow the
    // date would otherwise throw here with the job already in the queue.
    const scheduledFor = delayMs === undefined ? null : new Date(Date.now() + delayMs);

    const jobId = await this.broadcastQueueService.enqueueStart(
      { broadcastId, adminId: currentAdmin.id },
      { delayMs },
    );
    // No audience size here: recipients are staged by the start job, so at
    // this point there is no count that is not a guess. The broadcast row’s
    // `totalCount` and the completion event carry the real one.
    const recordSend = (): Promise<void> =>
      this.broadcastService.recordAdminAction(
        currentAdmin,
        extractRequestMetadata(req),
        scheduledFor ? BROADCAST_AUDIT_ACTIONS.SCHEDULED : BROADCAST_AUDIT_ACTIONS.SENT,
        broadcastId,
        {
          statusBefore: broadcast.status,
          scheduledFor: scheduledFor?.toISOString() ?? null,
          audience: broadcast.audience,
          audienceFiltered: broadcast.audienceFilter !== null,
        },
      );

    // THE RECORD OF INTENT, written in the same request that enqueues the job.
    // A schedule that exists only as a delayed job in Redis cannot be shown,
    // cannot be cancelled and cannot be reconciled — which is exactly how a
    // pending send used to render as an ordinary draft with no actions on it.
    const recorded = await this.broadcastService.recordSchedule(broadcastId, scheduledFor, jobId);
    if (!recorded) {
      // ── LOSING THIS WRITE IS NOT AUTOMATICALLY AN ERROR ──────────────────
      //
      // The precondition failed, which means the status moved between the read
      // above and this write. There are two ways that happens and they deserve
      // opposite answers:
      //
      //  - The job we just queued was picked up and WON THE CLAIM. For an
      //    immediate send the in-process worker can do that in the few
      //    milliseconds before this line runs. The send is proceeding exactly
      //    as asked, and answering 400 told the operator their perfectly
      //    successful send had failed — after which the natural move is to
      //    press send again.
      //  - It was cancelled or had already finished. Then there is nothing to
      //    schedule, and the queued job has to be taken back or it would stage
      //    the whole audience a second time when it fires.
      const current = await this.broadcastService.getBroadcast(broadcastId);
      // Only an IMMEDIATE send may read this as success. A RESCHEDULE that lost
      // the claim has really failed: the broadcast is already going out at the
      // old time and the new one cannot be honoured, so answering 200 would
      // discard the operator's correction while telling them it worked.
      if (current.status !== 'PROCESSING' || scheduledFor !== null) {
        await this.broadcastQueueService.dropPendingStart(broadcastId);
        throw new BadRequestException(
          current.status === 'PROCESSING'
            ? 'This broadcast has already started sending — it can no longer be rescheduled'
            : 'Broadcast is no longer draft or scheduled',
        );
      }
      // Under way already, which is exactly what was asked for.
      await recordSend();
      return { jobId, message: 'Broadcast delivery enqueued' };
    }

    await recordSend();
    const result: { jobId: string; message: string; scheduledFor?: string } = {
      jobId,
      message: scheduledFor ? 'Broadcast scheduled' : 'Broadcast delivery enqueued',
    };
    if (scheduledFor) {
      result.scheduledFor = scheduledFor.toISOString();
    }
    return result;
  }

  // ── TEST SEND (dev only) ────────────────────────────────────────────────

  @Post(':broadcastId/test')
  @RequirePermission('broadcasts', 'run')
  @ApiOperation({
    summary:
      'Send a preview of a draft — to the bot developer (BOT_DEV_ID), or to an explicit Telegram id',
  })
  public async sendTestBroadcast(
    @Param('broadcastId') broadcastId: string,
    @Body() dto: SendTestBroadcastDto,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<{ ok: true; draftRemoved: boolean; message: string; addressed: boolean }> {
    const broadcast = await this.broadcastService.getBroadcast(broadcastId);
    // Same widening as cancel and updateDraft: a pending send is still a send
    // that has not happened, and previewing it is exactly what an operator does
    // while deciding whether to let it go out.
    if (broadcast.status !== 'DRAFT' && broadcast.status !== 'SCHEDULED') {
      throw new BadRequestException('Only draft broadcasts can be test-sent');
    }
    // A client that posts no body at all (older SPA, curl) is still the
    // developer-default path, never a crash on `dto.telegramId`.
    const addressed = typeof dto?.telegramId === 'string' && dto.telegramId.trim().length > 0;
    const result = await this.broadcastDeliveryService.sendTestToDev(broadcastId, {
      ...(addressed ? { telegramId: dto.telegramId?.trim() } : {}),
    });
    if (!result.ok) {
      throw new BadRequestException(
        result.reason === 'relay-disabled'
          ? addressed
            ? 'No test target: the bot relay is not configured (REIWA_URL / WEBHOOK_SECRET_HEADER), so the preview cannot reach a Telegram account'
            : 'No test target: configure the bot relay (REIWA_URL / WEBHOOK_SECRET_HEADER) or set a user role to DEV'
          : result.reason === 'empty'
            ? 'Draft has no content to preview'
            : addressed
              ? 'The preview did not reach the given Telegram account'
              : 'Test send failed',
      );
    }
    // Clean up the preview shell so test runs do not accumulate orphan DRAFT
    // rows in the broadcast list — but ONLY for a caller who could have deleted
    // it through the front door.
    //
    // This used to run unconditionally, justified by a comment saying the row
    // is "a throwaway preview shell (no recipients/messages)". That describes
    // the panel's own flow, which creates a shell and immediately test-sends
    // it. Nothing here enforced it: `broadcastId` is caller-supplied and the
    // only precondition is DRAFT, so the endpoint deleted ANY draft it was
    // pointed at. And "no messages" cannot tell the two apart — `messages` are
    // written at dispatch, so EVERY draft has none, including one somebody
    // spent an afternoon writing.
    //
    // That made `broadcasts:run` a way to destroy drafts without holding
    // `broadcasts:delete`, which this catalog deliberately separates: the
    // default `operator` role holds view/create/edit/run and no delete, and
    // `DELETE :broadcastId` is gated on delete precisely so destruction is its
    // own privilege. The invariant restored here is that a side effect must
    // never reach further than the caller's own hands.
    //
    // A run-only caller therefore leaves the shell behind. That is a stray row
    // in a list, undone by anyone with delete — the failure it replaces was
    // silent, permanent loss of somebody else's work.
    let draftRemoved = false;
    if (await this.canDeleteBroadcasts(currentAdmin)) {
      try {
        await this.broadcastService.deleteBroadcast(broadcastId);
        draftRemoved = true;
      } catch {
        // Non-fatal: the preview already reached the developer.
      }
    }
    // ONE row, the preview’s: the shell cleanup above is part of it
    // (`draftRemoved`), not a separate «broadcast deleted».
    await this.broadcastService.recordAdminAction(
      currentAdmin,
      extractRequestMetadata(req),
      BROADCAST_AUDIT_ACTIONS.TEST_SENT,
      broadcastId,
      { status: broadcast.status, addressed, draftRemoved },
    );
    // SAID OUT LOUD, because the panel has to know. It forgot the draft id
    // unconditionally after a test send, so a run-only caller — who leaves the
    // shell behind by design — got a second row on the next save, and could
    // delete neither of them.
    return {
      ok: true,
      draftRemoved,
      message: addressed ? 'Test preview sent to the given Telegram account' : 'Test preview sent to developer',
      addressed,
    };
  }

  // ── CANCEL ──────────────────────────────────────────────────────────────

  @Post(':broadcastId/cancel')
  @RequirePermission('broadcasts', 'edit')
  @ApiOperation({ summary: 'Cancel a broadcast in progress (removes pending jobs, marks messages CANCELED)' })
  public async cancelBroadcast(
    @Param('broadcastId') broadcastId: string,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<{ canceledMessages: number; message: string }> {
    const broadcast = await this.broadcastService.getBroadcast(broadcastId);
    // SCHEDULED belongs here, and its absence was a regression: a pending send
    // used to be a DRAFT and cancellable, then it got its own status and this
    // guard was not widened with it. The panel offered the button anyway, so
    // stopping a scheduled broadcast answered 400 — and a scheduled row has no
    // delete button either, which left it with no way to be stopped at all.
    if (
      broadcast.status !== 'PROCESSING' &&
      broadcast.status !== 'DRAFT' &&
      broadcast.status !== 'SCHEDULED'
    ) {
      throw new BadRequestException('Only DRAFT, SCHEDULED or PROCESSING broadcasts can be canceled');
    }

    // The BROADCAST is marked cancelled first, then its messages — and the
    // order matters now in a way it did not before.
    //
    // A running batch re-reads each recipient's status and skips the cancelled
    // ones, which is the point; the side effect is that the batch finishes
    // almost instantly instead of grinding through a relay call per person. It
    // then calls `checkAndFinalize`, sees nothing pending, reads the broadcast
    // row — and with the old order that row still said PROCESSING, so it
    // finalised and sent the operator "Broadcast completed: N sent" about the
    // broadcast they had just cancelled. Flipping the row first closes the
    // window: a worker arriving in it now reads CANCELED and stands down.
    await this.broadcastService.updateStatus(broadcastId, 'CANCELED');
    const canceledMessages = await this.broadcastQueueService.cancelBroadcast(broadcastId);
    await this.broadcastService.recordAdminAction(
      currentAdmin,
      extractRequestMetadata(req),
      BROADCAST_AUDIT_ACTIONS.CANCELED,
      broadcastId,
      {
        statusBefore: broadcast.status,
        statusAfter: 'CANCELED',
        audienceSize: broadcast.totalCount,
        canceledMessages,
      },
    );

    return { canceledMessages, message: 'Broadcast canceled' };
  }

  // ── PAUSE / RESUME (D4) ─────────────────────────────────────────────────
  //
  // Pause carries cancel's permission (it stops a send), resume carries
  // send's (it starts one again). A paused broadcast stays PROCESSING, so
  // cancel keeps working on it unchanged.

  @Post(':broadcastId/pause')
  @RequirePermission('broadcasts', 'edit')
  @ApiOperation({ summary: 'Pause a running broadcast: no new batches; the batch in flight finishes' })
  public async pauseBroadcast(
    @Param('broadcastId') broadcastId: string,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<{ pausedAt: string; droppedBatches: number; message: string }> {
    // The transition first: only the request that wins it touches the queue.
    const pausedAt = await this.broadcastService.pauseBroadcast(
      broadcastId,
      currentAdmin,
      extractRequestMetadata(req),
    );
    // Waiting batches go; their recipients stay PENDING for the resume. A
    // start job still queued goes too, or it would batch them again.
    await this.broadcastQueueService.dropPendingStart(broadcastId);
    const droppedBatches = await this.broadcastQueueService.dropPendingBatches(broadcastId);
    return { pausedAt: pausedAt.toISOString(), droppedBatches, message: 'Broadcast paused' };
  }

  @Post(':broadcastId/resume')
  @RequirePermission('broadcasts', 'run')
  @ApiOperation({ summary: 'Resume a paused broadcast from the recipients still pending' })
  public async resumeBroadcast(
    @Param('broadcastId') broadcastId: string,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<{ jobId: string; message: string }> {
    await this.broadcastService.resumeBroadcast(broadcastId, currentAdmin, extractRequestMetadata(req));
    // The start job resumes a PROCESSING broadcast from its PENDING rows
    // (`stageRecipients`) and drops any superseded batch before re-batching,
    // which is exactly "continue where it stopped".
    const jobId = await this.broadcastQueueService.enqueueStart({
      broadcastId,
      adminId: currentAdmin.id,
    });
    return { jobId, message: 'Broadcast resumed' };
  }

  // ── RECIPIENTS (D4) ─────────────────────────────────────────────────────

  @Get(':broadcastId/recipients')
  @ApiOperation({ summary: 'One page of recipients with status and the recorded reason' })
  public async listRecipients(
    @Param('broadcastId') broadcastId: string,
    @Query() query: ListBroadcastRecipientsQueryDto,
  ): Promise<BroadcastRecipientPageInterface> {
    return this.broadcastService.listRecipients(broadcastId, {
      ...(query.status !== undefined ? { status: query.status } : {}),
      page: query.page ?? 1,
      limit: query.limit ?? 50,
    });
  }

  // ── EDIT (already-sent messages) ────────────────────────────────────────

  @Post(':broadcastId/edit')
  @RequirePermission('broadcasts', 'edit')
  @ApiOperation({ summary: 'Edit a sent broadcast: rewrite cabinet feed + Telegram messages' })
  public async editBroadcast(
    @Param('broadcastId') broadcastId: string,
    @Body() dto: EditBroadcastDto,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<{
    batches: number;
    totalMessages: number;
    /**
     * What happened to the ONE public copy on the operator channel. Narrowed to
     * what this handler can actually answer, so the API description does not
     * advertise an outcome it never emits.
     */
    channel: 'edited' | 'no-post' | 'unaddressable' | 'failed';
    message: string;
  }> {
    const broadcast = await this.broadcastService.getBroadcast(broadcastId);
    if (broadcast.status !== 'COMPLETED') {
      throw new BadRequestException('Only completed broadcasts can be edited');
    }
    // Always update the stored payload + cabinet-feed events so web-only and
    // Telegram users see the corrected text in their in-app feed.
    // `dto.parseMode` STRAIGHT THROUGH: omitted stays `undefined`, which leaves
    // the stored value alone. `?? null` collapsed "the caller said nothing"
    // into "strip the formatting".
    await this.broadcastService.updateBroadcastContent({
      broadcastId,
      text: dto.text,
      parseMode: dto.parseMode,
    });
    // Telegram message edits now apply to BOTH direct media sends and text
    // broadcasts (the reiwa-bot fanout returns the message id, which we persist
    // on delivery). The edit worker silently skips messages outside Telegram's
    // 48h edit window. Default to HTML — that's what text delivery sends.
    const sentMessages = await this.broadcastQueueService.getSentMessageIds(broadcastId);
    let batches = 0;
    if (sentMessages.length > 0) {
      batches = await this.broadcastQueueService.enqueueEdit({
        broadcastId,
        newText: dto.text,
        // THE EFFECTIVE STORED VALUE, not a transport default. Passing
        // `?? 'HTML'` here is what made the worker write HTML back into the
        // payload: a later "retry failed" then read that and re-sent the tail
        // of the audience with parse_mode HTML, where the head had got none —
        // so a bare `<` or `&` in the operator's text made Telegram refuse
        // exactly the recipients the retry existed to reach. The worker picks
        // the wire value itself, the same way delivery does.
        // `!== undefined`, NOT `??`. An explicit `null` is the operator asking
        // to strip the formatting, and `??` treated it the same as an omitted
        // key — so the strip landed in the payload and the worker then wrote
        // the resurrected value straight back over it, while the wire still
        // carried the old parse mode.
        parseMode:
          dto.parseMode !== undefined ? dto.parseMode : (broadcast.payload.parseMode ?? null),
        messageIds: sentMessages,
      });
    }
    // THE PUBLIC COPY, once. The channel post is not a recipient and is not in
    // `sentMessages`, so it used to be the one message a correction never
    // reached — leaving the original text up in the only place anyone else can
    // read it. Reported rather than thrown: the recipients' edit is already
    // under way and is the larger half of the correction.
    // ALWAYS 'HTML' for the channel: `postToChannelIfConfigured` creates that
    // post with HTML and nothing else, so re-parsing the edit as anything the
    // operator chose for the per-recipient copies would have Telegram refuse
    // it — and the public copy would keep the old text with only a warning to
    // show for it.
    const channel = await this.broadcastDeliveryService.syncChannelPost(
      broadcastId,
      dto.text,
      'HTML',
    );
    // Which fields moved, by name — the corrected text itself stays out of the
    // trail, as the original does.
    await this.broadcastService.recordAdminAction(
      currentAdmin,
      extractRequestMetadata(req),
      BROADCAST_AUDIT_ACTIONS.EDITED,
      broadcastId,
      {
        status: broadcast.status,
        changedFields: changedSentBroadcastFields(broadcast.payload, dto),
        audienceSize: broadcast.totalCount,
        telegramMessages: sentMessages.length,
        editBatches: batches,
        channel,
      },
    );
    return {
      batches,
      totalMessages: sentMessages.length,
      channel,
      // `unaddressable` counts as a failure to report, not a success: the post
      // exists, it still shows the old text, and nothing here can reach it.
      message:
        channel === 'failed' || channel === 'unaddressable'
          ? 'Broadcast updated, but the channel post could not be edited — check it by hand'
          : 'Broadcast updated',
    };
  }

  // ── DELETE (whole broadcast) ────────────────────────────────────────────

  @Delete(':broadcastId')
  @RequirePermission('broadcasts', 'delete')
  @ApiOperation({ summary: 'Delete a broadcast and all of its message rows' })
  public async deleteBroadcast(
    @Param('broadcastId') broadcastId: string,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<{ deleted: true }> {
    // Read before it is gone: the trail is the only place its status and size
    // survive the delete.
    const broadcast = await this.broadcastService.getBroadcast(broadcastId);
    await this.broadcastService.deleteBroadcast(broadcastId);
    await this.broadcastService.recordAdminAction(
      currentAdmin,
      extractRequestMetadata(req),
      BROADCAST_AUDIT_ACTIONS.DELETED,
      broadcastId,
      { statusBefore: broadcast.status, audienceSize: broadcast.totalCount },
    );
    return { deleted: true };
  }

  // ── DELETE (already-sent messages) ──────────────────────────────────────

  @Delete(':broadcastId/messages')
  @RequirePermission('broadcasts', 'delete')
  @ApiOperation({ summary: 'Delete already-sent messages from Telegram (within 48h window)' })
  public async deleteBroadcastMessages(
    @Param('broadcastId') broadcastId: string,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<{
    batches: number;
    totalMessages: number;
    /** Cabinet-feed rows removed with the same recall (0 for a feed-less send). */
    feedRowsRemoved: number;
    /** See the edit handler: narrowed to what a recall can actually answer. */
    channel: 'deleted' | 'no-post' | 'unaddressable' | 'failed';
    message: string;
  }> {
    const broadcast = await this.broadcastService.getBroadcast(broadcastId);
    if (broadcast.status !== 'COMPLETED') {
      throw new BadRequestException('Only completed broadcasts can have messages deleted');
    }
    const sentMessages = await this.broadcastQueueService.getSentMessageIds(broadcastId);
    // ── THE PUBLIC COPY IS A REASON TO PROCEED ON ITS OWN ─────────────────
    //
    // Refusing here whenever no recipient message is left took the channel post
    // down with it: a broadcast delivered only to web-only users has no
    // Telegram message ids at all, and one already recalled has none either —
    // so the copy anyone can still read had no route left in the panel. The
    // recall now refuses only when there is nothing ANYWHERE to remove.
    const channelPost = await this.broadcastDeliveryService.channelPostState(broadcastId);
    if (sentMessages.length === 0 && channelPost === 'no-post') {
      throw new BadRequestException('No sent messages found to delete');
    }
    const batches =
      sentMessages.length === 0
        ? 0
        : await this.broadcastQueueService.enqueueDelete({
            broadcastId,
            messageIds: sentMessages,
          });
    // The channel copy goes too. Recalling from four hundred private chats and
    // leaving the post up on the channel is the version of this that is hardest
    // to explain — and the channel is usually the reason a recall is wanted.
    const channel = await this.broadcastDeliveryService.deleteChannelPost(broadcastId);
    // ── THE CABINET FEED IS A SEPARATE COPY ──────────────────────────────
    //
    // `deleteBatch` removes the Telegram messages; the in-app feed lives in
    // `user_notification_events`, and nothing touched it. So after a recall the
    // post was gone from Telegram and still sitting in every cabinet, which
    // also made the dialog's «сообщения убираются из чатов» the whole truth and
    // not the thing the subscriber sees. Removed synchronously: it is one
    // indexed DELETE, and the operator's answer can count it.
    const feedRowsRemoved = await this.broadcastService.deleteBroadcastFeedRows(broadcastId);
    await this.broadcastService.recordAdminAction(
      currentAdmin,
      extractRequestMetadata(req),
      BROADCAST_AUDIT_ACTIONS.RECALLED,
      broadcastId,
      {
        status: broadcast.status,
        audienceSize: broadcast.totalCount,
        telegramMessages: sentMessages.length,
        recallBatches: batches,
        feedRowsRemoved,
        channel,
      },
    );
    return {
      batches,
      totalMessages: sentMessages.length,
      feedRowsRemoved,
      channel,
      // `batches === 0` is a real outcome now: a broadcast whose only remaining
      // copy is the channel one has no recipient messages to enqueue.
      message:
        channel === 'failed' || channel === 'unaddressable'
          ? batches === 0
            ? 'Nothing was recalled: the channel post could not be deleted — remove it by hand'
            : 'Recall enqueued, but the channel post could not be deleted — remove it by hand'
          : batches === 0
            ? 'Channel post deleted'
            : 'Delete enqueued',
    };
  }

  // ── RETRY FAILED ────────────────────────────────────────────────────────

  @Post(':broadcastId/retry')
  @RequirePermission('broadcasts', 'run')
  @ApiOperation({ summary: 'Retry all failed messages for a broadcast' })
  public async retryFailed(
    @Param('broadcastId') broadcastId: string,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<{ batches: number; totalMessages: number; message: string }> {
    const broadcast = await this.broadcastService.getBroadcast(broadcastId);
    if (broadcast.status !== 'COMPLETED' && broadcast.status !== 'FAILED') {
      throw new BadRequestException('Only completed or failed broadcasts can be retried');
    }
    const failedMessages = await this.broadcastQueueService.getFailedMessageIds(broadcastId);
    if (failedMessages.length === 0) {
      throw new BadRequestException('No failed messages to retry');
    }
    // Claim FIRST — see `beginRetry`. Writing the status afterwards let a fast
    // retry finish and finalize before the write landed, which then stamped
    // PROCESSING over a completed send and stranded it there permanently.
    const previous = await this.broadcastService.beginRetry(broadcastId);
    if (previous === null) {
      throw new BadRequestException('This broadcast is already running — wait for it to finish');
    }

    const recordRetry = (retryBatches: number, partial: boolean): Promise<void> =>
      this.broadcastService.recordAdminAction(
        currentAdmin,
        extractRequestMetadata(req),
        BROADCAST_AUDIT_ACTIONS.RETRIED,
        broadcastId,
        {
          statusBefore: previous,
          statusAfter: 'PROCESSING',
          failedMessages: failedMessages.length,
          retryBatches,
          ...(partial ? { partial: true } : {}),
        },
      );
    let batches: number;
    try {
      // ALL of them to PENDING first — see `markForRetry`. Left to the batches,
      // a multi-batch retry could finalize the broadcast as COMPLETED while
      // most of it had not started, because the finaliser's guard counts
      // PENDING rows and the not-yet-reset ones were still FAILED.
      await this.broadcastService.markForRetry(broadcastId, failedMessages);
      batches = await this.broadcastQueueService.enqueueRetry({
        broadcastId,
        messageIds: failedMessages,
      });
    } catch (err: unknown) {
      // Roll back ONLY if the fan-out placed nothing at all. It is a loop of
      // queue writes, so a failure halfway leaves earlier batches queued and
      // running — restoring the status then tells the panel the broadcast has
      // finished while it is actively re-delivering. When some batches did land
      // the broadcast stays PROCESSING and its own finaliser settles it, which
      // is the truthful state.
      const enqueued = err instanceof PartialEnqueueError ? err.batchesEnqueued : 0;
      if (enqueued > 0) {
        // Part of the retry IS running and the request still fails: the row
        // says so, or the trail would show no retry behind live deliveries.
        await recordRetry(enqueued, true);
      }
      if (enqueued === 0) {
        // The message ids too: `markForRetry` has already put them back to
        // PENDING, and a PENDING row under a settled broadcast is reachable by
        // nothing at all.
        await this.broadcastService.abortRetry(broadcastId, previous, failedMessages);
      }
      throw err;
    }

    await recordRetry(batches, false);
    return { batches, totalMessages: failedMessages.length, message: 'Retry enqueued' };
  }

  // ── MEDIA UPLOAD ────────────────────────────────────────────────────────

  @Post('upload-media')
  @RequirePermission('broadcasts', 'edit')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024 } }))
  @ApiOperation({ summary: 'Upload photo/video to Telegram and return file_id' })
  public async uploadMedia(
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentAdmin() _currentAdmin: CurrentAdminInterface,
  ): Promise<UploadedMediaInterface> {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    const mediaType = inferMediaTypeFromMime(file.mimetype);
    if (!mediaType) {
      throw new BadRequestException(
        `Unsupported file type: ${file.mimetype}. Allowed: image/* or video/*`,
      );
    }
    return this.broadcastMediaUploadService.upload({
      buffer: file.buffer,
      originalName: file.originalname,
      mimeType: file.mimetype,
      mediaType,
    });
  }
}

function inferMediaTypeFromMime(mime: string): 'photo' | 'video' | null {
  if (mime.startsWith('image/')) return 'photo';
  if (mime.startsWith('video/')) return 'video';
  return null;
}
