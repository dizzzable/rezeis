import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';

import {
  ADD_ON_TARGET_PART_REFUSALS,
  describeTargetPartRefusal,
  readAddOnTargetPart,
  resolveAddOnTargetPart,
} from '../../add-on-entitlements/domain/add-on-target-part';
import { InternalAdminAuthGuard } from '../../auth/guards/internal-admin-auth.guard';
import type { HeaderBag } from '../../reiwa-peers/reiwa-client-headers';
import { ReiwaPeerRegistry } from '../../reiwa-peers/reiwa-peer-registry.service';
import { AddOnEligibilityService, AddOnEligibilityResult } from '../services/add-on-eligibility.service';
import { AddOnsService, AddOnInterface } from '../services/add-ons.service';
import { TrafficResetService } from '../services/traffic-reset.service';

/**
 * Internal add-ons endpoint for reiwa.
 * Returns active add-ons applicable to a specific plan.
 */
@Controller('internal/add-ons')
@UseGuards(InternalAdminAuthGuard)
// NOT THROTTLED PER ADDRESS. Every call here comes from the cabinet’s
// backend — one address, on behalf of every customer at once — so the global
// 600/minute per-IP limit was 600 requests a minute for the whole customer
// base together, and past it the cabinet stopped working for everybody. The
// argument in full, including why a per-address limit protects nothing on a
// route behind `InternalAdminAuthGuard`, is on
// `src/modules/user-hints/controllers/internal-user-hints.controller.ts`.
@SkipThrottle()
export class InternalAddOnsController {
  public constructor(
    private readonly addOnsService: AddOnsService,
    private readonly addOnEligibilityService: AddOnEligibilityService,
    private readonly trafficResetService: TrafficResetService,
    private readonly peers: ReiwaPeerRegistry,
  ) {}

  /**
   * Legacy plan-scoped listing (contract v1). Retained during rollout for
   * existing clients; it must NOT power new checkout authority.
   */
  @Get('plan/:planId')
  public listForPlan(@Param('planId') planId: string): Promise<readonly AddOnInterface[]> {
    return this.addOnsService.listForPlan(planId);
  }

  /**
   * Subscription/term-specific eligibility (contract v2). Authoritative for
   * discovery: returns only add-ons eligible for this subscription's active
   * term, each with activation timing, expiry and an explanation code.
   *
   * `userId`/`telegramId` identify the calling cabinet user; the service scopes
   * the subscription to that owner (a mismatch is a 404) so one user can never
   * read another's eligibility. The reiwa BFF always forwards the authenticated
   * session identity.
   *
   * The CALLER is the audience: the offer is what this cabinet can show
   * (`ReiwaPeerRegistry.viewOfRequest`) — its own headers, or for a silent one
   * the evidence it left. The web page that shows the offer is served by
   * reiwa-api, which declares the SPA's `web.*` capabilities.
   */
  @Get('subscriptions/:subscriptionId')
  public async listForSubscription(
    @Param('subscriptionId') subscriptionId: string,
    @Query('userId') userId?: string,
    @Query('telegramId') telegramId?: string,
    @Headers() headers?: HeaderBag,
  ): Promise<AddOnEligibilityResult> {
    return this.addOnEligibilityService.listForSubscription(
      subscriptionId,
      { userId, telegramId },
      await this.peers.viewOfRequest(headers, 'api'),
    );
  }

  /**
   * Takes a FREE traffic reset from the subscription's allowance.
   *
   * ── Why this is not a checkout ────────────────────────────────────────────
   *
   * A free reset is not a purchase. Routing it through the add-on checkout
   * would mean minting a zero-price transaction, choosing a gateway for money
   * nobody pays, and teaching the fulfilment path — the most consequential code
   * in this system — a second meaning for "settled". The PAID reset goes
   * through checkout exactly like every other add-on; this path exists so the
   * free one never touches the money flow at all.
   *
   * ── The allowance is re-checked HERE ──────────────────────────────────────
   *
   * The offer says whether it is free; this endpoint decides. Two tabs, a
   * double tap or a replayed request would otherwise each read "free" from a
   * stale offer and spend an allowance of one twice over. The check and the
   * reset are one call into the service, and the history row it writes is the
   * same row the count reads.
   *
   * ── On two parts, the part ────────────────────────────────────────────────
   *
   * `targetPart` says whose counter is zeroed, by the checkout's own rule
   * (`resolveAddOnTargetPart`, over the `targetParts` this very listing gives
   * the add-on): inferred from one choice, `ADDON_TARGET_PART_REQUIRED` between
   * two, `ADDON_TARGET_PART_UNAVAILABLE` for a part the reset cannot take — or
   * for `secondary` on a subscription of one part. Refused as the checkout
   * refuses, 400 with the code, before the allowance is touched. The
   * allowance itself stays one per subscription term, whichever part it is
   * spent on.
   */
  @Post('subscriptions/:subscriptionId/reset-traffic')
  @HttpCode(HttpStatus.OK)
  public async resetTraffic(
    @Param('subscriptionId') subscriptionId: string,
    @Body()
    body: {
      readonly addOnId?: unknown;
      readonly userId?: unknown;
      readonly telegramId?: unknown;
      readonly targetPart?: unknown;
    },
    @Headers() headers?: HeaderBag,
  ): Promise<{ readonly ok: boolean; readonly reason: string | null }> {
    const addOnId = typeof body.addOnId === 'string' ? body.addOnId : null;
    if (addOnId === null) {
      throw new BadRequestException('addOnId is required');
    }
    // WHO IS ASKING. Without it this route is a write on any subscription id
    // a caller cares to type: it shipped that way, and the comment above it
    // claimed the service scoped by owner while nothing did. The sibling GET
    // on this controller has always taken these two.
    const owner = {
      ...(typeof body.userId === 'string' ? { userId: body.userId } : {}),
      ...(typeof body.telegramId === 'string' ? { telegramId: body.telegramId } : {}),
    };
    if (owner.userId === undefined && owner.telegramId === undefined) {
      throw new BadRequestException('userId or telegramId is required');
    }

    // THE OFFER DECIDES WHAT IS CLAIMABLE. Re-resolving the listing here is
    // what applies plan applicability, the finite-traffic baseline and the
    // subscription's status to the claim — the same code that decided what to
    // show. Checking only `isActive` and the type, as the first version did,
    // let a customer post an add-on id read off some other subscription's
    // listing and reset traffic on a plan it was never offered for.
    // Asked as the caller's own listing, so it offers exactly what that page
    // showed. A reset is never withheld by the cabinet's capabilities; only
    // «до сброса» traffic is (`AddOnEligibilityService.listForSubscription`).
    const offer = await this.addOnEligibilityService.listForSubscription(
      subscriptionId,
      owner,
      await this.peers.viewOfRequest(headers, 'api'),
    );
    const offered = offer.addOns.find((candidate) => candidate.id === addOnId);
    if (offered === undefined || offered.freeAllowance?.isFree !== true) {
      return { ok: false, reason: 'this option is not available' };
    }

    // A `targetPart` that is neither part is not one this reset can take.
    const requested = readAddOnTargetPart(body.targetPart);
    const resolution =
      body.targetPart !== undefined && body.targetPart !== null && requested === null
        ? ({ kind: 'REFUSED', code: ADD_ON_TARGET_PART_REFUSALS.unavailable } as const)
        : resolveAddOnTargetPart({ targetParts: offered.targetParts, requested });
    if (resolution.kind === 'REFUSED') {
      throw new BadRequestException({
        code: resolution.code,
        message: describeTargetPartRefusal(resolution.code),
      });
    }

    return this.trafficResetService.claimFree({
      subscriptionId,
      addOnId,
      owner,
      ...(resolution.kind === 'PART' ? { part: resolution.part } : {}),
    });
  }
}
