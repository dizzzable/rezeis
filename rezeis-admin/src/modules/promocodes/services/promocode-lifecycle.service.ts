import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PromocodeAvailability, PromocodeRewardType } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { SystemEventsService, EVENT_TYPES } from '../../../common/services/system-events.service';
import { ProfileSyncQueueService } from '../../profile-sync/profile-sync-queue.service';
import { CreatePromocodeDto } from '../dto/create-promocode.dto';
import { UpdatePromocodeDto } from '../dto/update-promocode.dto';
import {
  PromocodeActivationErrorCode,
  PromocodeActivationInterface,
  PromocodeActivationResultInterface,
  PromocodeInterface,
} from '../interfaces/promocode.interface';
import {
  buildActionPayload,
  resolvePromocodeActions,
} from '../utils/promocode-action-input.util';
import { isValidCode, normalizeCode } from '../utils/code-normalizer.util';
import {
  PROMOCODE_INCLUDE_ACTIVATIONS_COUNT,
  mapPromocode,
  mapPromocodeActivation,
} from '../utils/promocode-mappers.util';
import { isPromocodeDepleted, isPromocodeExpired } from '../utils/promocode-state.util';
import { PromocodeRewardsService } from './promocode-rewards.service';
import {
  PromocodeValidationResultInterface,
  PromocodeValidationService,
} from './promocode-validation.service';

interface ActivatePromocodeInput {
  readonly rawCode: string;
  readonly userId: string;
  readonly userTelegramId: bigint | null;
  readonly targetSubscriptionId: string | null;
}

class PromocodeRevalidationError extends Error {
  public constructor(
    public readonly errorCode: PromocodeActivationErrorCode,
    public readonly messageKey: string,
  ) {
    super(errorCode);
  }
}

/**
 * Donor: `src/services/promocode_lifecycle.py`.
 *
 * Owns the CRUD surface plus the orchestrated `activate(...)` step that
 * combines validation, the activation row, and the reward application
 * inside a single Prisma transaction. Failures roll back the entire step so
 * the user never ends up with a half-applied promocode.
 */
@Injectable()
export class PromocodeLifecycleService {
  public constructor(
    private readonly prismaService: PrismaService,
    private readonly validationService: PromocodeValidationService,
    private readonly rewardsService: PromocodeRewardsService,
    private readonly events: SystemEventsService,
    private readonly profileSyncQueue: ProfileSyncQueueService,
  ) {}

  public async list(): Promise<readonly PromocodeInterface[]> {
    const records = await this.prismaService.promocode.findMany({
      where: { archivedAt: null, ownerUserId: null },
      include: PROMOCODE_INCLUDE_ACTIVATIONS_COUNT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return records.map(mapPromocode);
  }

  public async getById(promocodeId: string): Promise<PromocodeInterface> {
    const record = await this.prismaService.promocode.findFirst({
      where: { id: promocodeId, archivedAt: null, ownerUserId: null },
      include: PROMOCODE_INCLUDE_ACTIVATIONS_COUNT,
    });
    if (record === null) {
      throw new NotFoundException('Promocode not found');
    }
    return mapPromocode(record);
  }

  public async getByCode(code: string, userId?: string): Promise<PromocodeInterface | null> {
    const normalizedCode = normalizeCode(code);
    if (normalizedCode.length === 0) {
      return null;
    }
    const record = await this.prismaService.promocode.findFirst({
      where: { code: normalizedCode, archivedAt: null },
      include: PROMOCODE_INCLUDE_ACTIVATIONS_COUNT,
    });
    if (record?.ownerUserId != null && record.ownerUserId !== userId) return null;
    return record === null ? null : mapPromocode(record);
  }

  public async create(
    dto: CreatePromocodeDto,
    /** The operator who created it, for the card. `null` from imports and scripts. */
    adminId?: string | null,
  ): Promise<PromocodeInterface> {
    const normalizedCode = normalizeCode(dto.code);
    if (!isValidCode(normalizedCode)) {
      throw new BadRequestException('Promocode code is invalid');
    }
    // «Кому доступен: только из списка» with an empty list is a code nobody can
    // redeem — `PromocodeValidationService` refuses every caller because
    // `[].some(...)` is false. The panel offered the choice and had no field to
    // fill, so the operator created a dead campaign and could not tell.
    assertAllowedTelegramIdsPresent(dto.availability, dto.allowedTelegramIds ?? []);

    // ── ONE SOURCE FOR WHAT THE CODE DOES ────────────────────────────────
    //
    // A request may send `actions`, or the legacy `rewardType`/`reward`/`plan`,
    // or both — an older panel sends only the second, and the second is what
    // every donor import writes. Resolving to a single list here means the rest
    // of this method has one thing to write, and the legacy columns are then
    // filled FROM that list rather than beside it, so the two cannot disagree.
    const actions = resolvePromocodeActions(dto);
    const primary = actions[0];
    this.assertPlanSnapshotConsistency(primary.type, primary.plan ?? null);

    try {
      const record = await this.prismaService.promocode.create({
        data: {
          code: normalizedCode,
          isActive: dto.isActive ?? true,
          availability: dto.availability,
          // Mirrors of the FIRST action, kept so an older cabinet and every
          // existing report keep reading something true.
          rewardType: primary.type,
          reward: primary.value ?? null,
          plan:
            primary.plan === null || primary.plan === undefined
              ? Prisma.JsonNull
              : (primary.plan as unknown as Prisma.InputJsonValue),
          actions: {
            create: actions.map((action) => ({
              type: action.type,
              value: action.value ?? null,
              payload: buildActionPayload(action),
            })),
          },
          lifetime: dto.lifetime ?? null,
          expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
          maxActivations: dto.maxActivations ?? null,
          allowedTelegramIds: (dto.allowedTelegramIds ?? []).map((value) => BigInt(value)),
          allowedPlanIds: dto.allowedPlanIds ?? [],
        },
        include: PROMOCODE_INCLUDE_ACTIVATIONS_COUNT,
      });
      // ── «ПРОМОКОД СОЗДАН» — the card that was registered and never sent ──
      //
      // `promocode.created` had an emoji, a title, a line in the outbound
      // webhook list and a tick-box in «Доставка в Telegram», and nothing in
      // the panel raised it. An operator could tick it, create a code, and
      // conclude the panel was broken.
      //
      // Raised AFTER the row exists, so a card can never announce a code that
      // a unique-constraint collision rolled back, and it carries the two
      // numbers the card is about — the limit and the expiry — because a
      // campaign nobody can spend is the thing worth seeing early.
      this.events.emit({
        type: EVENT_TYPES.PROMOCODE_CREATED,
        category: 'PROMOCODE',
        severity: 'INFO',
        message: `Promocode ${record.code} created`,
        adminId: adminId ?? null,
        metadata: {
          promocodeId: record.id,
          code: record.code,
          rewardType: record.rewardType,
          maxActivations: record.maxActivations,
          activationsCount: 0,
          source: 'ADMIN_PANEL',
        },
      });
      return mapPromocode(record);
    } catch (err: unknown) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException(`Promocode '${normalizedCode}' already exists`);
      }
      throw err;
    }
  }

  public async update(promocodeId: string, dto: UpdatePromocodeDto): Promise<PromocodeInterface> {
    const existing = await this.prismaService.promocode.findFirst({
      where: { id: promocodeId, archivedAt: null },
    });
    if (existing === null || existing.ownerUserId != null) {
      throw new NotFoundException('Promocode not found');
    }

    // The same invariant `create` holds, on the state the PATCH would LEAVE
    // behind — so a code cannot be moved to ALLOWED with no list, nor have its
    // list emptied while it stays ALLOWED. A patch that touches neither field
    // is not judged: a legacy row that is already broken must stay editable
    // (an operator toggling it off is how it gets noticed).
    if (dto.availability !== undefined || dto.allowedTelegramIds !== undefined) {
      assertAllowedTelegramIdsPresent(
        dto.availability ?? existing.availability,
        dto.allowedTelegramIds ?? existing.allowedTelegramIds.map((value) => value.toString()),
      );
    }

    if (dto.rewardType !== undefined || dto.plan !== undefined) {
      this.assertPlanSnapshotConsistency(
        dto.rewardType ?? existing.rewardType,
        dto.plan !== undefined ? dto.plan : existing.plan,
      );
    }

    const updateData: Prisma.PromocodeUpdateInput = {};
    if (dto.isActive !== undefined) updateData.isActive = dto.isActive;
    if (dto.availability !== undefined) updateData.availability = dto.availability;
    if (dto.rewardType !== undefined) updateData.rewardType = dto.rewardType;
    if (dto.reward !== undefined) updateData.reward = dto.reward;
    if (dto.plan !== undefined) {
      updateData.plan =
        dto.plan === null ? Prisma.JsonNull : (dto.plan as unknown as Prisma.InputJsonValue);
    }
    if (dto.lifetime !== undefined) updateData.lifetime = dto.lifetime;
    if (dto.expiresAt !== undefined) {
      updateData.expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    }
    if (dto.maxActivations !== undefined) updateData.maxActivations = dto.maxActivations;
    if (dto.allowedTelegramIds !== undefined) {
      updateData.allowedTelegramIds = dto.allowedTelegramIds.map((value) => BigInt(value));
    }
    if (dto.allowedPlanIds !== undefined) {
      updateData.allowedPlanIds = dto.allowedPlanIds;
    }

    // ── THE ACTION LIST IS REPLACED WHOLE, OR LEFT ALONE ──────────────────
    //
    // A PATCH that omits `actions` must not silently drop them — an older panel
    // sends only the legacy fields and would otherwise wipe the list every time
    // an operator toggled "active". So the list is rewritten only when the
    // request actually carries one, and then it is rewritten ENTIRELY: a
    // partial merge would need per-action identity that nothing in the form
    // gives it, and "remove this action" has to be expressible.
    //
    // The legacy mirrors move with it, so they never describe an action that
    // is no longer there.
    // A legacy PATCH that moves `rewardType` / `reward` / `plan` rewrites the
    // list too. Without this the mirror and the list drift apart — the mirror
    // says TRAFFIC while the only action row still says DURATION — and the code
    // then does one thing while every report claims another. It also broke the
    // migration's own backfill on a replay, because the deterministic id it
    // writes is keyed on the promocode and the row it collided with had a
    // different type.
    const legacyRewardTouched =
      dto.rewardType !== undefined || dto.reward !== undefined || dto.plan !== undefined;
    //
    // But a legacy PATCH must not DELETE the other actions either. An older
    // panel's edit form always sends `rewardType` + `reward`, so rebuilding the
    // whole list from them would silently halve a two-action offer every time
    // somebody saved it. So the legacy fields rewrite only the FIRST action —
    // the one they mirror — and the rest are carried through untouched.
    const existingActions = mapPromocode(existing).actions;
    const nextActions =
      dto.actions !== undefined
        ? resolvePromocodeActions(dto)
        : legacyRewardTouched
          ? resolvePromocodeActions({
              actions: [
                {
                  type: dto.rewardType ?? existingActions[0].type,
                  value: dto.reward !== undefined ? dto.reward : existingActions[0].value,
                  plan: (dto.plan !== undefined
                    ? dto.plan
                    : existingActions[0].plan) as never,
                  discountAllowedPlanIds: [...existingActions[0].discountAllowedPlanIds],
                  discountValidForDays: existingActions[0].discountValidForDays,
                },
                ...existingActions.slice(1).map((action) => ({
                  type: action.type,
                  value: action.value,
                  plan: action.plan as never,
                  discountAllowedPlanIds: [...action.discountAllowedPlanIds],
                  discountValidForDays: action.discountValidForDays,
                })),
              ],
            })
          : null;
    if (nextActions !== null) {
      const primary = nextActions[0];
      // The SAME check `create` makes. Without it a PATCH could store
      // `rewardType: SUBSCRIPTION` with `plan: JsonNull` — wiping the snapshot
      // of a live promocode and leaving every later activation to fail on
      // "requires a plan snapshot", with a 200 on the way out.
      this.assertPlanSnapshotConsistency(primary.type, primary.plan ?? null);
      updateData.rewardType = primary.type;
      updateData.reward = primary.value ?? null;
      updateData.plan =
        primary.plan === null || primary.plan === undefined
          ? Prisma.JsonNull
          : (primary.plan as unknown as Prisma.InputJsonValue);
      updateData.actions = {
        deleteMany: {},
        create: nextActions.map((action) => ({
          type: action.type,
          value: action.value ?? null,
          payload: buildActionPayload(action),
        })),
      };
    }

    try {
      const updated = await this.prismaService.promocode.update({
        where: { id: promocodeId, archivedAt: null },
        data: updateData,
        include: PROMOCODE_INCLUDE_ACTIVATIONS_COUNT,
      });
      return mapPromocode(updated);
    } catch (err: unknown) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
        throw new NotFoundException('Promocode not found');
      }
      throw err;
    }
  }

  public async delete(promocodeId: string): Promise<void> {
    try {
      const archived = await this.prismaService.promocode.update({
        where: { id: promocodeId, archivedAt: null, ownerUserId: null },
        data: { isActive: false, archivedAt: new Date() },
        select: { id: true, code: true, _count: { select: { activations: true } } },
      });
      this.events.info(
        EVENT_TYPES.PROMOCODE_ARCHIVED,
        'PROMOCODE',
        `Promocode ${archived.code} archived`,
        {
          promocodeId: archived.id,
          code: archived.code,
          activationsCount: archived._count.activations,
        },
      );
    } catch (err: unknown) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
        const existing = await this.prismaService.promocode.findUnique({
          where: { id: promocodeId, ownerUserId: null },
          select: { archivedAt: true },
        });
        if (existing?.archivedAt) return;
        throw new NotFoundException('Promocode not found');
      }
      throw err;
    }
  }

  /**
   * Generates a random unique promocode code that doesn't collide with
   * existing codes in the database. Donor parity: altshop
   * `PromocodeDto.generate_code()` button in the Telegram configurator.
   */
  public async generateUniqueCode(): Promise<{ readonly code: string }> {
    const maxAttempts = 10;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const code = generateRandomCode();
      const existing = await this.prismaService.promocode.findUnique({
        where: { code },
        select: { id: true },
      });
      if (existing === null) {
        return { code };
      }
    }
    throw new BadRequestException('Failed to generate a unique code after multiple attempts');
  }

  public async listUserActivations(input: {
    readonly userId: string;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{
    readonly entries: readonly PromocodeActivationInterface[];
    readonly total: number;
  }> {
    return this.listActivations(input);
  }

  /**
   * Redemptions narrowed by customer, by code, or by both.
   *
   * One query for both shapes: the page asks "what has this customer redeemed"
   * from the user card and "who redeemed this code" from the code's drawer, and
   * a second copy of this `where` would be a second answer to drift from.
   */
  public async listActivations(input: {
    readonly userId?: string;
    readonly promocodeId?: string;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{
    readonly entries: readonly PromocodeActivationInterface[];
    readonly total: number;
  }> {
    const where = {
      ...(input.userId === undefined ? {} : { userId: input.userId }),
      ...(input.promocodeId === undefined ? {} : { promocodeId: input.promocodeId }),
    };
    const [total, records] = await Promise.all([
      this.prismaService.promocodeActivation.count({ where }),
      this.prismaService.promocodeActivation.findMany({
        where,
        orderBy: [{ activatedAt: 'desc' }, { id: 'desc' }],
        skip: input.offset,
        take: input.limit,
        include: {
          promocode: { select: { expiresAt: true, isActive: true } },
          // The drawer names WHO redeemed the code; a bare `userId` would make
          // the operator look the customer up by hand for every row.
          user: { select: { telegramId: true, username: true, name: true } },
        },
      }),
    ]);
    return { entries: records.map(mapPromocodeActivation), total };
  }

  /**
   * Returns the quota as it stood under the lock — the activations already
   * recorded and the ceiling — so the caller can tell whether ITS activation
   * is the one that exhausts the code without a second, racy count.
   */
  private async assertActivatableUnderLock(
    transactionClient: Prisma.TransactionClient,
    promocode: PromocodeInterface,
    userId: string,
  ): Promise<{ readonly activations: number; readonly maxActivations: number | null }> {
    const locked = await transactionClient.$queryRaw<Array<{ readonly id: string }>>(
      Prisma.sql`SELECT "id" FROM "promocodes" WHERE "id" = ${promocode.id} FOR UPDATE`,
    );
    if (locked.length === 0) {
      throw new PromocodeRevalidationError('NOT_FOUND', 'ntf-promocode-not-found');
    }

    const current = await transactionClient.promocode.findUnique({
      where: { id: promocode.id },
      select: {
        isActive: true,
        ownerUserId: true,
        archivedAt: true,
        createdAt: true,
        updatedAt: true,
        lifetime: true,
        expiresAt: true,
        maxActivations: true,
      },
    });
    if (current === null || (current.ownerUserId != null && current.ownerUserId !== userId)) {
      throw new PromocodeRevalidationError('NOT_FOUND', 'ntf-promocode-not-found');
    }
    if (current.archivedAt !== null || !current.isActive) {
      throw new PromocodeRevalidationError('INACTIVE', 'ntf-promocode-inactive');
    }
    if (current.updatedAt.toISOString() !== promocode.updatedAt) {
      throw new PromocodeRevalidationError('NOT_AVAILABLE_FOR_USER', 'ntf-promocode-not-available');
    }
    if (isPromocodeExpired(current)) {
      throw new PromocodeRevalidationError('EXPIRED', 'ntf-promocode-expired');
    }

    const activations = await transactionClient.promocodeActivation.count({
      where: { promocodeId: promocode.id },
    });
    if (isPromocodeDepleted(activations, current.maxActivations)) {
      throw new PromocodeRevalidationError('DEPLETED', 'ntf-promocode-depleted');
    }
    return { activations, maxActivations: current.maxActivations };
  }

  /**
   * Atomically validates and activates a promocode.
   *
   * Donor parity: the activation row is inserted first so the
   * `(promocodeId, userId)` uniqueness constraint protects against the
   * concurrent double-activation race; if reward application fails the
   * transaction rolls the row back together with the reward effect.
   */
  public async activate(
    input: ActivatePromocodeInput,
  ): Promise<PromocodeActivationResultInterface> {
    const userContext = await this.validationService.resolveActivationContext(input.userId);
    const validation = await this.validationService.validate(input.rawCode, {
      userId: input.userId,
      userTelegramId: input.userTelegramId,
      hasActiveSubscriptions: userContext.hasActiveSubscriptions,
      isInvitedUser: userContext.isInvitedUser,
    });
    if (!validation.success) {
      return rejectFromValidation(validation);
    }

    const promocode = validation.promocode;
    const targetResolution = await this.validationService.resolveTargetSubscription({
      userId: input.userId,
      targetSubscriptionId: input.targetSubscriptionId,
      promocode,
    });
    if (targetResolution.errorCode !== null) {
      return reject(targetResolution.errorCode, 'ntf-promocode-not-available', promocode);
    }

    const rewardValue = this.rewardsService.resolveActivationRewardValue(promocode);
    // A SUBSCRIPTION action enters the subscription it creates into the term
    // model with the stage switches — read here, BEFORE the transaction opens
    // (review R2b-07): read inside it, a cold settings cache takes a second
    // pool connection while this one is held.
    const termFlags = promocode.actions.some((action) => action.type === PromocodeRewardType.SUBSCRIPTION)
      ? await this.rewardsService.readTermFlags()
      : undefined;
    try {
      const completed = await this.prismaService.$transaction(async (transactionClient) => {
        const quota = await this.assertActivatableUnderLock(transactionClient, promocode, input.userId);
        const activation = await transactionClient.promocodeActivation.create({
          data: {
            promocodeId: promocode.id,
            userId: input.userId,
            promocodeCode: promocode.code,
            rewardType: promocode.rewardType,
            rewardValue,
            targetSubscriptionId: targetResolution.subscriptionId,
          },
        });
        // ── EVERY ACTION, OR NONE ─────────────────────────────────────────
        //
        // A promocode may carry several actions ("-10% on the next purchase AND
        // +7 days"), applied in the order the mapper resolved — SUBSCRIPTION
        // first, because it replaces the subscription the others would mutate.
        //
        // A soft failure anywhere throws, which rolls the whole activation back
        // including the row created above. That is deliberate: the user gets
        // ONE activation of a code, so half an offer would consume it and leave
        // no way to try again.
        let firstEffect: { rewardValue: number; syncJobId?: string } | null = null;
        let syncJobId: string | undefined;
        // Moves when a SUBSCRIPTION action creates one. Every later action has
        // to land on THAT subscription — passing the pre-transaction target
        // meant a code granting a subscription and extra days failed on the
        // days, and rolled the new subscription back with it.
        let effectiveTargetId = targetResolution.subscriptionId;
        for (const action of promocode.actions) {
          const application = await this.rewardsService.applyAction({
            transactionClient,
            promocode,
            userId: input.userId,
            targetSubscriptionId: effectiveTargetId,
            action,
            termFlags,
          });
          effectiveTargetId = application.createdSubscriptionId ?? effectiveTargetId;
          if (!application.applied) {
            throw new RewardNotAppliedError();
          }
          await transactionClient.promocodeActivationEffect.create({
            data: {
              activationId: activation.id,
              type: action.type,
              appliedValue: application.rewardValue,
            },
          });
          firstEffect ??= application;
          // ONE sync for the whole activation. Days, traffic and devices all
          // change the same subscription, so a job per action would push the
          // same profile to Remnawave three times.
          syncJobId ??= application.syncJobId;
        }
        const activationsCount = quota.activations + 1;
        return {
          activation,
          rewardValue: firstEffect?.rewardValue ?? 0,
          syncJobId,
          activationsCount,
          maxActivations: quota.maxActivations,
          depleted: isPromocodeDepleted(activationsCount, quota.maxActivations),
        };
      });
      // Push the Remnawave sync to BullMQ immediately (the job row was
      // created inside the transaction above). Best-effort: if enqueue fails
      // the profile-sync sweep still recovers the PENDING row within 5 min,
      // so the reward is never silently lost — it just syncs a bit later.
      if (completed.syncJobId) {
        try {
          await this.profileSyncQueue.enqueue(completed.syncJobId);
        } catch (enqueueErr: unknown) {
          const message = enqueueErr instanceof Error ? enqueueErr.message : 'Unknown error';
          this.events.error(
            EVENT_TYPES.PROMOCODE_ACTIVATED,
            'PROMOCODE',
            `Promocode ${promocode.code} reward synced with delay (enqueue failed: ${message})`,
            {
              userId: input.userId,
              promocodeId: promocode.id,
              code: promocode.code,
              reason: 'sync_enqueue_failed',
              why:
                `Промокод ${promocode.code} активирован и награда записана, но задачу, которая переносит ` +
                'её в Remnawave, не удалось поставить в очередь. Панель подберёт её сама в течение 5 минут: ' +
                'награда не потеряется, просто придёт в Remnawave позже.',
              nextSteps:
                'Обычно делать ничего не нужно. Если такие карточки идут одна за другой, проверьте Redis: ' +
                'без него в очередь не ставится ничего. Если и через 10 минут награды в Remnawave нет, ' +
                'откройте «Пользователи» → этого пользователя → вкладку «Подписки» и нажмите «Синхронизировать все» ' +
                '(не значок ↻ у подписки: тот забирает данные из Remnawave, а не отправляет).',
            },
          );
        }
      }
      // Emit promocode activated event
      this.events.info(
        EVENT_TYPES.PROMOCODE_ACTIVATED,
        'PROMOCODE',
        `Promocode ${promocode.code} activated`,
        {
          userId: input.userId,
          promocodeId: promocode.id,
          code: promocode.code,
          rewardType: promocode.rewardType,
          rewardValue: completed.rewardValue,
        },
      );
      // ── «ПРОМОКОД ИСЧЕРПАН» — raised at the crossing, once ───────────────
      //
      // The quota is read under the row lock `assertActivatableUnderLock`
      // takes (`SELECT … FOR UPDATE`), so two people redeeming the last two
      // uses at the same moment are serialised by Postgres and exactly one of
      // them sees the count cross the limit. Deriving it from a count taken
      // after the commit would have given both of them the same answer, or
      // neither.
      //
      // Unlimited codes (`maxActivations` null or 0) never deplete, which is
      // `isPromocodeDepleted`'s own rule — the one this reuses rather than
      // restates.
      if (completed.depleted) {
        this.events.info(
          EVENT_TYPES.PROMOCODE_DEPLETED,
          'PROMOCODE',
          `Promocode ${promocode.code} is depleted`,
          {
            userId: input.userId,
            promocodeId: promocode.id,
            code: promocode.code,
            activationsCount: completed.activationsCount,
            maxActivations: completed.maxActivations,
          },
        );
      }
      return {
        step: 'ACTIVATED',
        messageKey: this.rewardsService.getSuccessMessageKey(promocode.rewardType),
        errorCode: null,
        promocode,
        reward: { type: promocode.rewardType, value: completed.rewardValue },
        availableSubscriptionIds: [],
        activation: mapPromocodeActivation(completed.activation),
      };
    } catch (err: unknown) {
      if (err instanceof PromocodeRevalidationError) {
        return reject(err.errorCode, err.messageKey, promocode);
      }
      if (err instanceof RewardNotAppliedError) {
        return reject('REWARD_NOT_APPLICABLE', 'ntf-promocode-reward-failed', promocode);
      }
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // Race: another process activated the same promo for the same user.
        return reject('ALREADY_ACTIVATED', 'ntf-promocode-already-activated', promocode);
      }
      throw err;
    }
  }

  private assertPlanSnapshotConsistency(rewardType: string, plan: unknown): void {
    if (rewardType !== 'SUBSCRIPTION') {
      return;
    }
    if (plan === null || plan === undefined) {
      throw new BadRequestException('SUBSCRIPTION promocodes require a plan snapshot');
    }
    if (typeof plan !== 'object' || Array.isArray(plan)) {
      throw new BadRequestException('Plan snapshot must be a JSON object');
    }
    const candidate = plan as Record<string, unknown>;
    if (typeof candidate.id !== 'string' || candidate.id.length === 0) {
      throw new BadRequestException('Plan snapshot must include a non-empty id');
    }
  }
}

class RewardNotAppliedError extends Error {
  public constructor() {
    super('promocode reward not applied');
    this.name = 'RewardNotAppliedError';
  }
}

/**
 * «Доступен: только из списка» is only meaningful with a list.
 *
 * `PromocodeAvailability.ALLOWED` gates activation on
 * `record.allowedTelegramIds.some(...)` (`promocode-validation.service.ts`), and
 * `[].some(...)` is `false` — so an ALLOWED code with no ids refuses EVERY
 * customer, including the operator who just created it. The panel's form
 * offered the choice with no field to fill, so this was reachable by anyone
 * picking the option; the refusal belongs where the row is written, not only in
 * the form, because the API is reachable without the form.
 */
function assertAllowedTelegramIdsPresent(
  availability: PromocodeAvailability,
  allowedTelegramIds: readonly (string | bigint)[],
): void {
  if (availability !== PromocodeAvailability.ALLOWED) {
    return;
  }
  if (allowedTelegramIds.length > 0) {
    return;
  }
  throw new BadRequestException(
    'An ALLOWED promocode needs at least one allowed Telegram id, otherwise nobody can redeem it',
  );
}

function rejectFromValidation(
  validation: PromocodeValidationResultInterface,
): PromocodeActivationResultInterface {
  if (validation.success) {
    return reject('INTERNAL_ERROR', 'ntf-promocode-internal-error', null);
  }
  const failure = validation as Extract<PromocodeValidationResultInterface, { success: false }>;
  return reject(failure.errorCode, failure.messageKey, null);
}

function reject(
  errorCode: PromocodeActivationResultInterface['errorCode'],
  messageKey: string,
  promocode: PromocodeInterface | null,
): PromocodeActivationResultInterface {
  return {
    step: 'REJECTED',
    messageKey,
    errorCode: errorCode ?? 'INTERNAL_ERROR',
    promocode,
    reward: null,
    availableSubscriptionIds: [],
    activation: null,
  };
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

/**
 * Generates a random alphanumeric code (no ambiguous chars like 0/O/1/I).
 * Format: 8 uppercase chars, e.g. `XKRT4N7P`.
 */
function generateRandomCode(): string {
  const chars: string[] = [];
  for (let i = 0; i < CODE_LENGTH; i++) {
    const index = Math.floor(Math.random() * CODE_ALPHABET.length);
    chars.push(CODE_ALPHABET[index]);
  }
  return chars.join('');
}
