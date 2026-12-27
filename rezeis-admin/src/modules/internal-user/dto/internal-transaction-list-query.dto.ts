import { TransactionStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { ActivityPageLimit } from './activity-page';
import { InternalByTelegramQueryDto } from './internal-by-telegram-query.dto';

/** A deep history is pages of 50; a page past this is not a real request. */
export const MAX_TRANSACTION_PAGE = 200;
/** The cabinet's own page size, as an upper bound. */
export const MAX_TRANSACTION_PAGE_SIZE = 100;
/** What a request without `limit` gets — the size this endpoint always answered with. */
export const DEFAULT_TRANSACTION_PAGE_SIZE = 50;

/**
 * Identity + paging for `GET /internal/user/transactions`.
 *
 * The endpoint used to answer with the first fifty rows and nothing else: a
 * subscriber with a hundred payments saw the top of the list, had no way to
 * reach the rest, and no way to look at, say, only the refunds. `page`/`limit`
 * and `status` are what the cabinet asks with, and `total` comes back so it
 * knows whether another page exists.
 *
 * Bounds are enforced HERE rather than in the service: a panel that accepts
 * `limit=100000` is a panel one cabinet bug can make read a user's whole ledger
 * on every screen.
 */
export class InternalTransactionListQueryDto extends InternalByTelegramQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @ActivityPageLimit(MAX_TRANSACTION_PAGE)
  public readonly page?: number;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  public readonly cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_TRANSACTION_PAGE_SIZE)
  public readonly limit?: number;

  /** Only rows in this state; absent means every state. */
  @IsOptional()
  @IsEnum(TransactionStatus)
  public readonly status?: TransactionStatus;
}
