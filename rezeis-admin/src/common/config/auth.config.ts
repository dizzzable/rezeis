import { createHash } from 'node:crypto';

import { registerAs } from '@nestjs/config';

/**
 * How strictly the internal API enforces reiwa's request signature.
 *
 * `log` is the default on purpose: reiwa has been signing all along and this
 * service never verified, so nobody knows yet whether every caller in a given
 * deployment (api, bot, worker) actually carries the secret. `log` verifies and
 * reports without rejecting, which turns that unknown into log lines; `require`
 * is flipped on once those lines are clean.
 */
export type InternalSignatureMode = 'off' | 'log' | 'require';

interface AuthConfiguration {
  readonly jwtSecret: string;
  readonly jwtExpiresIn: string;
  readonly cryptKey: string;
  /** Shared with reiwa; empty means signature checking cannot run at all. */
  readonly internalSharedSecret: string;
  readonly internalSignatureMode: InternalSignatureMode;
}

/**
 * Provides typed authentication configuration values.
 *
 * JWT secret is derived from REZEIS_CRYPT_KEY via SHA-256 so operators only
 * need to manage one master secret. API tokens (for reiwa, bots, etc.) are
 * managed through the admin panel UI — no static env key needed.
 */
export const authConfig = registerAs(
  'auth',
  (): AuthConfiguration => {
    const cryptKey = process.env.REZEIS_CRYPT_KEY ?? '';
    const jwtSecret = deriveJwtSecret(cryptKey);

    return {
      jwtSecret,
      jwtExpiresIn: parseJwtExpiresIn(process.env.REZEIS_ADMIN_SESSION_TTL),
      cryptKey,
      internalSharedSecret: (process.env.REZEIS_INTERNAL_SHARED_SECRET ?? '').trim(),
      internalSignatureMode: parseSignatureMode(process.env.REZEIS_INTERNAL_SIGNATURE_MODE),
    };
  },
);

/**
 * The admin session lifetime, previously the literal `'24h'`.
 *
 * A panel with money and payout surfaces has a different tolerance for a
 * long-lived bearer token than a read-only one, so the operator chooses it
 * through `REZEIS_ADMIN_SESSION_TTL`. The value has to reach `jsonwebtoken`,
 * which accepts an `ms`-style string, so only `<whole number><s|m|h|d>` is
 * accepted. Out-of-range and unparsable values fall back to 24 hours instead of
 * being clamped silently: a typo must not quietly turn a configured 8-hour
 * session into a 30-day one, and `env.schema` cannot validate this string
 * without duplicating the `ms` grammar.
 *
 * The floor is 5 minutes and the ceiling 30 days. The floor keeps a fat-fingered
 * `1m` from signing operators out during the login round-trip; the ceiling keeps
 * a stolen token's window bounded by an order of magnitude even when an operator
 * asks for "forever".
 */
function parseJwtExpiresIn(raw: string | undefined): string {
  const value = (raw ?? '').trim().toLowerCase();
  if (value.length === 0) return '24h';
  const match = /^(\d+)(s|m|h|d)$/.exec(value);
  if (match === null) return '24h';
  const unitMilliseconds: Readonly<Record<string, number>> = {
    s: 1_000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };
  const milliseconds = Number(match[1]) * unitMilliseconds[match[2]];
  if (!Number.isFinite(milliseconds)) return '24h';
  if (milliseconds < 5 * 60_000) return '24h';
  if (milliseconds > 30 * 86_400_000) return '24h';
  return value;
}

/**
 * Derives a stable JWT signing secret from the master crypt key.
 * Uses SHA-256 with a domain separator so the raw crypt key is never
 * used directly as a signing secret.
 */
function deriveJwtSecret(cryptKey: string): string {
  return createHash('sha256')
    .update(`rezeis-admin:jwt:${cryptKey}`)
    .digest('hex');
}

function parseSignatureMode(raw: string | undefined): InternalSignatureMode {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'off' || value === 'require') {
    return value;
  }
  return 'log';
}
