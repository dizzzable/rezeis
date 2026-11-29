import { Transform, Type } from 'class-transformer';
import { PlanAvailability, PlanType, PointsCashbackMode } from '@prisma/client';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { AdminPlanDurationDto } from './admin-plan-duration.dto';
import { PlanSecondPartDto } from './plan-second-part.dto';
import { isTagValueProvided, trimString, TrialSettingsDto } from './create-plan.dto';
import { ArchivedPlanRenewModeValue } from '../utils/archived-plan-renew-mode.util';
import {
  REMNAWAVE_TAG_MAX_LENGTH,
  REMNAWAVE_TAG_MESSAGE,
  REMNAWAVE_TAG_PATTERN,
} from '../utils/remnawave-tag.util';
import { TrafficLimitStrategyValue } from './traffic-limit-strategy.dto';

export class UpdatePlanDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  public name?: string;

  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(4096)
  public description?: string | null;

  /**
   * Restated from the panel contract — see `remnawave-tag.util.ts`. A patch
   * that OMITS `tag` is untouched by this rule, which is what keeps a plan
   * cloned from a donor backup with a non-conforming tag editable.
   */
  @Transform(({ value }: { readonly value: unknown }): unknown => trimString(value))
  @IsOptional()
  @ValidateIf(isTagValueProvided)
  @IsString()
  @MaxLength(REMNAWAVE_TAG_MAX_LENGTH)
  @Matches(REMNAWAVE_TAG_PATTERN, { message: REMNAWAVE_TAG_MESSAGE })
  public tag?: string | null;

  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(64)
  public icon?: string | null;

  @IsOptional()
  @IsBoolean()
  public isActive?: boolean;

  @IsOptional()
  @IsBoolean()
  public isArchived?: boolean;

  @IsOptional()
  @IsEnum(ArchivedPlanRenewModeValue)
  public archivedRenewMode?: ArchivedPlanRenewModeValue;

  @IsOptional()
  @IsEnum(PlanType)
  public type?: PlanType;

  @IsOptional()
  @IsEnum(PlanAvailability)
  public availability?: PlanAvailability;

  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @Type((): NumberConstructor => Number)
  @IsInt()
  @Min(1)
  public trafficLimit?: number | null;

  @IsOptional()
  @Type((): NumberConstructor => Number)
  @IsInt()
  @Min(-1)
  public deviceLimit?: number;

  @IsOptional()
  @IsEnum(TrafficLimitStrategyValue)
  public trafficLimitStrategy?: TrafficLimitStrategyValue;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  public internalSquads?: string[];

  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(128)
  public externalSquad?: string | null;
  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @ValidateNested()
  @Type(() => PlanSecondPartDto)
  public secondPart?: PlanSecondPartDto | null;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @Matches(/^c[a-z0-9]{20,}$/i, { each: true, message: 'each value in upgradeToPlanIds must be a plan id (CUID)' })
  public upgradeToPlanIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @Matches(/^c[a-z0-9]{20,}$/i, { each: true, message: 'each value in replacementPlanIds must be a plan id (CUID)' })
  public replacementPlanIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @Matches(/^c[a-z0-9]{20,}$/i, { each: true, message: 'each value in allowedUserIds must be a reiwa_id (CUID)' })
  public allowedUserIds?: string[];

  @IsOptional()
  @ValidateNested()
  @Type((): typeof TrialSettingsDto => TrialSettingsDto)
  public trialSettings?: TrialSettingsDto;

  /**
   * Points cashback rule. A patch that omits it keeps the persisted mode —
   * NOT INHERIT — so the active toggle on the list page, which sends only
   * `isActive`, cannot reset what an operator configured.
   */
  @IsOptional()
  @IsEnum(PointsCashbackMode)
  public cashbackMode?: PointsCashbackMode;

  /** Read under PERCENT only; the normaliser stores NULL under every other mode. */
  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @Type((): NumberConstructor => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  public cashbackPercent?: number | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type((): typeof AdminPlanDurationDto => AdminPlanDurationDto)
  public durations?: AdminPlanDurationDto[];
}
