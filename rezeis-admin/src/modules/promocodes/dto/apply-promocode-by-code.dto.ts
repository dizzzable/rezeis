import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

/**
 * «Применить промокод к пользователю» — the operator's card button.
 *
 * The panel's dialog has always had a Telegram-id field and posted it to
 * `/admin/promocodes/apply-by-code`, a route that did not exist: the button
 * asked the server to redeem a code on behalf of somebody and the server had
 * no such endpoint. This DTO is the body that dialog sends.
 *
 * A reference, not a `telegramId` alone: `User.id` (the reiwa id) may be pasted
 * too, and users with no Telegram at all have only that. The two formats are
 * disjoint (`buildUserReferenceWhere`), so one field carries either.
 */
export class ApplyPromocodeByCodeDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  public code!: string;

  /** Numeric Telegram id, as the dialog has always collected it. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,19}$/, { message: 'telegramId must be a valid integer string' })
  public telegramId?: string;

  /** The canonical `User.id`, for a customer with no Telegram account. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  public userId?: string;

  /**
   * Which subscription a DURATION / TRAFFIC / DEVICES reward lands on. Omitted
   * means the activation pipeline picks the only eligible one, or answers
   * `SELECT_SUBSCRIPTION` with the candidates.
   */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  public subscriptionId?: string;

  /**
   * Confirms creating a subscription for a SUBSCRIPTION reward when the user
   * owns none — the `CREATE_NEW` step of the same pipeline.
   */
  @IsOptional()
  public confirmCreateNew?: boolean;
}
