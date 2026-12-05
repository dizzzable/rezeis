import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The signature that lets a broadcast letter's «Отписаться» link work without
 * a login.
 *
 * ── Why a signed token and not the user id ────────────────────────────────
 *
 * The unsubscribe endpoint sits on the PUBLIC panel address and needs no
 * session: the person clicking has an inbox, not a cabinet. A bare user id in
 * the query would let anyone who can guess one turn another customer's mail
 * off — a silent, invisible denial of a service someone paid for. The token is
 * the same shape the backup download uses (`backup-download-token.util.ts`):
 * an HMAC over the user id, domain-separated so a string signed for one
 * purpose can never be replayed against another.
 *
 * ── Why it never expires ──────────────────────────────────────────────────
 *
 * Every other signed link in this tree is short-lived because it grants access
 * to something. This one only ever turns broadcast mail OFF, and an unsubscribe
 * link a person finds in a year-old letter must still be the way out — an
 * expired one is a dead end at exactly the moment it matters. The scope is one
 * boolean on one user, so a leaked token can do nothing but stop mail to its
 * owner, which is what its owner would do anyway.
 *
 * The secret is `REZEIS_CRYPT_KEY`, the panel's master key. Changing it
 * invalidates links in already-delivered letters, whose readers then cannot
 * unsubscribe from that copy — the number of such letters is bounded by one
 * rotate, and every later letter carries a token the new key signs.
 */

/** Bumped if the payload shape ever changes; old tokens then stop verifying. */
const VERSION = 'v1';

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function deriveKey(secret: string): Buffer {
  return createHash('sha256').update(`rezeis-admin:broadcast-unsubscribe:${secret}`).digest();
}

function hmacOf(secret: string, payload: string): string {
  return base64url(createHmac('sha256', deriveKey(secret)).update(payload).digest());
}

/** The token for `userId`, or `null` when there is no key to sign with. */
export function signBroadcastUnsubscribeToken(
  userId: string,
  secret: string,
): string | null {
  if (userId.length === 0 || secret.length === 0) return null;
  const payload = `${VERSION}.${userId}`;
  return base64url(`${payload}.${hmacOf(secret, payload)}`);
}

/**
 * The user id the token was minted for, or `null` when it is not a token this
 * panel signed. Constant-time over the signature.
 */
export function verifyBroadcastUnsubscribeToken(
  token: string,
  secret: string,
): string | null {
  if (token.length === 0 || secret.length === 0) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(token.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {
    return null;
  }
  const lastDot = decoded.lastIndexOf('.');
  if (lastDot <= 0) return null;
  const payload = decoded.slice(0, lastDot);
  const signature = decoded.slice(lastDot + 1);
  if (!payload.startsWith(`${VERSION}.`)) return null;
  const userId = payload.slice(VERSION.length + 1);
  if (userId.length === 0) return null;

  const expected = hmacOf(secret, payload);
  const given = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length) return null;
  if (!timingSafeEqual(given, wanted)) return null;
  return userId;
}
