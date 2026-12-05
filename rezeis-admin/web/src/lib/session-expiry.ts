/**
 * Reads the expiry instant out of an admin access token.
 *
 * The panel issues a signed JWT whose `exp` claim is the session lifetime the
 * server configured (`REZEIS_ADMIN_SESSION_TTL`). The SPA used to receive
 * `expiresIn` in the login response and never read it, so an operator had no
 * warning before being dropped on the next request. Reading `exp` from the token
 * itself also works for a token restored from storage, where the login response
 * is long gone.
 *
 * This is NOT a verification step and must never be treated as one: the
 * signature is checked by the server on every request. It is only good enough to
 * schedule a local reminder.
 *
 * Returns `null` for anything that is not a three-part JWT with a numeric `exp`.
 */
export function readTokenExpiryMs(token: string): number | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    const payload: unknown = JSON.parse(atob(padded))
    if (typeof payload !== 'object' || payload === null) return null
    const exp = (payload as { exp?: unknown }).exp
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null
  } catch {
    return null
  }
}
