import { PurchaseChannel } from '@prisma/client';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { ADD_ON_TARGET_PARTS, type AddOnTargetPart } from '../../add-on-entitlements/domain/add-on-target-part';

/**
 * An add-on paid for with the partner balance (reiwa user edge → rezeis).
 *
 * The add-on checkout's fields (`InternalAddOnPurchaseDto`) without a gateway
 * and its return URLs — the balance is the method, and nothing is redirected
 * to. `idempotencyKey` is REQUIRED here: the balance is spent at once, so a
 * repeat of the same press has to replay the first one, never buy again.
 */
export class InternalAddOnPartnerBalancePurchaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  public userId?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'telegramId must be a valid integer string' })
  public telegramId?: string;

  @IsString()
  @MaxLength(64)
  public addOnId!: string;

  @IsString()
  @MaxLength(64)
  public subscriptionId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  public idempotencyKey!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  public contractVersion?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  public expectedAddOnRevision?: number;

  /** As on the gateway checkout: which part of a subscription of two parts. */
  @IsOptional()
  @IsIn(ADD_ON_TARGET_PARTS)
  public targetPart?: AddOnTargetPart;

  @IsOptional()
  @IsEnum(PurchaseChannel)
  public channel?: PurchaseChannel;
}
