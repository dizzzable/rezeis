import { Transform } from 'class-transformer';
import { IsBoolean } from 'class-validator';

/**
 * The body of `PATCH admin/payments/autopay/users/:userId/methods/:methodId`.
 *
 * The customer's own switch takes the same field
 * (`internal-user-payment-methods.controller.ts`), so the panel and the cabinet
 * cannot disagree about what `false` means. `main.ts` starts with
 * `bodyParser: false` and registers a urlencoded parser too, so a form-encoded
 * `autopayEnabled=false` arrives as the STRING `'false'` — plain
 * `@IsBoolean()` would refuse it and `Boolean('false')` would read it as ON.
 * The coercion is spelled out; an unrecognised value is passed through for the
 * validator to reject rather than guessed at.
 */
export class AdminUpdateMethodAutopayDto {
  @Transform(({ value }: { value: unknown }): unknown => {
    if (value === true || value === 'true' || value === '1') {
      return true;
    }
    if (value === false || value === 'false' || value === '0') {
      return false;
    }
    return value;
  })
  @IsBoolean()
  public autopayEnabled!: boolean;
}
