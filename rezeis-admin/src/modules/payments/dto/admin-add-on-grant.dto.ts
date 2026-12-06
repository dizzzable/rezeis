import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

import { ADD_ON_TARGET_PARTS, type AddOnTargetPart } from '../../add-on-entitlements/domain/add-on-target-part';

/** `POST /admin/users/subscriptions/:subscriptionId/add-on-grants`. */
export class AdminAddOnGrantDto {
  @IsString()
  @MaxLength(64)
  public addOnId!: string;

  /**
   * The part of a subscription of two parts the add-on is for, exactly as the
   * cabinet's purchase names it. Left out, it is inferred when only one part
   * can take the add-on and refused (`ADDON_TARGET_PART_REQUIRED`) when both can.
   */
  @IsOptional()
  @IsIn(ADD_ON_TARGET_PARTS)
  public targetPart?: AddOnTargetPart;

  /** One per dialog, sent again on a retry: a double click grants once. */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,128}$/, { message: 'idempotencyKey must be 8 to 128 letters, digits, "-" or "_"' })
  public idempotencyKey!: string;
}
