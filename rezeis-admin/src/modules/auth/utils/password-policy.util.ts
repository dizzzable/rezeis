/**
 * One password policy for every admin credential the panel mints or rotates.
 *
 * Before this file each mint site carried only `@MinLength(8)` and the service
 * layer checked nothing at all except "the new password differs from the
 * current one" (`admin-auth.service.ts:584-586`). `change-password.dto.ts`
 * claimed the richer rules lived in `LoginPolicyUtil`; that class never
 * existed — `login-policy.util.ts` only ever described logins.
 *
 * What is enforced here:
 *   - length (at least `minLength`, at most `maxLength`);
 *   - a dictionary of the passwords that appear at the top of every breach
 *     corpus, so "1234567890" is refused even though it is long enough;
 *   - the password must not BE the login or the email it protects (a rotation
 *     that leaves `admin / admin` is no rotation at all).
 *
 * What is deliberately NOT enforced, and why:
 *   - Composition classes ("one digit, one symbol, mixed case"). NIST
 *     SP 800-63B s5.1.1.2 recommends against them: they push operators toward
 *     `Password1!` and shorten real entropy. Length plus a dictionary does the
 *     work.
 *   - Password history beyond "must differ from the current one". A real
 *     history needs a column or a table and a migration; that is a schema
 *     decision for the owner, not something this package can sneak in.
 *   - Breach lookups (HIBP). The auth path performs no outbound network calls
 *     today, and adding one would make sign-in and rotation depend on a third
 *     party. Noted in the package report instead.
 */

const MIN_LENGTH = 10;
const MAX_LENGTH = 128;

/**
 * Lower-cased, compared exactly. Kept short on purpose: this is the set of
 * passwords a credential-stuffing run tries first, not a language model.
 */
const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  '1234567890',
  '12345678',
  '123456789',
  'password',
  'password1',
  'password12',
  'password123',
  'password1234',
  'qwertyuiop',
  'qwerty123',
  'qwerty1234',
  'admin123',
  'admin1234',
  'administrator',
  'changeme',
  'changeme123',
  'letmein123',
  'welcome123',
  'iloveyou1',
  'rezeisadmin',
  'rezeis-admin',
  'rezeis123',
]);

export interface PasswordPolicyInput {
  readonly password: string;
  /** Identifiers the password must not simply repeat (login, email). */
  readonly identifiers?: readonly (string | null | undefined)[];
}

export interface PasswordPolicyInterface {
  readonly minLength: number;
  readonly maxLength: number;
  /** Every rule the candidate breaks, in a stable order. Empty means valid. */
  validate: (input: PasswordPolicyInput) => readonly string[];
  isValid: (input: PasswordPolicyInput | string) => boolean;
}

function normalizeIdentifier(identifier: string | null | undefined): string | null {
  if (typeof identifier !== 'string') return null;
  const trimmed = identifier.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

export const passwordPolicy: PasswordPolicyInterface = {
  minLength: MIN_LENGTH,
  maxLength: MAX_LENGTH,
  validate: (input: PasswordPolicyInput): readonly string[] => {
    const violations: string[] = [];
    const password = input.password ?? '';
    if (password.length < MIN_LENGTH) {
      violations.push(`Password must be at least ${MIN_LENGTH} characters`);
    }
    if (password.length > MAX_LENGTH) {
      violations.push(`Password must be at most ${MAX_LENGTH} characters`);
    }
    const lowered = password.toLowerCase();
    if (COMMON_PASSWORDS.has(lowered)) {
      violations.push('Password is too common; choose a less predictable one');
    }
    for (const raw of input.identifiers ?? []) {
      const identifier = normalizeIdentifier(raw);
      if (identifier !== null && lowered === identifier) {
        violations.push('Password must not be your login or email address');
        break;
      }
    }
    return violations;
  },
  isValid: (input: PasswordPolicyInput | string): boolean =>
    passwordPolicy.validate(
      typeof input === 'string' ? { password: input } : input,
    ).length === 0,
};
