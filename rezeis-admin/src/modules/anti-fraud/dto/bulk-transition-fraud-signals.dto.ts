import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { FraudSignalSeverity, FraudSignalStatus } from '@prisma/client';

import { BULK_TRANSITION_MAX_IDS } from '../interfaces/fraud-signal.interface';

/**
 * The statuses a bulk transition may write.
 *
 * A tuple rather than `FraudSignalStatus`, because `OPEN` has to be impossible
 * to send rather than rejected once it arrives. The DTO validates against this
 * list AND the service refuses `OPEN` when called directly, so a new caller
 * (a job, an internal API) cannot skip the check by not going through the DTO.
 */
export const BULK_TRANSITION_TARGET_STATUSES = [
  FraudSignalStatus.ACKNOWLEDGED,
  FraudSignalStatus.RESOLVED,
  FraudSignalStatus.DISMISSED,
] as const;

export type BulkTransitionTargetStatus = (typeof BULK_TRANSITION_TARGET_STATUSES)[number];

/**
 * Prisma mints `FraudSignal.id` with `cuid()`, which is a `c` followed by 24
 * base-36 characters. Validated so a malformed id (a signal NUMBER pasted out of
 * a chat, a truncated uuid) is a 400 naming the field instead of a write that
 * matches nothing and reports "0 updated".
 */
const CUID_PATTERN = /^c[a-z0-9]{24}$/;

/**
 * The subset of `GET /admin/fraud/signals` filters a bulk transition may use.
 *
 * `status` here is the CURRENT status of the rows to move — the same field the
 * queue is being viewed through — not the target. `{ code, status: 'OPEN' }`
 * therefore means "dismiss every open signal of this detector", which is the
 * detector-accuracy panel's "dismiss all open" control.
 */
export class BulkTransitionFraudSignalFilterDto {
  @IsOptional()
  @IsEnum(FraudSignalStatus)
  status?: FraudSignalStatus;

  @IsOptional()
  @IsEnum(FraudSignalSeverity)
  severity?: FraudSignalSeverity;

  @IsOptional()
  @IsString()
  @Length(1, 64)
  code?: string;
}

/**
 * Body for `POST /admin/fraud/signals/bulk-transition`.
 *
 * Every field is optional except `status`, and the service refuses a request
 * that names no selection at all — a batch endpoint whose default was "every
 * row" is one copy-paste away from clearing 4 823 signals nobody looked at.
 * `all: true` is the explicit spelling of that intent.
 */
export class BulkTransitionFraudSignalsDto {
  @IsIn(BULK_TRANSITION_TARGET_STATUSES, {
    message:
      'status must be one of ACKNOWLEDGED, RESOLVED, DISMISSED — OPEN cannot be a bulk target',
  })
  status!: BulkTransitionTargetStatus;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BULK_TRANSITION_MAX_IDS, {
    message: `ids must contain at most ${BULK_TRANSITION_MAX_IDS} entries; use a filter above that size`,
  })
  @IsString({ each: true })
  @Matches(CUID_PATTERN, {
    each: true,
    message: 'each id must be a fraud signal cuid',
  })
  ids?: string[];

  @IsOptional()
  @ValidateNested()
  @Type(() => BulkTransitionFraudSignalFilterDto)
  filter?: BulkTransitionFraudSignalFilterDto;

  @IsOptional()
  @IsBoolean()
  all?: boolean;
}
