import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { ActivityPageLimit } from './activity-page';
import { InternalByTelegramQueryDto } from './internal-by-telegram-query.dto';

/** A deep feed is pages of 50; a page past this is not a real request. */
export const MAX_NOTIFICATION_PAGE = 200;
/** The cabinet's own page size, as an upper bound. */
export const MAX_NOTIFICATION_PAGE_SIZE = 100;
/** What a request without `limit` gets — the size this endpoint always answered with. */
export const DEFAULT_NOTIFICATION_PAGE_SIZE = 50;

/**
 * Identity + paging for `GET /internal/user/notifications`.
 *
 * The feed answered with the first fifty rows and nothing else, so a customer
 * with more history saw the top of it and had no way to reach the rest. The
 * cabinet already sent `page`/`limit`; the panel simply never read them.
 * `total` comes back so the screen knows whether another page exists.
 *
 * Bounds are enforced HERE rather than in the service: a panel that accepts
 * `limit=100000` is a panel one cabinet bug can make read a customer's whole
 * feed on every screen.
 */
export class InternalNotificationListQueryDto extends InternalByTelegramQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @ActivityPageLimit(MAX_NOTIFICATION_PAGE)
  public readonly page?: number;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  public readonly cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_NOTIFICATION_PAGE_SIZE)
  public readonly limit?: number;
}
