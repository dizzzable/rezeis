import { z } from 'zod';

export const ref = z.string().min(1).max(96).regex(/^[A-Za-z0-9_-]+$/);
export const attemptIdSchema = z.string().min(22).max(512).regex(/^[A-Za-z0-9_-]+$/);
export const dateTime = z.string().datetime({ offset: true });
export const generation = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

const attemptSchema = z.discriminatedUnion('status', [
  z.strictObject({
    attemptId: attemptIdSchema,
    status: z.literal('pending'),
    comparisonCode: z.string().regex(/^[0-9]{6}$/),
    expiresAt: dateTime,
    intentId: attemptIdSchema.optional(),
    installationLabel: z.string().min(1).max(64).refine((value) => [...value].every((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code >= 32 && (code < 127 || code > 159) && (code < 0x202a || code > 0x202e)
        && (code < 0x2066 || code > 0x2069);
    })).optional(),
  }),
  z.strictObject({ attemptId: attemptIdSchema, status: z.literal('confirmed'), expiresAt: dateTime }),
  z.strictObject({ attemptId: attemptIdSchema, status: z.literal('activated'), bindingId: ref, generation }),
  z.strictObject({ attemptId: attemptIdSchema, status: z.literal('revoked'), bindingId: ref, generation, revokedAt: dateTime, purgeAt: dateTime }),
]);

const bindingSchema = z.strictObject({
  bindingId: ref,
  generation,
  scopeVersion: generation,
  subscriberRef: ref,
  subscriptionRefs: z.array(ref).min(1).max(100).refine((values) => new Set(values).size === values.length),
  grants: z.array(z.enum(['inbox', 'renew', 'support', 'cabinet', 'full_cabinet'])).min(1).max(5)
    .refine((values) => new Set(values).size === values.length),
  status: z.enum(['active', 'revoked', 'expired', 'suspended']),
});

export type NeixAttempt = z.infer<typeof attemptSchema>;
export type NeixBinding = z.infer<typeof bindingSchema>;

const confirmationSchema = z.strictObject({
  attemptId: attemptIdSchema,
  subscriberRef: ref,
  subscriptionRefs: z.array(ref).min(1).max(100).refine((ids) => new Set(ids).size === ids.length),
  grants: bindingSchema.shape.grants,
});
const callbackSchema = z.strictObject({
  redirectUri: z.string().max(1024),
  issuer: z.string().max(2048),
  code: attemptIdSchema,
  state: attemptIdSchema,
  expiresAt: dateTime,
  codeExpiresIn: z.number().int().min(1).max(60),
});
export type NeixConfirmation = z.infer<typeof confirmationSchema>;
export interface NeixCallbackPolicy {
  issuer: string;
  httpsRedirects: readonly string[];
  loopbackPath?: string;
}

/** Only an exact registered HTTPS address or a port on the registered native loopback path. */
export function callbackLocation(raw: unknown, policy: NeixCallbackPolicy, now: number): string {
  const callback = callbackSchema.safeParse(raw);
  if (callback.success) {
    const { redirectUri, issuer, expiresAt, code, state } = callback.data;
    const url = URL.canParse(redirectUri) ? new URL(redirectUri) : null;
    const ttl = Date.parse(expiresAt) - now;
    if (url && !url.search && !url.hash && !url.username && !url.password && url.href === redirectUri &&
        issuer === policy.issuer && issuer.startsWith('https://') && URL.canParse(issuer) &&
        new URL(issuer).origin === issuer && ttl > 0 && ttl <= 60_000 &&
        ((url.protocol === 'https:' && policy.httpsRedirects.includes(redirectUri)) ||
         (url.origin === 'http://127.0.0.1:' + url.port && Number(url.port) > 0 && url.pathname === policy.loopbackPath))) {
      url.search = new URLSearchParams({ code, state, issuer }).toString();
      return url.href;
    }
  }
  throw new NeixConnectFailure(502, 'invalid_callback');
}

export interface NeixConnectRequest {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly permission: 'bindings:attempts:read' | 'bindings:read' | 'bindings:write' |
    'sso:consume' | 'events:write' | 'receipts:write' | 'receipts:read' | 'changes:read';
  readonly body?: Readonly<Record<string, unknown>>;
  readonly cache: 'no-store';
}

export interface NeixConnectResponse {
  readonly status: number;
  readonly body: unknown;
}

export type NeixConnectTransport = (request: NeixConnectRequest) => Promise<NeixConnectResponse>;

export class NeixConnectFailure extends Error {
  constructor(readonly status: number, readonly code: string) {
    super('NEIX Connect request failed');
  }
}

export function readResponse<T>(
  response: NeixConnectResponse, parse: (value: unknown) => { success: boolean; data?: T }, expected = 200,
): T {
  if (response.status !== expected) {
    const error = z.strictObject({ code: z.string(), requestId: ref, retryAfterSeconds: z.number().int().optional(), expectedRevision: generation.optional() })
      .safeParse(response.body);
    if (error.success) throw new NeixConnectFailure(response.status, error.data.code);
    throw new NeixConnectFailure(response.status, 'invalid_response');
  }
  const result = parse(response.body);
  if (!result.success || result.data === undefined) throw new NeixConnectFailure(response.status, 'invalid_response');
  return result.data;
}

/** Backend-only seam; the caller supplies an authenticated transport, never a browser or plugin. */
export class NeixConnectAttemptClient {
  constructor(readonly transport: NeixConnectTransport) {}

  async lookup(attemptId: string): Promise<NeixAttempt> {
    const id = attemptIdSchema.parse(attemptId);
    const attempt = readResponse(await this.transport({
      method: 'POST',
      path: '/sdk/v1/connect/bindings/attempts/lookup',
      permission: 'bindings:attempts:read',
      cache: 'no-store',
      body: { attemptId: id },
    }), (value) => attemptSchema.safeParse(value));
    if (attempt.attemptId !== id) throw new NeixConnectFailure(200, 'invalid_response');
    return attempt;
  }

  async confirm(input: NeixConfirmation, policy: NeixCallbackPolicy): Promise<string> {
    const response = await this.transport({
      method: 'POST',
      path: '/sdk/v1/connect/bindings/confirm',
      permission: 'bindings:write',
      cache: 'no-store',
      body: confirmationSchema.parse(input),
    });
    const callback = readResponse(response, (value) => callbackSchema.safeParse(value));
    return callbackLocation(callback, policy, Date.now());
  }

  async revoke(bindingId: string, version: number) {
    const revoked = z.strictObject({
      bindingId: ref, generation, revokedAt: dateTime, status: z.literal('revoked'),
    });
    const result = await this.transport({
      method: 'POST', path: '/sdk/v1/connect/bindings/' + ref.parse(bindingId) + '/revoke',
      permission: 'bindings:write', cache: 'no-store', body: { generation: generation.parse(version) },
    });
    const reply = readResponse(result, (raw) => revoked.safeParse(raw));
    if (reply.bindingId !== bindingId || reply.generation !== version) throw new NeixConnectFailure(502, 'invalid_response');
  }

  async activeBinding(attempt: { bindingId: string; generation: number }): Promise<NeixBinding> {
    const binding = readResponse(await this.transport({
      method: 'GET',
      path: `/sdk/v1/connect/bindings/${encodeURIComponent(attempt.bindingId)}`,
      permission: 'bindings:read',
      cache: 'no-store',
    }), (value) => bindingSchema.safeParse(value));
    if (binding.bindingId !== attempt.bindingId || binding.generation !== attempt.generation || binding.status !== 'active') {
      throw new NeixConnectFailure(200, 'inactive_binding');
    }
    return binding;
  }
}
