import { PaymentGatewayType, PurchaseType, TransactionStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * Every shape a User, Subscription or Transaction id can have in this schema.
 *
 *   - cuid — `@default(cuid())`, what every row has been given since the
 *     schema was rebased on 21.05.2026 (commit 34205982, migration `_init`).
 *     25 characters, lower case, starting with `c`.
 *   - UUID — `@default(uuid())`, what the baseline schema before that gave
 *     them. Rows written by it keep that id.
 *
 * `userId` used to be `@IsUUID('4')`, which fits only the second: every
 * current user id came back 400, so a "payments of this client" link could not
 * work for anybody created in the last four months.
 *
 * Case-sensitive on purpose. Postgres compares ids exactly, so an upper-cased
 * copy matches no row; refusing it names the mistake instead of answering with
 * an empty list that looks like "this customer never paid".
 */
const ROW_ID_PATTERN =
  /^(?:c[a-z0-9]{20,40}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Longest payment reference `q` takes. Provider ids run to ~60 characters. */
export const PAYMENT_REFERENCE_MAX_LENGTH = 200;

/**
 * Longest `userSearch` taken: 254 characters, the longest e-mail address SMTP
 * can carry — the longest of the four things it matches (a Telegram id, a user
 * id, an e-mail, a username). It had no cap at all.
 */
export const USER_SEARCH_MAX_LENGTH = 254;

/**
 * No control characters. A reference pasted out of a chat or a PDF can carry
 * them, and such a value is not a typo of a real reference but a different
 * string — refused by name rather than searched for and not found.
 */
const NO_CONTROL_CHARACTERS = /^\P{Cc}*$/u;

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * A query flag, read the way it was meant.
 *
 * `@Type(() => Boolean)` is plain `Boolean(string)` on a query string: every
 * non-empty value became `true`, `'false'` and `'0'` included. Both flags here
 * NARROW the list, so an inverted one would HIDE the very rows the operator
 * asked for. A valueless `?refunded=` asserts nothing and is treated as
 * absence; any other value is passed through for `@IsBoolean()` to reject.
 */
function FlagFromQuery(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }): unknown => {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    if (value === true || value === 'true' || value === '1') {
      return true;
    }
    if (value === false || value === 'false' || value === '0') {
      return false;
    }
    return value;
  });
}

export class ListTransactionsQueryDto {
  @IsOptional()
  @IsString()
  @Matches(ROW_ID_PATTERN, { message: 'userId must be a user id (a cuid, or a UUID on older rows)' })
  public userId?: string;

  /**
   * Payments of one subscription: those that name it directly and the
   * combined renewals that carry it as a line item (their own
   * `subscriptionId` is null).
   */
  @IsOptional()
  @IsString()
  @Matches(ROW_ID_PATTERN, {
    message: 'subscriptionId must be a subscription id (a cuid, or a UUID on older rows)',
  })
  public subscriptionId?: string;

  /**
   * One payment reference, matched EXACTLY against our `paymentId`, the
   * provider's `gatewayId` and the record `id` — whichever the operator has
   * in hand. Exact, not `contains`, because exact is what the indexes can
   * answer: `payment_id` is unique, `gateway_id` is indexed (20260918120000)
   * and `id` is the key, so the three branches are index lookups. A substring
   * match would scan the whole table on every pause in typing; that is what
   * Cmd+K already pays for. A bare number also matches an imported payment
   * under its importer's namespace (`bedolaga:4821` for `4821`), the form the
   * cabinet shows it in.
   *
   * An empty or blank value is refused rather than read as "no filter": the
   * panel omits the key when there is nothing to search, so an empty one is a
   * broken link, and answering it with every payment would hide that.
   */
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MinLength(1, { message: 'q must not be empty; leave it out to list every payment' })
  @MaxLength(PAYMENT_REFERENCE_MAX_LENGTH)
  @Matches(NO_CONTROL_CHARACTERS, { message: 'q must not contain control characters' })
  public q?: string;

  @IsOptional()
  @IsString()
  @MaxLength(USER_SEARCH_MAX_LENGTH)
  public userSearch?: string;

  @IsOptional()
  @IsEnum(TransactionStatus)
  public status?: TransactionStatus;

  @IsOptional()
  @IsEnum(PaymentGatewayType)
  public gatewayType?: PaymentGatewayType;

  @IsOptional()
  @IsEnum(PurchaseType)
  public purchaseType?: PurchaseType;

  @IsOptional()
  @IsDateString()
  public dateFrom?: string;

  @IsOptional()
  @IsDateString()
  public dateTo?: string;

  /**
   * Only the payments money was given back for (a refund or a chargeback).
   *
   * The status cannot answer it: a refunded payment is CANCELED, exactly like
   * an abandoned checkout. The mark is `gatewayData.refundReversedAt`, which
   * the refund reversal stamps; the filter reads it as "the text there is not
   * empty", because PostgreSQL's `<> ''` is NULL — and so false — on a row
   * where the key is absent, which is what a payment nobody refunded is.
   *
   * `REFUNDED` in `status` is NOT this filter: current code never writes that
   * status (older rows may carry it), so the two may be combined by an operator
   * looking for very old refunds.
   */
  @IsOptional()
  @FlagFromQuery()
  @IsBoolean()
  public refunded?: boolean;

  /**
   * Only the payments waiting for an operator: an invoice the provider
   * reported as paid for the wrong sum (or frozen), or a completion it refused
   * to confirm. Such rows are exempt from the expiry sweep, so they never go
   * away on their own — the queue is `gatewayData.paymentNeedsManualReview`.
   */
  @IsOptional()
  @FlagFromQuery()
  @IsBoolean()
  public needsReview?: boolean;

  /**
   * Only the checkouts that hang: still PENDING an hour after they started, for
   * a sum above zero, which is the counter «Зависшие оплаты» on the analytics
   * tab. The rule is `stuck-pending.util.ts`, read by the counter and this
   * filter both — the number and the list behind it must select the same rows.
   */
  @IsOptional()
  @FlagFromQuery()
  @IsBoolean()
  public stuckPending?: boolean;

  /**
   * Only the transactions a payment system owes this panel a callback about and
   * never called it: `gateway_id` set, not imported, and no inbox row with this
   * `payment_id`. The counter «Транзакции без вебхука» on the analytics tab is
   * the same rule within its window; this filter is the whole ledger, because a
   * gap that old is exactly what an operator is looking for.
   */
  @IsOptional()
  @FlagFromQuery()
  @IsBoolean()
  public missingWebhook?: boolean;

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

  /** Optional adjacent page, encoded as next|ISO date|id or prev|ISO date|id. */
  @IsOptional()
  @IsString()
  @MinLength(31)
  @MaxLength(158)
  public cursor?: string;
}
