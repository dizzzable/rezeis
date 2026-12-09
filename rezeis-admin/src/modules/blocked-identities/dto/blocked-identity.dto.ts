import { BlockedIdentityKind } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Adding to the identity blocklist.
 *
 * The body takes an ARRAY even for one entry. The operator need this feature
 * exists for is "here is a list of ids to keep out", and a single-value
 * endpoint turns a paste of two hundred lines into two hundred requests with
 * two hundred chances to stop halfway.
 */
export class AddBlockedIdentitiesDto {
  @IsEnum(BlockedIdentityKind)
  public readonly kind!: BlockedIdentityKind;

  /**
   * Raw values, exactly as pasted. Normalisation happens on the server so the
   * stored form is decided in one place — see `normalise-identity.util.ts`.
   *
   * The cap is a paste-accident guard, not a policy: an operator who really has
   * more than this can paste twice, whereas a whole log file pasted by mistake
   * should be refused before it becomes five thousand rows.
   */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1_000)
  @IsString({ each: true })
  @MaxLength(254, { each: true })
  public readonly values!: readonly string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  public readonly reason?: string;

  /** `null`/absent means permanent, matching `BlockedIp`. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  public readonly expiresAt?: Date;
}

/**
 * The owners a row can have.
 *
 * A closed set, not a free string: the panel offers a filter over exactly
 * these four, and a list that named a fifth would be a list nothing holds.
 */
export const BLOCKED_IDENTITY_SOURCES = ['manual', 'cascade', 'automation', 'remote'] as const;

export class ListBlockedIdentitiesDto {
  @IsOptional()
  @IsEnum(BlockedIdentityKind)
  public readonly kind?: BlockedIdentityKind;

  @IsOptional()
  @IsString()
  @MaxLength(254)
  public readonly search?: string;

  /** Restrict the list to one owner. */
  @IsOptional()
  @IsIn(BLOCKED_IDENTITY_SOURCES)
  public readonly source?: (typeof BLOCKED_IDENTITY_SOURCES)[number];

  /** One-based page number. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  public readonly page?: number;

  /** How many rows a page holds. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  public readonly pageSize?: number;
}

/**
 * Running the remote sync by hand.
 *
 * `dryRun` is the default the operator WANTS on the first press: fifteen
 * thousand entries is a decision, and the preview answers "what would this
 * do?" before it does it.
 */
export class SyncRemoteBlocklistDto {
  @IsOptional()
  @IsBoolean()
  public readonly dryRun?: boolean;
}

/** The remote sync's own settings. */
export class UpdateBlocklistSyncSettingsDto {
  /** Whether the SCHEDULED sync runs. */
  @IsOptional()
  @IsBoolean()
  public readonly enabled?: boolean;

  /** Where the list is fetched from. */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  public readonly url?: string;
}
