import { BadGatewayException, ConflictException, Logger, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { EVENT_TYPES, SystemEventsService } from '../../../common/services/system-events.service';
import { planNamesMetadata } from '../../../common/utils/plan-snapshot.util';
import { storedIdentityOf, type StoredPanelIdentity } from './panel-user-address';
import { RemnawaveApiService } from './remnawave-api.service';
import { mintMergedLinkToken, secondPanelProfileRef } from './second-panel-profile';
import { isStalePanelIdentity, staleRegenerateRefusalBody, UNLINKED_SUBSCRIPTIONS_PATH } from './stale-panel-link';

/**
 * ROTATING A SUBSCRIPTION'S LINKS — the one implementation.
 *
 * Two callers, one rule: the subscriber's «Сбросить ссылку» in the cabinet
 * (`InternalUserDevicesController.regenerateSubscription`) and the operator's
 * «Перевыпустить ссылку» in the user card
 * (`AdminUserSubscriptionsController.reissueLink`). The rotation is the one
 * verb in the system with no way back — the panel discards the old short uuid
 * and every link already handed out dies — so it is written once:
 *
 *   0. refuse a stored identity that is not a 3.x numeric id (it could name
 *      somebody ELSE's live profile and kill their links);
 *   1. rotate the first profile's link on the panel;
 *   2. store the new URL at once — with, on a subscription of two parts, a new
 *      token of the merged link `/sub/m/<token>` in the SAME write, so the
 *      address the customer held stops answering whatever happens next;
 *   2b. rotate and store the second profile's own link, as a secondary step
 *      whose failure is an answer, never a throw.
 *
 * What each caller does AFTER (the cabinet wipes the devices, the panel
 * audits) stays with the caller. The why of every step, in full, is on
 * `regenerateSubscription`.
 */

/** Who asked: decides the refusal's wording and the operator's notes. */
export type LinkRotationActor = 'subscriber' | 'operator';

/**
 * How rotating the SECOND profile's link of a subscription of two parts went.
 * Never a throw: by then the first link is rotated and stored, so a failure is
 * reported beside the regeneration, not instead of it. `note` is the operator's
 * Russian line for the event card.
 */
export type SecondPartLinkRotation =
  | { readonly rotated: true; readonly configUrl: string }
  | { readonly rotated: false; readonly note: string };

/** The columns a rotation reads; `select` them all, see `ROTATABLE_SUBSCRIPTION_SELECT`. */
export interface RotatableSubscription {
  readonly id: string;
  readonly userId: string;
  readonly remnawaveId: string | null;
  readonly configUrl: string | null;
  readonly remnawavePanelId: number | null;
  readonly remnawavePanelUsername: string | null;
  readonly planSnapshot: unknown;
  readonly secondRemnawaveId: string | null;
  readonly secondConfigUrl: string | null;
  readonly mergedLinkToken: string | null;
}

export const ROTATABLE_SUBSCRIPTION_SELECT = {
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
  // A subscription of two parts: its second profile, that profile's own link
  // and the token of the merged one — a rotation rotates all three.
  secondRemnawaveId: true,
  secondConfigUrl: true,
  mergedLinkToken: true,
} as const;

export interface LinkRotationDeps {
  readonly prisma: PrismaService;
  readonly remnawave: Pick<RemnawaveApiService, 'regeneratePanelUserSubscription'>;
  readonly events: SystemEventsService;
  readonly logger: Pick<Logger, 'error' | 'warn'>;
}

export interface LinkRotationResult {
  readonly identity: StoredPanelIdentity;
  readonly subscriptionUrl: string;
  /** The merged link's new token, or `null` on a row that never had one. */
  readonly mergedLinkToken: string | null;
  /** The second profile's reference, or `null` on a subscription of one part. */
  readonly secondRef: string | null;
  /** `null` on a subscription of one part. */
  readonly secondPartLink: SecondPartLinkRotation | null;
}

export async function rotateSubscriptionLinks(
  deps: LinkRotationDeps,
  subscription: RotatableSubscription,
  actor: LinkRotationActor,
): Promise<LinkRotationResult> {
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
  // The operator's «Перевыпустить ссылку» gets the operator's wording
  // (`staleRegenerateRefusalBody('operator')`), which names the screen.
  if (isStalePanelIdentity(identity.remnawaveId)) {
    deps.logger.error(
      `regenerateSubscription: refused the link rotation for subscription ${subscription.id} — ` +
        'its stored Remnawave identity is not a 3.x numeric id, so rotating could have killed ' +
        'every working link of somebody else with no way to put the old one back. The automatic ' +
        'link check re-links it if it can prove the owner; otherwise it is listed in ' +
        `${UNLINKED_SUBSCRIPTIONS_PATH}.`,
    );
    throw new ConflictException(staleRegenerateRefusalBody(actor));
  }

  // 1. Rotate the subscription link (revoke old short UUID). Every existing
  //    client link is dead from here on.
  const { subscriptionUrl } =
    await deps.remnawave.regeneratePanelUserSubscription(identity);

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
      await deps.prisma.subscription
        .update({ where: { id: subscription.id }, data: { mergedLinkToken } })
        .catch((err: unknown) => {
          deps.logger.error(
            `Regenerate: the merged link's token of ${subscription.id} could not be replaced: ` +
              `${err instanceof Error ? err.message : 'Unknown error'}`,
          );
        });
    }
    reportRegenerateLinkLost(deps.events, subscription, actor, 'panel omitted the new subscription URL');
    throw new BadGatewayException(
      'The Remnawave panel rotated the subscription link but did not return the new one',
    );
  }
  try {
    await deps.prisma.subscription.update({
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
    deps.logger.error(
      `Regenerate: panel rotated ${subscription.id} but persisting the new URL failed ` +
        `(${message}); new URL: ${subscriptionUrl}`,
    );
    reportRegenerateLinkLost(deps.events, subscription, actor, `persisting the new URL failed: ${message}`);
    throw err;
  }

  // 2b. The second profile's own link, for a subscription of two parts. The
  //     first link is rotated and stored and the merged address is already
  //     new, so this is a secondary step like the wipe below: a failure is
  //     reported, never thrown.
  const secondRef = secondPanelProfileRef(subscription);
  const secondPartLink =
    secondRef === null ? null : await rotateSecondPartLink(deps, subscription.id, secondRef, actor);

  return { identity, subscriptionUrl, mergedLinkToken, secondRef, secondPartLink };
}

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
async function rotateSecondPartLink(
  deps: LinkRotationDeps,
  subscriptionId: string,
  secondRef: string,
  actor: LinkRotationActor,
): Promise<SecondPartLinkRotation> {
  let configUrl: string | null;
  try {
    ({ subscriptionUrl: configUrl } =
      await deps.remnawave.regeneratePanelUserSubscription(secondRef));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    deps.logger.warn(
      `Regenerate: the first link of ${subscriptionId} is rotated and stored, but rotating the ` +
        `link of its second profile ${secondRef} failed: ${message}`,
    );
    return {
      rotated: false,
      note:
        'Ссылка второй части тарифа не сброшена: Remnawave не выполнил запрос. Серверы второй ' +
        'части, уже добавленные по старой ссылке, могут продолжать работать — ' +
        (actor === 'operator'
          ? 'нажмите «Перевыпустить ссылку» ещё раз.'
          : 'попросите подписчика сбросить ссылку ещё раз.'),
    };
  }
  const lostNote =
    'Remnawave сбросил ссылку второй части тарифа, но новая в панели не сохранилась: серверов ' +
    'второй части не будет в списке подписчика до следующей синхронизации подписки. Откройте ' +
    '«Пользователи» → этого пользователя → вкладку «Подписки» и нажмите «Синхронизировать все» ' +
    '(не значок ↻ у подписки: он читает из Remnawave только первый профиль).';
  if (configUrl === null) {
    deps.logger.error(
      `Regenerate: the panel rotated the link of the second profile ${secondRef} of ` +
        `${subscriptionId} but did not return the new one; the saved one is dead until a sync`,
    );
    return { rotated: false, note: lostNote };
  }
  try {
    await deps.prisma.subscription.update({
      where: { id: subscriptionId },
      data: { secondConfigUrl: configUrl },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    deps.logger.error(
      `Regenerate: the panel rotated the link of the second profile ${secondRef} of ` +
        `${subscriptionId} but persisting the new URL failed (${message}); new URL: ${configUrl}`,
    );
    return { rotated: false, note: lostNote };
  }
  return { rotated: true, configUrl };
}

/**
 * Announces the one state a rotation cannot repair by itself: the panel
 * has rotated the subscription link and our row still holds the dead one.
 *
 * ERROR severity on purpose — every reader of `configUrl` (cabinet "Connect"
 * and "Copy", the bot, any re-send of the link) is now serving a URL that
 * cannot connect, and nothing in the system will notice on its own. The
 * repair is `POST /admin/users/subscriptions/:id/sync`, which re-reads the
 * panel's `subscriptionUrl` and writes it back.
 */
function reportRegenerateLinkLost(
  events: SystemEventsService,
  subscription: Pick<RotatableSubscription, 'id' | 'userId' | 'remnawaveId' | 'planSnapshot'>,
  actor: LinkRotationActor,
  reason: string,
): void {
  events.error(
    EVENT_TYPES.SUBSCRIPTION_SYNCED,
    'SUBSCRIPTION',
    `Subscription link regenerated on the panel but NOT stored — the saved link is dead until a panel sync (${reason})`,
    {
      userId: subscription.userId,
      subscriptionId: subscription.id,
      ...planNamesMetadata([subscription.planSnapshot]),
      remnawaveId: subscription.remnawaveId,
      source: actor === 'operator' ? 'ADMIN_USER_REISSUE' : 'INTERNAL_USER_REGENERATE',
      repair: 'POST /admin/users/subscriptions/:id/sync',
      reason: 'regenerated_link_lost',
      why:
        (actor === 'operator'
          ? 'Оператор перевыпустил ссылку подписки в карточке пользователя'
          : 'Подписчик сбросил ссылку подписки в кабинете') +
        ': Remnawave выдал новую, но панель её не ' +
        'сохранила. Пока это не исправлено, кабинет и бот показывают старую ссылку, а она уже не ' +
        'подключается.',
      nextSteps:
        'Откройте «Пользователи» → этого пользователя → вкладку «Подписки» и нажмите у подписки ' +
        'значок ↻ («Синхронизировать»): он перечитает ссылку из Remnawave. После этого подписчику нужно ' +
        'заново добавить ссылку в приложение.',
    },
  );
}
