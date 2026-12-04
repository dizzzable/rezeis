import { IsOptional, IsString, Length, Matches } from 'class-validator';

/** Body for `POST /api/internal/web-auth/change-password`. */
export class WebAuthChangePasswordDto {
  @IsString()
  @Length(1, 256)
  public readonly userId!: string;

  @IsString()
  @Length(8, 256)
  public readonly currentPassword!: string;

  /**
   * `sha256(currentPassword)` from a client that still computes it — what the
   * old cabinet sent INSTEAD of the password. The fallback that lets an account
   * whose row still holds the digest-derived key change its password; the row is
   * rewritten from `newPassword` either way, in the plain-text shape.
   */
  @IsOptional()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/i, { message: 'currentPasswordHash must be a SHA-256 hex digest' })
  public readonly currentPasswordHash?: string;

  @IsString()
  @Length(8, 256)
  public readonly newPassword!: string;
}
