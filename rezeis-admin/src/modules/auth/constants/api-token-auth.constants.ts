export const API_TOKEN_JWT_TYPE = 'api_token';
export const API_TOKEN_JWT_AUDIENCE = 'rezeis-internal-api';
export const API_TOKEN_LAST_USED_TOUCH_INTERVAL_MS = 5 * 60 * 1000;
/**
 * Default lifetime, in days, of a newly issued API token.
 *
 * This was a hard 180 with no way to choose otherwise, which is long for a
 * monitoring token and short for an integration nobody wants to touch twice a
 * year. The value is still the default; the issue DTO can now override it
 * within `API_TOKEN_TTL_DAYS_MIN`..`API_TOKEN_TTL_DAYS_MAX`.
 */
export const API_TOKEN_TTL_DAYS = 180;
export const API_TOKEN_TTL_DAYS_MIN = 1;
export const API_TOKEN_TTL_DAYS_MAX = 730;
export const API_TOKEN_TTL_MS = API_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
export const API_TOKEN_JWT_EXPIRES_IN = `${API_TOKEN_TTL_DAYS}d`;
/**
 * How close to `expiresAt` the settings page starts warning.
 *
 * 30 days: long enough that an operator logging in fortnightly sees it before
 * the integration stops, short enough that a freshly issued 180-day token is
 * not flagged. The warning had no threshold before because there was no
 * warning — a token simply stopped authenticating, taking the cabinet and the
 * bot with it.
 */
export const API_TOKEN_EXPIRY_WARNING_DAYS = 30;
