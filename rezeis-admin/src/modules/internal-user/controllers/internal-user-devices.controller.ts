/**
 * InternalUserDevicesController
 * ─────────────────────────────
 * Handles device management requests from reiwa (user-facing BFF).
 *
 * When a user deletes a device through reiwa:
 *   1. Reiwa calls `DELETE /api/internal/user/:userId/devices/:hwid`
 *   2. We find the user's current subscription (by reiwa id)
 *   3. We call Remnawave API to delete the HWID
 *   4. We emit a system event for the admin notification feed
 *
 * Auth: InternalAdminAuthGuard (Bearer token from api_tokens table).
 */
import {
  BadGatewayException,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { SubscriptionStatus } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { EVENT_TYPES, SystemEventsService } from '../../../common/services/system-events.service';
import { planNamesMetadata } from '../../../common/utils/plan-snapshot.util';
import { InternalAdminAuthGuard } from '../../auth/guards/internal-admin-auth.guard';
import { storedIdentityOf } from '../../remnawave/services/panel-user-address';
import { RemnawaveApiService } from '../../remnawave/services/remnawave-api.service';
import {
  mintMergedLinkToken,
  removeDeviceFromSecondPanelProfile,
  secondPanelProfileRef,
  type SecondPanelProfileColumns,
} from '../../remnawave/services/second-panel-profile';
import {
  isStalePanelIdentity,
  staleDeviceDeleteRefusalBody,
  staleRegenerateRefusalBody,
  UNLINKED_SUBSCRIPTIONS_PATH,
} from '../../remnawave/services/stale-panel-link';
import { requirePanelDeviceList } from '../../remnawave/utils/panel-device-read.util';
import { buildUserReferenceWhere } from '../utils/user-reference.util';

/**
 * How rotating the SECOND profile's link of a subscription of two parts went.
 * Never a throw: by then the first link is rotated and stored, so a failure is
 * reported beside the regeneration, not instead of it. `note` is the operator's
 * Russian line for the event card.
 */
type SecondPartLinkRotation =
  | { readonly rotated: true; readonly configUrl: string }
  | { readonly rotated: false; readonly note: string };

@Controller('internal/user')
@UseGuards(InternalAdminAuthGuard)
// NOT THROTTLED PER ADDRESS. Every call here comes from the cabinet’s
// backend — one address, on behalf of every customer at once — so the global
// 600/minute per-IP limit was 600 requests a minute for the whole customer
// base together, and past it the cabinet stopped working for everybody. The
// argument in full, including why a per-address limit protects nothing on a
// route behind `InternalAdminAuthGuard`, is on
// `src/modules/user-hints/controllers/internal-user-hints.controller.ts`.
@SkipThrottle()
export class InternalUserDevicesController {
  private readonly logger = new Logger(InternalUserDevicesController.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly remnawaveApiService: RemnawaveApiService,
    private readonly events: SystemEventsService,
  ) {}

  /**
   * Lists HWID devices for the user's current/active subscription.
   *
   * Reiwa calls: `GET /api/internal/user/:userRef/devices` where
   * `:userRef` is a reiwa_id (CUID) or a telegramId.
   *
   * The empty list below is a LOCAL fact — this user has no Remnawave-backed
   * subscription, so there is nothing that could hold a device — and stays an
   * empty list. Only the PANEL read is allowed to fail loudly
   * (`requirePanelDeviceList`), because only that one can be wrong about it.
   */
  @Get(':userRef/devices')
  public async listDevices(@Param('userRef') userRef: string) {
    const subscription = await this.findActiveSubscription(userRef);
    // `null` is the same condition the bare `remnawaveId` check tested — no
    // panel profile — with the two supplementary columns carried along when
    // there IS one, so a profile created on 2.x stays addressable after the
    // panel is upgraded to 3.x and its uuid stops naming anything.
    const identity = storedIdentityOf(subscription);
    if (identity === null) {
      return { devices: [], total: 0 };
    }
    const outcome = await this.remnawaveApiService.strictGetPanelUserDevices(identity);
    return requirePanelDeviceList(outcome);
  }

  /**
   * Deletes a specific HWID device from the user's subscription profile
   * on Remnawave.
   *
   * Reiwa calls: `DELETE /api/internal/user/:userRef/devices/:hwid`
   */
  @Delete(':userRef/devices/:hwid')
  @HttpCode(HttpStatus.OK)
  public async deleteDevice(
    @Param('userRef') userRef: string,
    @Param('hwid') hwid: string,
  ) {
    const subscription = await this.findActiveSubscription(userRef);
    // Split out of the `identity === null` test below rather than folded into
    // it. `storedIdentityOf` answers `null` for "no row at all" and for "row
    // without a panel profile" alike, so one test did cover both — but it
    // covered the first case in a way no later reader of `subscription` could
    // see, and the row IS read again below. Same exception, same message: the
    // two cases were never distinguishable to the caller and still are not.
    if (subscription === null) {
      throw new NotFoundException('No active subscription with a Remnawave profile');
    }
    const identity = storedIdentityOf(subscription);
    if (identity === null) {
      throw new NotFoundException('No active subscription with a Remnawave profile');
    }
    const userId = subscription.userId;

    // ── THE STALE-LINK REFUSAL, ON THE DEVICE VERB ─────────────────────────
    //
    // A different verb reaching the same wrong account. `deletePanelUserDevice`
    // names its owner through the SAME `panelUserAddress` fallback the
    // subscription delete does, so a stored identity that is not a decimal
    // resolves — via the recorded panel id, the saved subscription short uuid
    // or the panel username — to whatever account is LIVE at that address. On
    // an unrepaired duplicate pair that is a paying customer, and this frees a
    // device slot they are using, from a device they are using.
    //
    // The adapter refuses the same identity; this check is what answers reiwa
    // with a coded 409 instead of a failed request.
    //
    // SUBSCRIBER WORDING. This endpoint answers reiwa, so the sentence goes to
    // a customer who cannot open the operator panel; naming a screen there would
    // be a dead end rather than a next step. The log line names it instead.
    if (isStalePanelIdentity(identity.remnawaveId)) {
      this.logger.error(
        `deleteDevice: refused the HWID revocation for subscription ${subscription.id} — its ` +
          'stored Remnawave identity is not a 3.x numeric id, so revoking could have freed a slot ' +
          'belonging to somebody else. The automatic link check re-links it if it can prove the ' +
          `owner; otherwise it is listed in ${UNLINKED_SUBSCRIPTIONS_PATH}.`,
      );
      throw new ConflictException(staleDeviceDeleteRefusalBody('subscriber'));
    }

    const result = await this.remnawaveApiService.deletePanelUserDevice(identity, hwid);
    await this.revokeSecondPartDevice(subscription, hwid);

    // Resolve user info for rich Telegram notification
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: { telegramId: true, username: true, name: true },
    });

    this.events.info(
      EVENT_TYPES.SUBSCRIPTION_DEVICE_REVOKED,
      'DEVICE',
      `Device revoked by user: ${hwid}`,
      {
        userId,
        telegramId: user?.telegramId ? String(user.telegramId) : null,
        userName: user?.name ?? user?.username ?? userId,
        username: user?.username ?? null,
        subscriptionId: subscription.id,
        ...planNamesMetadata([subscription.planSnapshot]),
        remnawaveId: subscription.remnawaveId,
        hwid,
        remainingDevices: result.total,
      },
    );

    return { revoked: true, remainingDevices: result.total };
  }

  // ── Per-subscription endpoints ─────────────────────────────────────────
  //
  // The cabinet shows a device list scoped to the *currently selected*
  // subscription card, so these variants take an explicit subscriptionId and
  // verify it belongs to the resolved user before touching the panel.

  /**
   * Lists HWID devices for a SPECIFIC subscription of the user.
   *
   * Reiwa calls: `GET /api/internal/user/:userRef/subscriptions/:subscriptionId/devices`
   */
  @Get(':userRef/subscriptions/:subscriptionId/devices')
  public async listSubscriptionDevices(
    @Param('userRef') userRef: string,
    @Param('subscriptionId') subscriptionId: string,
  ) {
    const subscription = await this.findOwnedSubscription(userRef, subscriptionId);
    const identity = storedIdentityOf(subscription);
    if (identity === null) {
      return { devices: [], total: 0 };
    }
    const outcome = await this.remnawaveApiService.strictGetPanelUserDevices(identity);
    return requirePanelDeviceList(outcome);
  }

  /**
   * Deletes a specific HWID device from a SPECIFIC subscription.
   *
   * Reiwa calls: `DELETE /api/internal/user/:userRef/subscriptions/:subscriptionId/devices/:hwid`
   */
  @Delete(':userRef/subscriptions/:subscriptionId/devices/:hwid')
  @HttpCode(HttpStatus.OK)
  public async deleteSubscriptionDevice(
    @Param('userRef') userRef: string,
    @Param('subscriptionId') subscriptionId: string,
    @Param('hwid') hwid: string,
  ) {
    const subscription = await this.findOwnedSubscription(userRef, subscriptionId);
    // Same split as `deleteDevice`, for the same reason: `emitDeviceRevoked`
    // reads the row afterwards, so "there is no row" has to be ruled out where
    // that read can rest on it.
    if (subscription === null) {
      throw new NotFoundException('No subscription with a Remnawave profile');
    }
    const identity = storedIdentityOf(subscription);
    if (identity === null) {
      throw new NotFoundException('No subscription with a Remnawave profile');
    }
    // The same refusal as `deleteDevice`, spelled out at this site rather than
    // shared with it: the two endpoints resolve their subscription differently
    // (current-active vs explicitly owned), and a guard hoisted into the helper
    // they share would sit before the ownership check on one path and after it
    // on the other. Same test, same subscriber wording — this is the cabinet's
    // per-card device list, so the reader is again a customer.
    if (isStalePanelIdentity(identity.remnawaveId)) {
      this.logger.error(
        `deleteSubscriptionDevice: refused the HWID revocation for subscription ` +
          `${subscription.id} — its stored Remnawave identity is not a 3.x numeric id, so ` +
          'revoking could have freed a slot belonging to somebody else. The automatic link check ' +
          `re-links it if it can prove the owner; otherwise it is listed in ${UNLINKED_SUBSCRIPTIONS_PATH}.`,
      );
      throw new ConflictException(staleDeviceDeleteRefusalBody('subscriber'));
    }
    const result = await this.remnawaveApiService.deletePanelUserDevice(identity, hwid);
    await this.revokeSecondPartDevice(subscription, hwid);
    await this.emitDeviceRevoked(subscription, hwid, result.total);
    return { revoked: true, remainingDevices: result.total };
  }

  /**
   * Regenerates the subscription link for a SPECIFIC subscription: the panel
   * rotates the short UUID (old links die), we persist the new URL on our
   * subscription row so the cabinet "Connect"/"Copy" actions use the fresh
   * link, and we wipe all HWID devices for that profile.
   *
   * Reiwa calls: `POST /api/internal/user/:userRef/subscriptions/:subscriptionId/regenerate`
   *
   * REFUSED OUTRIGHT ON A STALE PANEL LINK, before any of the ordering below
   * can matter. See the guard in the body: an identity that is not a decimal
   * resolves through the address fallback to somebody else's live account,
   * and step 1 rotates whatever it resolves to — irreversibly.
   *
   * ORDER IS LOAD-BEARING. The panel rotates the short uuid inside step 1, so
   * the moment that call returns, every link we have ever handed this customer
   * — including the `configUrl` in our own row — is dead. The rotation cannot
   * be undone or repeated back to the old value. Therefore the ONLY correct
   * next statement is the one that writes the replacement down; anything else
   * placed in front of it is a window in which a failure leaves the panel
   * rotated and our database still serving the dead link, with the cabinet
   * cheerfully handing it to the customer.
   *
   * That window used to be real: the device wipe ran second and goes through a
   * transport that THROWS on any failure (a 500, a timeout, a restart), so a
   * blip aborted the request before the persist, which used to be the third
   * step — and the new URL, which the revoke response had already handed us,
   * was simply dropped. The fix is the ordering: persist the moment the value
   * is known.
   *
   * Safe because the persisted value is authoritative the instant step 1
   * returns — it is the panel's OWN new `subscriptionUrl`, present and
   * required in the revoke response on both 2.7.4 and 2.8.0
   * (`RevokeUserSubscriptionResponseDto.response.subscriptionUrl`). Nothing
   * later in this method can change it: the device wipe touches HWID bindings,
   * not the subscription link.
   *
   * If the PERSIST itself fails there is no dead-link-free outcome left, so it
   * is reported rather than hidden: the request fails (the customer is never
   * told "regenerated" while we serve a stale link), an ERROR event tells the
   * operator which subscription needs a panel re-sync, and the customer's
   * retry re-rotates and re-persists — a transient database blip self-heals on
   * the next attempt.
   *
   * One window is NOT closable here and is left deliberately: if the revoke
   * call itself times out AFTER the panel processed it, the link is rotated
   * and the reply that carried its replacement never arrived. No ordering
   * fixes that (the panel offers no idempotency key on this action); the
   * customer's retry rotates again and stores the URL it gets back.
   *
   * A SUBSCRIPTION OF TWO PARTS HAS THREE THINGS TO ROTATE, and the customer
   * holds only one of them: the merged link `/sub/m/<token>`. Its token is
   * ours, so the panel's rotation does not touch it — it is replaced in the
   * SAME write that stores the first profile's new URL (step 2), and the old
   * address stops answering whatever happens next. The second profile's own
   * link is rotated after that (step 2b) and its devices are wiped with the
   * first's (step 3), both as secondary steps: a failure there is reported in
   * the answer (`secondPartLinkRotated`, `devicesCleared`) and on the event,
   * and never as a failed regeneration — the first link already works and the
   * old address is already dead. The answer carries the new `mergedLinkToken`
   * on the same condition the subscription payload does.
   */
  @Post(':userRef/subscriptions/:subscriptionId/regenerate')
  @HttpCode(HttpStatus.OK)
  public async regenerateSubscription(
    @Param('userRef') userRef: string,
    @Param('subscriptionId') subscriptionId: string,
  ) {
    const subscription = await this.findOwnedSubscription(userRef, subscriptionId);
    // Same split as `deleteDevice`. It matters most here: the row is read at
    // four points AFTER the panel has already rotated the link — the persist and
    // both link-lost reports among them — and those are exactly the reads that
    // must not be resting on a null check nothing downstream can name.
    if (subscription === null) {
      throw new NotFoundException('No subscription with a Remnawave profile');
    }
    const identity = storedIdentityOf(subscription);
    if (identity === null) {
      throw new NotFoundException('No subscription with a Remnawave profile');
    }

    // ── THE STALE-LINK REFUSAL, IN FRONT OF STEP 1 ─────────────────────────
    //
    // ONE GUARD FOR TWO DESTRUCTIVE CALLS, and it stands HERE because of what
    // step 1 is. `regeneratePanelUserSubscription` names its target through the
    // SAME `panelUserAddress` fallback the delete verbs use — numeric fast path
    // → `remnawavePanelId` → the short uuid recovered from `config_url` →
    // `remnawavePanelUsername` — so a stored identity that is not a decimal
    // resolves to whatever account is LIVE at that address and revokes ITS short
    // uuid. On an unrepaired duplicate pair that is a paying customer: every
    // client link they have ever been handed dies at once, and the panel cannot
    // re-issue the old value. This is the one verb in the system with no way
    // back — a deletion can be re-provisioned and a device slot can be re-bound,
    // a rotated short uuid is simply gone. Step 3's device wipe is destructive
    // on the same address for the same reason, and this throw is what keeps it
    // unreachable; a guard placed anywhere after step 1 would speak too late for
    // both of them. (Both adapter calls refuse such an identity themselves too;
    // this check is what answers reiwa with a coded 409.)
    //
    // WHY REFUSE RATHER THAN PROCEED — a customer-facing product decision, made
    // deliberately. The whole of this work refuses LOUDLY with a named remedy
    // instead of silently doing the wrong thing. The cost of refusing is one
    // more click after the link is repaired. The cost of proceeding is
    // irreversible and is paid by a paying customer who did nothing.
    //
    // SUBSCRIBER WORDING. This endpoint answers reiwa, so the sentence goes to a
    // customer who cannot open the operator panel; naming a screen there would
    // be a dead end rather than a next step. The log line names it instead.
    if (isStalePanelIdentity(identity.remnawaveId)) {
      this.logger.error(
        `regenerateSubscription: refused the link rotation for subscription ${subscription.id} — ` +
          'its stored Remnawave identity is not a 3.x numeric id, so rotating could have killed ' +
          'every working link of somebody else with no way to put the old one back. The automatic ' +
          'link check re-links it if it can prove the owner; otherwise it is listed in ' +
          `${UNLINKED_SUBSCRIPTIONS_PATH}.`,
      );
      throw new ConflictException(staleRegenerateRefusalBody('subscriber'));
    }

    // 1. Rotate the subscription link (revoke old short UUID). Every existing
    //    client link is dead from here on.
    const { subscriptionUrl } =
      await this.remnawaveApiService.regeneratePanelUserSubscription(identity);

    // The merged link's token is replaced with the first link, in the SAME
    // statement (step 2). The address a customer of two parts was handed is
    // `/sub/m/<token>`, and nothing the panel rotates changes that token: left
    // alone, the link they just revoked would go on answering, now with the new
    // servers in it. One write, so there is no moment at which the new first
    // link is stored and the old address still resolves to it — and nothing
    // about the second profile, rotated below and allowed to fail, can keep the
    // old address alive. A row that never had a token gets none here: the sync
    // that links a second profile mints the first one.
    const mergedLinkToken =
      typeof subscription.mergedLinkToken === 'string' ? mintMergedLinkToken() : null;

    // 2. Persist the new URL — FIRST, before anything else that can fail.
    if (subscriptionUrl === null) {
      // The panel rotated the link and did not tell us the replacement. Both
      // target versions declare `subscriptionUrl` required on this response,
      // so this is a contract break, not a normal branch — and it leaves our
      // stored link dead with nothing to put in its place. The old code
      // treated it as "nothing to persist" and returned success.
      //
      // The token still goes: the repair of this state is a panel sync that
      // writes the new link down, and with the old token standing that sync
      // would bring the revoked address back to life.
      if (mergedLinkToken !== null) {
        await this.prismaService.subscription
          .update({ where: { id: subscription.id }, data: { mergedLinkToken } })
          .catch((err: unknown) => {
            this.logger.error(
              `Regenerate: the merged link's token of ${subscription.id} could not be replaced: ` +
                `${err instanceof Error ? err.message : 'Unknown error'}`,
            );
          });
      }
      this.reportRegenerateLinkLost(subscription, 'panel omitted the new subscription URL');
      throw new BadGatewayException(
        'The Remnawave panel rotated the subscription link but did not return the new one',
      );
    }
    try {
      await this.prismaService.subscription.update({
        where: { id: subscription.id },
        data: {
          configUrl: subscriptionUrl,
          ...(mergedLinkToken === null ? {} : { mergedLinkToken }),
        },
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      // The URL goes to the server log ONLY — it is a bearer link, and the
      // event card is delivered to an operator chat. The repair an operator
      // needs is `POST /admin/users/subscriptions/:id/sync`, which re-reads
      // the URL from the panel.
      this.logger.error(
        `Regenerate: panel rotated ${subscription.id} but persisting the new URL failed ` +
          `(${message}); new URL: ${subscriptionUrl}`,
      );
      this.reportRegenerateLinkLost(subscription, `persisting the new URL failed: ${message}`);
      throw err;
    }

    // 2b. The second profile's own link, for a subscription of two parts. The
    //     first link is rotated and stored and the merged address is already
    //     new, so this is a secondary step like the wipe below: a failure is
    //     reported, never thrown.
    const secondRef = secondPanelProfileRef(subscription);
    const secondPartLink =
      secondRef === null ? null : await this.rotateSecondPartLink(subscription.id, secondRef);

    // 3. Wipe every device bound to this profile so freed slots are reusable.
    //    Secondary cleanup: the link is already rotated AND stored, so a
    //    failure here must not be reported as a failed regeneration — that
    //    would push the customer into retrying (and re-rotating) a link that
    //    already works. It is reported as an incomplete wipe instead, and the
    //    leftover devices are now honestly visible in the device list.
    let devicesCleared = true;
    try {
      await this.remnawaveApiService.deleteAllPanelUserDevices(identity);
    } catch (err: unknown) {
      devicesCleared = false;
      const message = err instanceof Error ? err.message : 'Unknown error';
      this.logger.warn(
        `Regenerate: new link persisted for ${subscription.id} but clearing bound devices failed: ${message}`,
      );
    }
    // The merged link bound every device to the second profile as well, and
    // that list is shown nowhere: a slot left there is one nobody can free. So
    // an uncleared second profile is reported as uncleared devices too.
    if (secondRef !== null) {
      try {
        await this.remnawaveApiService.deleteAllPanelUserDevices(secondRef);
      } catch (err: unknown) {
        devicesCleared = false;
        const message = err instanceof Error ? err.message : 'Unknown error';
        this.logger.warn(
          `Regenerate: new link persisted for ${subscription.id} but clearing the devices bound to ` +
            `its second profile ${secondRef} failed: ${message}`,
        );
      }
    }

    const devicesNote = devicesCleared
      ? 'all devices revoked'
      : 'devices NOT cleared — panel refused';
    this.events.info(
      EVENT_TYPES.SUBSCRIPTION_DEVICE_REVOKED,
      'DEVICE',
      `Subscription link regenerated by user (${devicesNote})` +
        (secondPartLink?.rotated === false ? ` — the second part's link was NOT rotated` : ''),
      {
        userId: subscription.userId,
        subscriptionId: subscription.id,
        ...planNamesMetadata([subscription.planSnapshot]),
        remnawaveId: subscription.remnawaveId,
        devicesCleared,
        ...(secondPartLink === null ? {} : { secondPartLinkRotated: secondPartLink.rotated }),
        // The card prints no message; what went wrong with the second part,
        // and what to do about it, is its note.
        ...(secondPartLink?.rotated === false ? { note: secondPartLink.note } : {}),
      },
    );

    // On the payload's own condition: the token is the customer's link only
    // while the second profile has a link of its own to merge.
    const secondConfigUrl =
      secondPartLink?.rotated === true ? secondPartLink.configUrl : subscription.secondConfigUrl;
    return {
      regenerated: true,
      url: subscriptionUrl,
      devicesCleared,
      ...(secondPartLink === null ? {} : { secondPartLinkRotated: secondPartLink.rotated }),
      ...(mergedLinkToken !== null && secondConfigUrl ? { mergedLinkToken } : {}),
    };
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  /**
   * Rotates the link of the SECOND profile of a subscription of two parts and
   * stores the new one.
   *
   * WHY IT IS ROTATED AT ALL, when no customer ever holds this URL: the panel's
   * revoke is what cuts off the configs already imported from the old link, and
   * the second part's servers were in that list. Rotating the first profile
   * alone would leave half of a leaked link working.
   *
   * NEVER THROWS. Everything the regeneration promised is already true when
   * this runs, so each way of failing is an answer:
   *
   *  • The revoke call failed. The second link is as it was (or rotated with
   *    the reply lost, which nothing here can tell apart): its old servers may
   *    still connect, and the customer's next reset rotates it.
   *  • The panel rotated it and returned no URL, or the URL could not be
   *    stored. The saved `secondConfigUrl` is dead, so the merged link answers
   *    with the first part alone until a sync of the subscription writes the
   *    panel's URL back (`SecondProfileSyncService` does on every run).
   *
   * As with the first link, a new URL goes to the server log only: it is a
   * bearer link, and the event card is delivered to an operator chat.
   */
  private async rotateSecondPartLink(
    subscriptionId: string,
    secondRef: string,
  ): Promise<SecondPartLinkRotation> {
    let configUrl: string | null;
    try {
      ({ subscriptionUrl: configUrl } =
        await this.remnawaveApiService.regeneratePanelUserSubscription(secondRef));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      this.logger.warn(
        `Regenerate: the first link of ${subscriptionId} is rotated and stored, but rotating the ` +
          `link of its second profile ${secondRef} failed: ${message}`,
      );
      return {
        rotated: false,
        note:
          'Ссылка второй части тарифа не сброшена: Remnawave не выполнил запрос. Серверы второй ' +
          'части, уже добавленные по старой ссылке, могут продолжать работать — попросите ' +
          'подписчика сбросить ссылку ещё раз.',
      };
    }
    const lostNote =
      'Remnawave сбросил ссылку второй части тарифа, но новая в панели не сохранилась: серверов ' +
      'второй части не будет в списке подписчика до следующей синхронизации подписки. Откройте ' +
      '«Пользователи» → этого пользователя → вкладку «Подписки» и нажмите «Синхронизировать все» ' +
      '(не значок ↻ у подписки: он читает из Remnawave только первый профиль).';
    if (configUrl === null) {
      this.logger.error(
        `Regenerate: the panel rotated the link of the second profile ${secondRef} of ` +
          `${subscriptionId} but did not return the new one; the saved one is dead until a sync`,
      );
      return { rotated: false, note: lostNote };
    }
    try {
      await this.prismaService.subscription.update({
        where: { id: subscriptionId },
        data: { secondConfigUrl: configUrl },
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      this.logger.error(
        `Regenerate: the panel rotated the link of the second profile ${secondRef} of ` +
          `${subscriptionId} but persisting the new URL failed (${message}); new URL: ${configUrl}`,
      );
      return { rotated: false, note: lostNote };
    }
    return { rotated: true, configUrl };
  }

  /**
   * Frees the device's slot on the second profile of a subscription of two
   * parts, after it was removed from the first
   * (`removeDeviceFromSecondPanelProfile` has the why). Best-effort: the device
   * is gone from the list the customer sees, which is what they asked for, so a
   * second profile that did not answer is a log line and not a failed removal.
   */
  private async revokeSecondPartDevice(
    subscription: SecondPanelProfileColumns & { readonly id: string },
    hwid: string,
  ): Promise<void> {
    const failure = await removeDeviceFromSecondPanelProfile(
      this.remnawaveApiService,
      subscription,
      hwid,
    );
    if (failure !== null) {
      this.logger.warn(
        `Device ${hwid} was removed from subscription ${subscription.id} but is still bound to ` +
          `its second profile ${subscription.secondRemnawaveId ?? 'unknown'}: ${failure}`,
      );
    }
  }

  /**
   * Announces the one state this endpoint cannot repair by itself: the panel
   * has rotated the subscription link and our row still holds the dead one.
   *
   * ERROR severity on purpose — every reader of `configUrl` (cabinet "Connect"
   * and "Copy", the bot, any re-send of the link) is now serving a URL that
   * cannot connect, and nothing in the system will notice on its own. The
   * repair is `POST /admin/users/subscriptions/:id/sync`, which re-reads the
   * panel's `subscriptionUrl` and writes it back.
   */
  private reportRegenerateLinkLost(
    subscription: { id: string; userId: string; remnawaveId: string | null; planSnapshot: unknown },
    reason: string,
  ): void {
    this.events.error(
      EVENT_TYPES.SUBSCRIPTION_SYNCED,
      'SUBSCRIPTION',
      `Subscription link regenerated on the panel but NOT stored — the saved link is dead until a panel sync (${reason})`,
      {
        userId: subscription.userId,
        subscriptionId: subscription.id,
        ...planNamesMetadata([subscription.planSnapshot]),
        remnawaveId: subscription.remnawaveId,
        source: 'INTERNAL_USER_REGENERATE',
        repair: 'POST /admin/users/subscriptions/:id/sync',
        reason: 'regenerated_link_lost',
        why:
          'Подписчик сбросил ссылку подписки в кабинете: Remnawave выдал новую, но панель её не ' +
          'сохранила. Пока это не исправлено, кабинет и бот показывают старую ссылку, а она уже не ' +
          'подключается.',
        nextSteps:
          'Откройте «Пользователи» → этого пользователя → вкладку «Подписки» и нажмите у подписки ' +
          'значок ↻ («Синхронизировать»): он перечитает ссылку из Remnawave. После этого подписчику нужно ' +
          'заново добавить ссылку в приложение.',
      },
    );
  }

  /** Emits the user-facing device-revoked event for the notification feed. */
  private async emitDeviceRevoked(
    subscription: { id: string; userId: string; remnawaveId: string | null; planSnapshot: unknown },
    hwid: string,
    remainingDevices: number,
  ): Promise<void> {
    const user = await this.prismaService.user.findUnique({
      where: { id: subscription.userId },
      select: { telegramId: true, username: true, name: true },
    });
    this.events.info(
      EVENT_TYPES.SUBSCRIPTION_DEVICE_REVOKED,
      'DEVICE',
      `Device revoked by user: ${hwid}`,
      {
        userId: subscription.userId,
        telegramId: user?.telegramId ? String(user.telegramId) : null,
        userName: user?.name ?? user?.username ?? subscription.userId,
        username: user?.username ?? null,
        subscriptionId: subscription.id,
        ...planNamesMetadata([subscription.planSnapshot]),
        remnawaveId: subscription.remnawaveId,
        hwid,
        remainingDevices,
      },
    );
  }

  /**
   * Resolves a subscription by id and verifies it belongs to the referenced
   * user. Returns `null` if the user or subscription is missing or not owned.
   */
  private async findOwnedSubscription(userRef: string, subscriptionId: string) {
    const user = await this.prismaService.user.findUnique({
      where: buildUserReferenceWhere(userRef),
      select: { id: true },
    });
    if (user === null) {
      return null;
    }
    const subscription = await this.prismaService.subscription.findFirst({
      where: { id: subscriptionId, userId: user.id },
      select: {
        id: true,
        userId: true,
        remnawaveId: true,
        configUrl: true,
        // Selected because this row is addressed on the panel. A `select` that
        // omits them hands `storedIdentityOf` `undefined` for both, which is
        // indistinguishable from "never recorded" — and on a 3.x panel that is
        // the difference between finding the profile and refusing to name it.
        remnawavePanelId: true,
        remnawavePanelUsername: true,
        planSnapshot: true,
        // A subscription of two parts: its second profile, that profile's own
        // link and the token of the merged one — a device is removed from both
        // profiles and a regeneration rotates all three.
        secondRemnawaveId: true,
        secondConfigUrl: true,
        mergedLinkToken: true,
      },
    });
    return subscription;
  }

  private async findActiveSubscription(userRef: string) {
    // Resolve the reference (reiwa_id CUID or telegramId) to the
    // canonical reiwa_id, then find the active Remnawave-backed sub.
    const user = await this.prismaService.user.findUnique({
      where: buildUserReferenceWhere(userRef),
      select: { id: true },
    });
    if (user === null) {
      return null;
    }
    const subscription = await this.prismaService.subscription.findFirst({
      where: {
        userId: user.id,
        status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.LIMITED] },
        remnawaveId: { not: null },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        userId: true,
        remnawaveId: true,
        configUrl: true,
        remnawavePanelId: true,
        remnawavePanelUsername: true,
        planSnapshot: true,
        // The second profile of a subscription of two parts: a removed device
        // is unbound from it too.
        secondRemnawaveId: true,
      },
    });
    return subscription;
  }
}
