import { PaymentGatewayType, PurchaseChannel } from '@prisma/client';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

import { ADD_ON_TARGET_PARTS, type AddOnTargetPart } from '../../add-on-entitlements/domain/add-on-target-part';

/**
 * Add-on purchase checkout request (reiwa user edge → rezeis).
 *
 * `addOnId` selects the extra-traffic / extra-devices product,
 * `subscriptionId` is the active subscription to top up. Pricing is
 * resolved from the gateway's currency upstream.
 */
export class InternalAddOnPurchaseDto {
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

  @IsEnum(PaymentGatewayType)
  public gatewayType!: PaymentGatewayType;

  /**
   * Contract version. Absent/1 = legacy keyless behaviour; 2 = the client
   * sends an idempotency key and may pin the expected add-on revision.
   */
  @IsOptional()
  @IsInt()
  @Min(1)
  public contractVersion?: number;

  /**
   * Client-generated idempotency key for this logical checkout attempt. A
   * repeat with the same key + same composition returns the same draft.
   */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  public idempotencyKey?: string;

  /**
   * Optional optimistic concurrency guard: the catalog revision the client
   * believes it is buying. A mismatch is rejected so a repriced add-on is
   * never silently sold at a stale composition.
   */
  @IsOptional()
  @IsInt()
  @Min(1)
  public expectedAddOnRevision?: number;

  /**
   * The part of a subscription of two parts the add-on is for — extra traffic
   * and a traffic reset only: `primary` is the subscription's own servers,
   * `secondary` its second part. Left out, it is inferred when the listing
   * gave the add-on one `targetParts` entry and refused
   * (`ADDON_TARGET_PART_REQUIRED`) when it gave two. On a subscription of one
   * part it is not sent at all.
   */
  @IsOptional()
  @IsIn(ADD_ON_TARGET_PARTS)
  public targetPart?: AddOnTargetPart;

  @IsOptional()
  @IsEnum(PurchaseChannel)
  public channel?: PurchaseChannel;

  @IsOptional()
  @IsString()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https', 'tg', 'tgapp'] })
  @MaxLength(2048)
  public successUrl?: string;

  @IsOptional()
  @IsString()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https', 'tg', 'tgapp'] })
  @MaxLength(2048)
  public failUrl?: string;
}
