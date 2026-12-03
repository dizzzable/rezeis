import { IsString, Length } from 'class-validator';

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

  @IsString()
  @Length(8, 256)
  public readonly password!: string;
}
