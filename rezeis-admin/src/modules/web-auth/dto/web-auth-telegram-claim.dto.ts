import { IsOptional, IsString, Length, Matches } from 'class-validator';

/**
 * Body for `POST /api/internal/web-auth/telegram-claim`.
 *
 * Self-service account link from the Mini App: a Telegram user (proven by the
 * BFF via `initData`) submits the login + password of their EXISTING web
 * account. The endpoint binds the Telegram id to that account when it is safe:
 *   - the Telegram id is unlinked, or
 *   - it is owned by the same account (idempotent), or
 *   - it is owned by an EMPTY shell account (auto-retired).
 * When the Telegram-owner has material data the endpoint refuses
 * (`needs_admin_merge`) — the operator merges via the admin panel.
 *
 * `password` is the password IN THE CLEAR (inside TLS), and `passwordHash` is
 * `sha256(password)` for a cabinet that still computes it: the panel verifies
 * the text, falls back to the digest for an account whose row still holds
 * `scrypt(sha256(password))`, and re-saves that row from the text — so linking
 * works both for an account not yet through the new sign-in and for one that is.
 */
export class WebAuthTelegramClaimDto {
  @IsString()
  @Matches(/^\d{1,19}$/, { message: 'telegramId must be a numeric Telegram id' })
  public readonly telegramId!: string;

  @IsString()
  @Length(3, 64)
  @Matches(/^[A-Za-z0-9._-]+$/, {
    message: 'login may contain only letters, digits, dot, underscore and hyphen',
  })
  public readonly login!: string;

  /**
   * The bound is 1 rather than 8: this field carried a 64-character digest
   * until now, and a password that predates the current minimum still opens its
   * own account.
   */
  @IsString()
  @Length(1, 256)
  public readonly password!: string;

  @IsOptional()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/i, { message: 'passwordHash must be a SHA-256 hex digest' })
  public readonly passwordHash?: string;
}
