import { BadRequestException } from '@nestjs/common';
import { PlanAvailability, PointsCashbackMode, Prisma } from '@prisma/client';

import { AdminPlanDurationDto } from '../dto/admin-plan-duration.dto';
import { CreatePlanDto } from '../dto/create-plan.dto';
import { TrafficLimitStrategyValue } from '../dto/traffic-limit-strategy.dto';
import { UpdatePlanDto } from '../dto/update-plan.dto';
import { ArchivedPlanRenewModeValue } from '../utils/archived-plan-renew-mode.util';
import { PlanRecord } from '../utils/plan-record.util';
import {
  overlappingSecondPartSquads,
  type PlanSecondPart,
  readPlanSecondPart,
  serializePlanSecondPart,
} from '../utils/plan-second-part.util';
import {
  DEFAULT_TRIAL_SETTINGS,
  readTrialSettings,
  serializeTrialSettings,
  TrialSettings,
  TrialAvailabilityScope,
} from '../utils/trial-settings.util';

export interface NormalizedPlanWriteInput {
  readonly name: string;
  readonly description: string | null;
  readonly tag: string | null;
  readonly icon: string | null;
  readonly isActive: boolean;
  readonly isArchived: boolean;
  readonly archivedRenewMode: ArchivedPlanRenewModeValue;
  readonly type: PlanRecord['type'];
  readonly availability: PlanAvailability;
  readonly trafficLimit: number | null;
  readonly deviceLimit: number;
  readonly trafficLimitStrategy: TrafficLimitStrategyValue;
  readonly internalSquads: readonly string[];
  readonly externalSquad: string | null;
  readonly secondPart: PlanSecondPart | null;
  readonly upgradeToPlanIds: readonly string[];
  readonly replacementPlanIds: readonly string[];
  readonly allowedUserIds: readonly string[];
  readonly trialSettings: TrialSettings;
  /**
   * Points cashback for a purchase of the plan (`points-cashback.util.ts`).
   * After `normalizePlanWriteInput` only the field the mode reads is set: the
   * percent under PERCENT, each duration's `cashbackPoints` under FIXED,
   * neither under INHERIT and NONE.
   */
  readonly cashbackMode: PointsCashbackMode;
  readonly cashbackPercent: number | null;
  readonly durations: readonly AdminPlanDurationDto[];
}

/**
 * Coerces an optional trial-settings DTO into the normalised value, falling
 * back to the provided base (current plan or hard defaults) per-field.
 */
function normalizeTrialSettings(
  patch: { maxClaims?: number; free?: boolean; availabilityScope?: 'ALL' | 'INVITED'; requireTelegramLink?: boolean } | undefined,
  base: TrialSettings,
): TrialSettings {
  if (patch === undefined) {
    return base;
  }
  const scope: TrialAvailabilityScope =
    patch.availabilityScope === undefined ? base.availabilityScope : patch.availabilityScope;
  return {
    maxClaims:
      patch.maxClaims === undefined
        ? base.maxClaims
        : Math.min(Math.max(Math.trunc(patch.maxClaims), 1), 100),
    free: patch.free === undefined ? base.free : patch.free,
    availabilityScope: scope,
    requireTelegramLink:
      patch.requireTelegramLink === undefined ? base.requireTelegramLink : patch.requireTelegramLink,
  };
}

/**
 * Normalises a `CreatePlanDto` into a uniform shape that downstream
 * validators and persistence functions can consume without branching on
 * "is this a partial update or a full create".
 */
export function normalizeCreatePlanInput(input: CreatePlanDto): NormalizedPlanWriteInput {
  return normalizePlanWriteInput({
    name: input.name.trim(),
    description: normalizeNullableString(input.description),
    tag: normalizeNullableString(input.tag),
    icon: normalizeNullableString(input.icon),
    isActive: input.isActive ?? true,
    isArchived: input.isArchived ?? false,
    archivedRenewMode: input.archivedRenewMode ?? ArchivedPlanRenewModeValue.SELF_RENEW,
    type: input.type,
    availability: input.availability,
    trafficLimit: input.trafficLimit ?? null,
    deviceLimit: input.deviceLimit,
    trafficLimitStrategy: input.trafficLimitStrategy ?? TrafficLimitStrategyValue.NO_RESET,
    internalSquads: normalizeStringArray(input.internalSquads ?? []),
    externalSquad: normalizeNullableString(input.externalSquad),
    secondPart: readPlanSecondPart(input.secondPart ?? null),
    upgradeToPlanIds: normalizeUuidArray(input.upgradeToPlanIds ?? []),
    replacementPlanIds: normalizeUuidArray(input.replacementPlanIds ?? []),
    allowedUserIds: normalizeUuidArray(input.allowedUserIds ?? []),
    trialSettings: normalizeTrialSettings(input.trialSettings, DEFAULT_TRIAL_SETTINGS),
    // INHERIT is the column default: a client that predates the field creates
    // plans that follow the global rule, exactly as every plan did before it.
    cashbackMode: input.cashbackMode ?? PointsCashbackMode.INHERIT,
    cashbackPercent: input.cashbackPercent ?? null,
    durations: input.durations,
  });
}

/**
 * Normalises an `UpdatePlanDto` patch by overlaying explicitly-supplied
 * fields onto the current persisted plan record. Fields not present in
 * the patch retain their existing values.
 */
export function normalizeUpdatePlanInput(
  input: UpdatePlanDto,
  currentPlan: PlanRecord,
): NormalizedPlanWriteInput {
  return normalizePlanWriteInput({
    name: input.name?.trim() ?? currentPlan.name,
    description:
      input.description === undefined ? currentPlan.description : normalizeNullableString(input.description),
    tag: input.tag === undefined ? currentPlan.tag : normalizeNullableString(input.tag),
    icon: input.icon === undefined ? currentPlan.icon : normalizeNullableString(input.icon),
    isActive: input.isActive ?? currentPlan.isActive,
    isArchived: input.isArchived ?? currentPlan.isArchived,
    archivedRenewMode: input.archivedRenewMode ?? currentPlan.archivedRenewMode,
    type: input.type ?? currentPlan.type,
    availability: input.availability ?? currentPlan.availability,
    trafficLimit: input.trafficLimit === undefined ? currentPlan.trafficLimit : input.trafficLimit,
    deviceLimit: input.deviceLimit ?? currentPlan.deviceLimit,
    trafficLimitStrategy: input.trafficLimitStrategy ?? currentPlan.trafficLimitStrategy,
    internalSquads:
      input.internalSquads === undefined
        ? [...currentPlan.internalSquads]
        : normalizeStringArray(input.internalSquads),
    externalSquad:
      input.externalSquad === undefined
        ? currentPlan.externalSquad
        : normalizeNullableString(input.externalSquad),
    secondPart: readPlanSecondPart(input.secondPart === undefined ? currentPlan.secondPart : input.secondPart),
    upgradeToPlanIds:
      input.upgradeToPlanIds === undefined
        ? [...currentPlan.upgradeToPlanIds]
        : normalizeUuidArray(input.upgradeToPlanIds),
    replacementPlanIds:
      input.replacementPlanIds === undefined
        ? [...currentPlan.replacementPlanIds]
        : normalizeUuidArray(input.replacementPlanIds),
    allowedUserIds:
      input.allowedUserIds === undefined
        ? [...currentPlan.allowedUserIds]
        : normalizeUuidArray(input.allowedUserIds),
    trialSettings: normalizeTrialSettings(
      input.trialSettings,
      readTrialSettings(currentPlan.trialSettings),
    ),
    // The persisted rule, not INHERIT: a patch that touches only one field
    // (the active toggle on the list page sends `isActive` and nothing else)
    // must not reset the cashback an operator configured.
    cashbackMode: input.cashbackMode ?? currentPlan.cashbackMode,
    cashbackPercent:
      input.cashbackPercent === undefined ? currentPlan.cashbackPercent : input.cashbackPercent,
    // Durations are delete-and-recreate on update, so this fallback has to
    // carry every column of the current rows: a FIXED plan saved without its
    // durations would otherwise come back paying zero points everywhere.
    durations:
      input.durations ??
      currentPlan.durations.map((duration) => ({
        days: duration.days,
        // Carried like every other column: the flag is what keeps a retired
        // term out of the catalog, and dropping it here would switch every
        // hidden term back on at the next save of an unrelated field.
        isActive: duration.isActive,
        cashbackPoints: duration.cashbackPoints,
        prices: duration.prices.map((price) => ({
          currency: price.currency,
          price: price.price.toString(),
        })),
      })),
  });
}

export function assertSecondPartSquadsApart(input: NormalizedPlanWriteInput): void {
  const shared = overlappingSecondPartSquads(input.internalSquads, input.secondPart);
  if (shared.length > 0) {
    throw new BadRequestException(
      `A squad cannot be in both parts of a plan: ${shared.join(', ')}. The second part gives its own servers, with their own limit.`,
    );
  }
}

export function buildPlanWriteData(input: NormalizedPlanWriteInput): Prisma.PlanUncheckedCreateInput {
  return {
    name: input.name,
    description: input.description,
    tag: input.tag,
    icon: input.icon,
    isActive: input.isActive,
    isArchived: input.isArchived,
    archivedRenewMode: input.archivedRenewMode,
    type: input.type,
    availability: input.availability,
    trafficLimit: input.trafficLimit,
    deviceLimit: input.deviceLimit,
    trafficLimitStrategy: input.trafficLimitStrategy as never,
    internalSquads: [...input.internalSquads],
    externalSquad: input.externalSquad,
    secondPart: serializePlanSecondPart(input.secondPart),
    upgradeToPlanIds: [...input.upgradeToPlanIds],
    replacementPlanIds: [...input.replacementPlanIds],
    allowedUserIds: [...input.allowedUserIds],
    trialSettings: serializeTrialSettings(input.trialSettings),
    cashbackMode: input.cashbackMode,
    cashbackPercent: input.cashbackPercent,
  };
}

export function buildPlanDurationCreateInput(
  durations: readonly AdminPlanDurationDto[],
): Prisma.PlanDurationUncheckedCreateWithoutPlanInput[] {
  return durations.map((duration) => ({
    days: duration.days,
    // Default ON: the column's own default, and what every writer before this
    // field existed produced. An operator turning a term off is the only way
    // the flag is ever false from the panel.
    isActive: duration.isActive ?? true,
    cashbackPoints: duration.cashbackPoints ?? null,
    prices: {
      create: duration.prices.map((price) => ({
        currency: price.currency,
        price: price.price,
      })),
    },
  }));
}

function normalizeNullableString(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const normalizedValue = value.trim();
  return normalizedValue.length > 0 ? normalizedValue : null;
}

function normalizeStringArray(values: readonly string[]): readonly string[] {
  return [...new Set(values.map((value) => value.trim()).filter((value) => value.length > 0))];
}

function normalizeUuidArray(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

/**
 * Final pass that enforces the type-driven invariants for traffic and
 * device limits — `DEVICES` plans force traffic to null, `TRAFFIC` plans
 * force device limit to -1 (unlimited), `UNLIMITED` plans clear both — and
 * the cashback invariant: only the field the mode reads is stored.
 */
function normalizePlanWriteInput(input: NormalizedPlanWriteInput): NormalizedPlanWriteInput {
  let trafficLimit = input.trafficLimit;
  let deviceLimit = input.deviceLimit;
  let archivedRenewMode = input.archivedRenewMode;
  let replacementPlanIds = input.replacementPlanIds;
  let allowedUserIds = input.allowedUserIds;
  if (input.type === 'DEVICES') {
    trafficLimit = null;
  } else if (input.type === 'TRAFFIC') {
    deviceLimit = -1;
  } else if (input.type === 'UNLIMITED') {
    trafficLimit = null;
    deviceLimit = -1;
  }
  if (!input.isArchived) {
    archivedRenewMode = ArchivedPlanRenewModeValue.SELF_RENEW;
    replacementPlanIds = [];
  }
  if (input.availability !== PlanAvailability.ALLOWED) {
    allowedUserIds = [];
  }
  // A percent typed under PERCENT and then switched to NONE, or points entered
  // under FIXED and then abandoned for INHERIT, would otherwise sit in the row
  // until the next mode switch resurrected them. The catalogue reads these
  // columns live, so a stale value is a promise the operator never made.
  const cashbackPercent =
    input.cashbackMode === PointsCashbackMode.PERCENT ? input.cashbackPercent : null;
  const durations = input.durations.map((duration) => ({
    ...duration,
    cashbackPoints:
      input.cashbackMode === PointsCashbackMode.FIXED ? (duration.cashbackPoints ?? null) : null,
  }));
  return {
    ...input,
    archivedRenewMode,
    trafficLimit,
    deviceLimit,
    replacementPlanIds,
    allowedUserIds,
    cashbackPercent,
    durations,
  };
}
