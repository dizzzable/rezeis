import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

/**
 * «Выдать подписку» — the operator's own grant.
 *
 * The route took a raw body shape (`@Body() body: { planId: string; durationDays:
 * number; isTrial?: boolean }`), which the global `ValidationPipe` does not
 * validate at all: a missing `planId` reached Prisma as `undefined`, a
 * `durationDays` of `"30"` or `-5` produced an expiry in the past or an
 * `Invalid Date`, and nothing said so. The bound is the same 10 years the plan
 * durations use.
 *
 * `confirmAboveLimit` is the operator's answer to the customer's own
 * `maxSubscriptions` cap — see the handler. Absent means "refuse and say why",
 * so a grant that would exceed the cap is never silent.
 */
export class GiveSubscriptionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  public planId!: string;

  @Type((): NumberConstructor => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  // A lifetime grant has no term at all, so the number is not asked for. Sent
  // anyway it is ignored by the handler rather than refused: a client that
  // switches the checkbox on without clearing the field is not making a
  // contradictory statement, it is making one the checkbox overrides.
  @ValidateIf((dto: GiveSubscriptionDto): boolean => dto.lifetime !== true)
  public durationDays!: number;

  /**
   * «Бессрочная» — mint a subscription with NO end date (`expiresAt = null`).
   *
   * `expiresAt = null` is a first-class product state (the lifetime renewal
   * and restore tools are built on it), and the panel had no way to create one:
   * every grant computed `startedAt + durationDays`, so an operator could only
   * ever shorten or extend a date. Absent means a dated grant, exactly as
   * before.
   */
  @IsOptional()
  @IsBoolean()
  public lifetime?: boolean;

  @IsOptional()
  @IsBoolean()
  public isTrial?: boolean;

  /** Explicit confirmation to exceed the customer's `maxSubscriptions`. */
  @IsOptional()
  @IsBoolean()
  public confirmAboveLimit?: boolean;
}
