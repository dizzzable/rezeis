import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma, Quest, QuestCompletion, QuestCompletionStatus, QuestType } from '@prisma/client';

import { EmailDeliveryService } from '../../email/services/email-delivery.service';
import { cabinetEmailEnabled } from '../../email/utils/cabinet-email';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  QuestCabinetItem,
  QuestCabinetResponse,
} from '../interfaces/quest-cabinet.interface';
import { LocalizedText } from '../interfaces/quest.interface';
import {
  QuestProgressService,
  readRequiredFriends,
  withinWindow,
} from './quest-progress.service';
import { resolveQuestPartnerConfig } from '../utils/quest-partner-config.util';
import { isRepeatableQuest, readCurrentCycle } from './quest-cycle';

interface CabinetUser {
  readonly points: number;
  readonly telegramId: bigint | null;
  readonly emailVerified: boolean;
  readonly pwaInstalled: boolean;
}

/**
 * Builds the cabinet's quest list for one user — the single source of truth for
 * which quests are shown (the SPA uses the session only for cheap hints). A
 * quest appears when the user can act on it or claim it; it is hidden when the
 * reward was already claimed, the campaign is over/out of budget, the user is
 * outside the audience, or the underlying action is already done with nothing
 * pending (auto-hide).
 */
@Injectable()
export class QuestQueryService {
  public constructor(
    private readonly prismaService: PrismaService,
    private readonly progressService: QuestProgressService,
    @Optional() @Inject(EmailDeliveryService)
    private readonly email?: Pick<EmailDeliveryService, 'getSmtpSettings'>,
  ) {}

  public async listForUser(userId: string): Promise<QuestCabinetResponse> {
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: {
        points: true,
        telegramId: true,
        pwaInstalledAt: true,
        webAccount: { select: { emailVerifiedAt: true } },
      },
    });
    if (user === null) {
      throw new NotFoundException('User not found');
    }
    const cabinetUser: CabinetUser = {
      points: user.points,
      telegramId: user.telegramId,
      emailVerified: user.webAccount?.emailVerifiedAt != null,
      pwaInstalled: user.pwaInstalledAt !== null,
    };

    const quests = await this.prismaService.quest.findMany({
      where: { enabled: true },
      orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
    });
    const completions = await this.prismaService.questCompletion.findMany({
      where: { userId, periodKey: '' },
      select: { questId: true, status: true, progress: true },
    });
    const byQuest = new Map<string, Pick<QuestCompletion, 'status' | 'progress'>>();
    for (const c of completions) byQuest.set(c.questId, { status: c.status, progress: c.progress });

    // Only consult SMTP for an unfinished action. A disabled mailer must
    // never remove an earned reward or prevent verified users from settling.
    let canLinkEmail: boolean | undefined;
    const items: QuestCabinetItem[] = [];
    for (const quest of quests) {
      if (!withinWindow(quest)) continue;
      if (budgetExhausted(quest)) continue;

      // A one-shot quest's one row is the batch read above. A repeatable one
      // shows its CURRENT cycle (`quest-cycle.ts`) — which, once the cooldown
      // after the last claim is over, has no row yet and is offered afresh.
      let completion: Pick<QuestCompletion, 'status' | 'progress'> | null = isRepeatableQuest(quest)
        ? (await readCurrentCycle(this.prismaService, quest, userId)).completion
        : (byQuest.get(quest.id) ?? null);
      // Already rewarded — hide (a repeatable one until its cooldown is over).
      if (completion?.status === QuestCompletionStatus.CLAIMED) continue;

      if (quest.type === QuestType.LINK_EMAIL && !cabinetUser.emailVerified &&
          completion?.status !== QuestCompletionStatus.COMPLETED) {
        canLinkEmail ??= this.email ? await this.email.getSmtpSettings().then(cabinetEmailEnabled, () => false) : false;
        if (!canLinkEmail) continue;
      }

      if (completion === null) {
        if (actionAlreadyDone(quest.type, cabinetUser)) {
          // The customer already did the thing and nothing recorded it — the
          // normal state for a quest an operator created AFTER the fact, and
          // for EVERY account that signed up through Telegram: it is born with
          // its Telegram id, so the «Telegram linked» event that completes
          // LINK_TELEGRAM never fires for it.
          //
          // Settled HERE, for every detected type. Only INSTALL_PWA used to
          // be; the rest waited for the ten-minute reconciler and stayed
          // hidden meanwhile, so a customer who came through the bot saw no
          // «Забрать» at all — and the reconciler's 200-a-pass batches could
          // take hours to reach a new account. Same idempotent call the
          // reconciler makes: it re-checks the window and the audience, and
          // the unique key absorbs a concurrent create.
          await this.progressService.completeForUser(quest, userId);
          const settled = await this.prismaService.questCompletion.findUnique({
            where: { questId_userId_periodKey: { questId: quest.id, userId, periodKey: '' } },
            select: { status: true, progress: true },
          });
          // Still nothing means `completeForUser` refused — out of window or
          // outside the audience. Hiding is then the same answer as before.
          if (settled === null || settled.status === QuestCompletionStatus.CLAIMED) continue;
          completion = settled;
        } else if (!(await this.progressService.isEligible(quest, userId))) {
          continue;
        }
      }

      items.push(toCabinetItem(quest, completion));
    }

    return { pointsBalance: user.points, quests: items };
  }
}

function budgetExhausted(quest: Quest): boolean {
  return quest.maxCompletionsGlobal !== null && quest.issuedCount >= quest.maxCompletionsGlobal;
}

function actionAlreadyDone(type: QuestType, user: CabinetUser): boolean {
  if (type === QuestType.LINK_TELEGRAM) return user.telegramId !== null;
  if (type === QuestType.LINK_EMAIL) return user.emailVerified;
  if (type === QuestType.INSTALL_PWA) return user.pwaInstalled;
  return false;
}

function toCabinetItem(
  quest: Quest,
  completion: Pick<QuestCompletion, 'status' | 'progress'> | null,
): QuestCabinetItem {
  const claimable = completion?.status === QuestCompletionStatus.COMPLETED;
  const base: QuestCabinetItem = {
    id: quest.id,
    type: quest.type,
    title: readLocalized(quest.title),
    description: readLocalized(quest.description),
    iconKind: quest.iconKind,
    iconRef: quest.iconRef,
    rewardType: quest.rewardType,
    rewardAmount: quest.rewardAmount,
    status: claimable ? 'COMPLETED' : 'IN_PROGRESS',
    progress: completion?.progress ?? 0,
    claimable,
  };
  if (quest.type === QuestType.INVITE_FRIENDS) {
    return { ...base, requiredFriends: readRequiredFriends(quest.params) };
  }
  if (quest.type === QuestType.PARTNER_TASK) {
    const partner = resolveQuestPartnerConfig(quest.params);
    if (partner === null) return base;
    // Expose ONLY presentation-safe fields — never the slug, code or secret.
    return {
      ...base,
      partnerMethod: partner.method,
      ...(partner.landingUrl !== null ? { partnerUrl: partner.landingUrl } : {}),
      ...(partner.minDwellSeconds !== null ? { partnerVisitSeconds: partner.minDwellSeconds } : {}),
    };
  }
  return base;
}

function readLocalized(value: Prisma.JsonValue): LocalizedText {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ru: '', en: '' };
  }
  const record = value as Record<string, unknown>;
  return {
    ru: typeof record.ru === 'string' ? record.ru : '',
    en: typeof record.en === 'string' ? record.en : '',
  };
}
