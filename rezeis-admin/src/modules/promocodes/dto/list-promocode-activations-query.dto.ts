import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

/**
 * Redemption history, narrowed either by customer or by code.
 *
 * `userId` alone was required, so the only question the endpoint could answer
 * was "what has THIS person redeemed". The promocode card asks the other one —
 * "who redeemed THIS code" — and its activations drawer had nothing to read.
 * Both are the same query with a different `where`, and at least one of the two
 * is required (enforced in the controller, so an argument-less call cannot page
 * through the whole table).
 */
export class ListPromocodeActivationsQueryDto {
  @IsOptional()
  @IsString()
  public userId?: string;

  @IsOptional()
  @IsString()
  public promocodeId?: string;

  @IsOptional()
  @Type((): NumberConstructor => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  public limit?: number;

  @IsOptional()
  @Type((): NumberConstructor => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  public offset?: number;
}
