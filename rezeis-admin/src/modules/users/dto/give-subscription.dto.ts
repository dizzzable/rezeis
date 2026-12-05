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
  public durationDays!: number;

  @IsOptional()
  @IsBoolean()
  public isTrial?: boolean;

  /** Explicit confirmation to exceed the customer's `maxSubscriptions`. */
  @IsOptional()
  @IsBoolean()
  public confirmAboveLimit?: boolean;
}
