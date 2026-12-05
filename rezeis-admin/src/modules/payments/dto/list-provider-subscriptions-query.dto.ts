import { PaymentGatewayType, ProviderSubscriptionStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';

/**
 * A query flag, read the way it was meant — the same reader the payments list
 * uses (`list-transactions-query.dto.ts`): `@Type(() => Boolean)` turns every
 * non-empty string into `true`, and this flag NARROWS, so an inverted one would
 * hide exactly the rows the operator asked for.
 */
function FlagFromQuery(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }): unknown => {
    if (value === undefined || value === null || value === '') return undefined;
    if (value === true || value === 'true' || value === '1') return true;
    if (value === false || value === 'false' || value === '0') return false;
    return value;
  });
}

/**
 * The autopay registry's filter: one payment system, one status, or only the
 * subscriptions still paying a price the operator has changed since.
 *
 * The status enum is `ProviderSubscriptionStatus` and not the payment's own:
 * these rows are the provider's subscriptions, and `PAST_DUE` is the one an
 * operator is usually looking for («у кого списание не прошло»).
 */
export class ListProviderSubscriptionsQueryDto {
  @IsOptional()
  @IsEnum(PaymentGatewayType)
  public gatewayType?: PaymentGatewayType;

  @IsOptional()
  @IsEnum(ProviderSubscriptionStatus)
  public status?: ProviderSubscriptionStatus;

  /** Only the rows whose price is no longer the plan's list price. */
  @IsOptional()
  @FlagFromQuery()
  @IsBoolean()
  public onOldPrice?: boolean;

  @IsOptional()
  @Type((): NumberConstructor => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  public limit?: number;

  @IsOptional()
  @Type((): NumberConstructor => Number)
  @IsInt()
  @Min(0)
  public offset?: number;
}
