import { z } from 'zod';

import { parseCorsOrigins } from '../http/cors-origin';

const normalizeOptionalString = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  const v = value.trim();
  return v === '' ? undefined : v;
};

const envBoolean = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (value === undefined) return undefined;
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      // Blank value → fall back to the default instead of crashing the boot.
      // A common install mistake is leaving `WEBHOOK_ENABLED=` empty.
      if (normalized === '') return undefined;
      if (
        normalized === 'true' ||
        normalized === '1' ||
        normalized === 'yes' ||
        normalized === 'on'
      ) {
        return true;
      }
      if (
        normalized === 'false' ||
        normalized === '0' ||
        normalized === 'no' ||
        normalized === 'off'
      ) {
        return false;
      }
    }
    return value;
  }, z.boolean().default(defaultValue));

const webhookSecretPattern = /^[a-zA-Z0-9]{64,256}$/;

const environmentSchema = z
  .object({
    // ── Application ──────────────────────────────────────────────────────────
    NODE_ENV: z.preprocess(normalizeOptionalString, z.string().min(1).default('development')),
    REZEIS_DOMAIN: z.string().min(1).default('localhost'),
    REZEIS_HOST: z.string().min(1).default('0.0.0.0'),
    REZEIS_PORT: z.coerce.number().int().min(1).max(65535).default(8000),
    API_DOCS_ENABLED: envBoolean(false),
    REZEIS_EXTENSIONS_PREVIEW: envBoolean(false),
    ADMIN_CORS_ORIGINS: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),
    // Default `uniquelocal`: the panel almost always sits behind a local
    // reverse proxy (nginx/caddy on the same host / private network), so
    // trusting private + loopback hops lets `req.ip` resolve to the real
    // client address for rate-limiting, blocked-IP checks and audit. Public
    // proxy addresses are still NOT trusted, so a client cannot spoof
    // X-Forwarded-For. Set `disabled` only when the app is directly
    // internet-facing with no proxy in front.
    ADMIN_TRUST_PROXY: z.preprocess(
      normalizeOptionalString,
      z.enum(['disabled', 'loopback', 'linklocal', 'uniquelocal']).default('uniquelocal'),
    ),
    REZEIS_LOCALES: z.string().min(1).default('ru,en'),
    REZEIS_DEFAULT_LOCALE: z.string().min(1).default('ru'),
    REZEIS_CRYPT_KEY: z.string().min(32, 'REZEIS_CRYPT_KEY must be at least 32 characters'),
    /**
     * Optional override for the key that encrypts payment gateway credentials
     * at rest (API keys, signing secrets, RSA private keys in
     * `PaymentGateway.settings`). Left unset — the normal case — those secrets
     * are encrypted under `REZEIS_CRYPT_KEY` with a `payment-gateway` domain
     * separator, exactly like the TOTP / OAuth / AI-config secrets.
     *
     * Optional rather than required on purpose. `REZEIS_CRYPT_KEY` above is
     * already mandatory and fails the boot when absent, so key material always
     * exists and encryption can never silently degrade to storing plaintext —
     * `encryptSettingValue` throws instead of deriving a key from an empty
     * string. Making THIS variable mandatory would add a second hard boot
     * requirement that bricks every existing install on upgrade, which is not a
     * trade worth making on a live payments path for zero security gain.
     *
     * Set it when payment credentials need a rotation schedule of their own.
     * Rows written under the previous key stay readable (decryption tries both)
     * and are rewritten under this one on their next save. Min 32 characters,
     * matching the master key.
     */
    PAYMENT_GATEWAY_CRYPT_KEY: z.preprocess(
      normalizeOptionalString,
      z
        .string()
        .min(32, 'PAYMENT_GATEWAY_CRYPT_KEY must be at least 32 characters')
        .optional(),
    ),

    // ── Webhook ──────────────────────────────────────────────────────────────
    WEBHOOK_ENABLED: envBoolean(false),
    WEBHOOK_URL: z.preprocess(normalizeOptionalString, z.string().url().optional()),
    WEBHOOK_SECRET_HEADER: z.preprocess((value) => {
      const normalized = normalizeOptionalString(value);
      // WEBHOOK_SECRET_HEADER is an OPTIONAL integration secret (signs the
      // reiwa push channel + outbound webhooks). A malformed value must NOT
      // crash the whole panel — warn loudly so the operator fixes it. Core
      // secrets like REZEIS_CRYPT_KEY still fail closed.
      //
      // What dropping it here does and does NOT do: this schema's output is
      // consumed via ConfigService, and NOTHING reads this key that way. All
      // four consumers — webhook.config.ts, BotNotifierClient,
      // ReiwaCacheInvalidatorService and SystemHealthService — read
      // `process.env.WEBHOOK_SECRET_HEADER` directly, and Nest's
      // `assignVariablesToProcess` only fills in keys ABSENT from process.env,
      // so it never overwrites the raw malformed value. Signing therefore
      // continues with the value as typed. The warning below says exactly that
      // instead of the older text, which claimed signing was "DISABLED" — a
      // claim this preprocess step has no power to make good on. Making it true
      // by routing those reads through the config would silently kill the relay
      // of every install whose non-conforming secret currently matches reiwa's
      // (reiwa validates nothing), which is an outage traded for tidiness.
      if (typeof normalized === 'string' && !webhookSecretPattern.test(normalized)) {
        console.warn(
          '[env] WEBHOOK_SECRET_HEADER is set but is not 64–256 alphanumeric characters. ' +
            'It is NOT ignored: the reiwa push channel, outbound webhooks and the reiwa ' +
            'metrics panel all read it straight from the environment, so this exact value ' +
            'is still used for signing. Delivery keeps working only while reiwa\'s ' +
            'REZEIS_WEBHOOK_SECRET holds the byte-identical string, and every delivery ' +
            'fails signature verification the moment it does not. Replace it on BOTH sides ' +
            'with a conforming secret (`openssl rand -hex 32`), or leave it empty to ' +
            'disable signing.',
        );
        return undefined;
      }
      return normalized;
    }, z.string().regex(webhookSecretPattern).optional()),

    // ── Remnawave ────────────────────────────────────────────────────────────
    REMNAWAVE_HOST: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),
    REMNAWAVE_PORT: z.preprocess(
      normalizeOptionalString,
      z.coerce.number().int().min(1).max(65535).optional(),
    ),
    REMNAWAVE_TOKEN: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),
    REMNAWAVE_WEBHOOK_SECRET: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),

    // ── Database ─────────────────────────────────────────────────────────────
    DATABASE_HOST: z.string().min(1).default('localhost'),
    DATABASE_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
    DATABASE_NAME: z.string().min(1).default('rezeis'),
    DATABASE_USER: z.string().min(1).default('rezeis'),
    DATABASE_PASSWORD: z.string().min(1),
    DATABASE_ECHO: envBoolean(false),
    DATABASE_ECHO_POOL: envBoolean(false),
    // Optional: explicit Postgres connection-pool max. When unset/blank, the
    // pool is auto-sized to the container's memory budget (resource-profile.util).
    DATABASE_POOL_SIZE: z.preprocess(
      normalizeOptionalString,
      z.coerce.number().int().min(1).optional(),
    ),
    DATABASE_MAX_OVERFLOW: z.coerce.number().int().min(0).default(25),
    DATABASE_POOL_TIMEOUT: z.coerce.number().int().min(1).default(10),
    DATABASE_POOL_RECYCLE: z.coerce.number().int().min(1).default(3600),

    // ── Redis ────────────────────────────────────────────────────────────────
    REDIS_HOST: z.string().min(1).default('localhost'),
    REDIS_PORT: z.coerce.number().int().min(1).max(65535).default(6379),
    REDIS_NAME: z.coerce.number().int().min(0).default(0),
    REDIS_PASSWORD: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),

    /**
     * Which half of the runtime this process is. Set by `docker-compose.yml`
     * (`api` for the HTTP container, `worker` for the schedule/queue one);
     * absent means `all` — a single-container install that does everything.
     *
     * Validated here as well as in `process-role.util.ts` (`assertValidProcessRole`)
     * because a typo used to fall back to `all` with a warning nobody read, and
     * then two containers ran the same `@Cron` twice and both consumed every
     * queue.
     */
    RUID_PROCESS_ROLE: z.preprocess(
      normalizeOptionalString,
      z.enum(['api', 'worker', 'all']).optional(),
    ),

    // ── Backup ───────────────────────────────────────────────────────────────
    BACKUP_AUTO_ENABLED: envBoolean(true),
    BACKUP_INTERVAL_HOURS: z.coerce.number().int().min(1).default(24),
    BACKUP_MAX_KEEP: z.coerce.number().int().min(1).default(7),
    // `BACKUP_TIME`, `BACKUP_COMPRESSION` and `BACKUP_INCLUDE_LOGS` used to be
    // declared here and documented as operator switches, but nothing read them:
    // the schedule is an interval, not a clock time, the dump is always gzipped
    // and logs were never included. Declaring an env var makes it look wired.
    // Removed rather than implemented — the panel's own settings page already
    // owns interval and retention, and an operator's stray .env entries are
    // ignored (the schema is not strict) rather than breaking the boot.
    BACKUP_LOCATION: z.string().default('/app/data/backups'),
    BACKUP_SEND_ENABLED: envBoolean(false),
    BACKUP_SEND_CHAT_ID: z.preprocess(normalizeOptionalString, z.string().optional()),
    BACKUP_SEND_TOPIC_ID: z.preprocess(normalizeOptionalString, z.string().optional()),

    // ── Email (SMTP) ─────────────────────────────────────────────────────────
    EMAIL_ENABLED: envBoolean(false),
    EMAIL_HOST: z.preprocess(normalizeOptionalString, z.string().optional()),
    EMAIL_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    EMAIL_USERNAME: z.preprocess(normalizeOptionalString, z.string().optional()),
    EMAIL_PASSWORD: z.preprocess(normalizeOptionalString, z.string().optional()),
    EMAIL_FROM_ADDRESS: z.string().default('no-reply@rezeis.local'),
    // NO default, and that is load-bearing. `ConfigModule.forRoot({ validate })`
    // writes every validated value that is missing from `process.env` back into
    // it, so a default here is indistinguishable from an operator's choice by
    // the time the email resolver asks. The old `'Rezeis'` default therefore
    // put the panel's name in the sender of every customer letter and made the
    // brand fallback (`EmailDeliveryService.resolveSmtpConfig`) unreachable.
    EMAIL_FROM_NAME: z.preprocess(normalizeOptionalString, z.string().optional()),
    EMAIL_USE_TLS: envBoolean(true),
    EMAIL_USE_SSL: envBoolean(false),

    // ── Reiwa internal channel ───────────────────────────────────────────────
    /** Public base URL of reiwa (the user-facing edge). admin delivers
     * operator webhooks here (`POST <REIWA_URL>/api/v1/webhooks/rezeis`):
     * bot-config cache busts + per-user/broadcast notifications. reiwa-api
     * receives, verifies the signature, and relays to the bot internally —
     * the bot itself is never exposed. Same-VPS default points at the docker
     * service; split deploy uses the public https domain. Skipped when unset. */
    REIWA_URL: z.preprocess(normalizeOptionalString, z.string().url().default('http://reiwa:5000')),

    // ── Subscription page (rezeis-subpage) ───────────────────────────────────
    /** Base URL of rezeis-subpage. admin pushes a config cache-invalidate here
     * (`POST <REZEIS_SUBPAGE_URL>/internal/subpage-config/invalidate`) after any
     * subpage-config save, so branding/app changes appear immediately instead of
     * waiting for the subpage TTL. Same-VPS default points at the docker service;
     * split deploy uses the public https domain. Invalidate push is skipped when
     * unset (or when the secret below is unset). */
    REZEIS_SUBPAGE_URL: z.preprocess(normalizeOptionalString, z.string().url().optional()),
    /** Shared bearer secret for the subpage invalidate webhook. Must equal the
     * subpage's `REZEIS_SUBPAGE_WEBHOOK_SECRET`. Leave empty to disable the push
     * (the subpage still refreshes on its TTL). */
    REZEIS_SUBPAGE_WEBHOOK_SECRET: z.preprocess(
      normalizeOptionalString,
      z.string().min(16).optional(),
    ),

    /**
     * Per-partner HMAC secrets for PARTNER_TASK quest callbacks, as a JSON
     * object `{"<partnerSlug>":"<secret>"}`. Each secret signs that partner's
     * postback (`t=<sec>,v1=<hmac>` over `<t>.<rawBody>`). Malformed JSON is
     * tolerated (no partners configured) rather than crashing the panel; a
     * partner quest simply can't be created until its slug has a secret here.
     */
    QUEST_PARTNER_SECRETS: z.preprocess(normalizeOptionalString, z.string().optional()),

    // ── Update checker ───────────────────────────────────────────────────────
    /** Optional override for the panel `<owner>/<repo>` GitHub slug whose
     * `releases/latest` is compared against the running version. The upstream
     * repo is baked into the build as a default (see update-checker.service),
     * so leaving this unset still performs the check — set it only on a fork. */
    REZEIS_UPDATE_REPO: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),
    /** Optional override for the reiwa `<owner>/<repo>` GitHub slug. Defaults
     * are baked in; the Updates widget surfaces the latest reiwa release vs.
     * the version reiwa reports in over the internal channel. */
    REZEIS_REIWA_UPDATE_REPO: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),

    // ── OpenAI (AI Chat) ─────────────────────────────────────────────────────
    OPENAI_API_KEY: z.preprocess(normalizeOptionalString, z.string().trim().min(1).optional()),
    OPENAI_API_URL: z.preprocess(normalizeOptionalString, z.string().url().optional()),
    OPENAI_MODEL: z.string().trim().min(1).default('gpt-4o-mini'),
  })
  .superRefine((env, ctx) => {
    try {
      parseCorsOrigins(env.ADMIN_CORS_ORIGINS, {
        requireConfiguredOrigins: env.NODE_ENV === 'production',
      });
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        path: ['ADMIN_CORS_ORIGINS'],
        message: error instanceof Error ? error.message : 'Invalid ADMIN_CORS_ORIGINS value',
      });
    }

    // Remnawave webhooks fail closed in production without a secret (the
    // service refuses every unsigned payload). Warn loudly at boot so the gap
    // is obvious rather than surfacing only as a silently empty Activity Feed.
    // This is a warning, not a hard failure, to avoid bricking a panel that
    // simply doesn't use Remnawave webhooks — the runtime guard already
    // rejects spoofed traffic.
    if (env.NODE_ENV === 'production' && !env.REMNAWAVE_WEBHOOK_SECRET) {
      console.warn(
        '[env] REMNAWAVE_WEBHOOK_SECRET is not set in production — all incoming ' +
          'Remnawave webhooks will be REJECTED (fail-closed). Set it to the ' +
          "panel's WEBHOOK_SECRET_HEADER value to receive node/subscription events.",
      );
    }
  });

export type AppEnvironment = z.infer<typeof environmentSchema>;

/**
 * Validates and normalizes process environment variables.
 */
export function validateEnvironment(environmentVariables: Record<string, unknown>): AppEnvironment {
  return environmentSchema.parse(environmentVariables);
}

/**
 * Builds a PostgreSQL connection URL from individual DATABASE_* variables.
 */
export function buildDatabaseUrl(env: AppEnvironment): string {
  const password = encodeURIComponent(env.DATABASE_PASSWORD);
  return `postgresql://${env.DATABASE_USER}:${password}@${env.DATABASE_HOST}:${env.DATABASE_PORT}/${env.DATABASE_NAME}`;
}

/**
 * Builds a Redis connection URL from individual REDIS_* variables.
 */
export function buildRedisUrl(env: AppEnvironment): string {
  const auth = env.REDIS_PASSWORD ? `:${encodeURIComponent(env.REDIS_PASSWORD)}@` : '';
  return `redis://${auth}${env.REDIS_HOST}:${env.REDIS_PORT}/${env.REDIS_NAME}`;
}
