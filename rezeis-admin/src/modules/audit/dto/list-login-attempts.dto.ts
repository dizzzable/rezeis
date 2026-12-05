import { Type } from 'class-transformer';
import {
  IsBooleanString,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';

/**
 * Query DTO for `GET /admin/login-attempts`.
 *
 * The table itself (`AdminLoginAttempt`) has existed since the login guard did —
 * both successes and failures are written on every sign-in — and only the
 * counter ever read it. This is the read contract for the "Входы" tab.
 */
export class ListLoginAttemptsQueryDto {
  /** Substring of the normalised login (case-insensitive). */
  @IsOptional()
  @IsString()
  @Length(1, 128)
  login?: string;

  /** Exact source address as it was recorded on the attempt row. */
  @IsOptional()
  @IsString()
  @Length(1, 64)
  ip?: string;

  /** `'true'` for successes, `'false'` for failures; omitted means both. */
  @IsOptional()
  @IsBooleanString()
  success?: string;

  /** Inclusive lower bound on `createdAt` (ISO-8601). */
  @IsOptional()
  @IsISO8601()
  from?: string;

  /** Inclusive upper bound on `createdAt` (ISO-8601). */
  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  /** Cursor: `id` of the last seen row from the previous page. */
  @IsOptional()
  @IsString()
  @Length(1, 64)
  cursor?: string;
}
