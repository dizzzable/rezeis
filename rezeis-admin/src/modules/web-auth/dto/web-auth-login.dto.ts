import { IsOptional, IsString, Length, Matches } from 'class-validator';

/**
 * Body for `POST /api/internal/web-auth/login`.
 *
 * `login` carries ONE of two identifiers: the cabinet login (3–64 characters of
 * `[A-Za-z0-9._-]`, enforced by `loginPolicy` inside the service) or, with
 * «Регистрация и вход по e-mail» switched on, an e-mail address — which the
 * format allows up to 254 characters and which contains `@`.
 *
 * The transport bound is the wider of the two on purpose: which key a value is
 * can only be decided where the setting is known, and the service answers
 * anything that is neither with the same generic refusal. Being strict here
 * would refuse a long address before the setting it belongs to was ever read.
 */
export class WebAuthLoginDto {
  @IsString()
  @Length(3, 254)
  public readonly login!: string;

  /**
   * The password IN THE CLEAR, inside TLS. The old bound was 8 because this
   * field carried a 64-character digest; the clear text only has to be a
   * password, and a sign-in is no place to enforce the CURRENT minimum: an
   * account whose password predates it is still that account's password, and
   * refusing it here would lock its owner out of a row that verifies.
   */
  @IsString()
  @Length(1, 256)
  public readonly password!: string;

  /**
   * `sha256(password)` — the credential this cabinet used to send INSTEAD of the
   * password. Sent beside `password` by a client that still computes it, so an
   * account whose row still holds `scrypt(sha256(password))` keeps signing in
   * while it has not been through the new path yet. Absent from every client
   * that knows better; the row is re-saved from `password` as soon as the digest
   * is what answered, and the digest then stops opening the account.
   */
  @IsOptional()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/i, { message: 'passwordHash must be a SHA-256 hex digest' })
  public readonly passwordHash?: string;
}
