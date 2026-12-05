import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
  Optional,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthProviderType } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { Request, Response } from 'express';

import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import type { RequestMetadataInterface } from '../../auth/interfaces/request-metadata.interface';
import { PasswordHashService } from '../../auth/services/password-hash.service';
import { extractRequestMetadata } from '../../auth/utils/request-metadata.util';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import {
  AuthProviderConfigInterface,
  OAuthLoginResult,
  PublicProviderInfo,
} from '../interfaces/oauth-provider.interface';
import { CryptoService } from '../services/crypto.service';
import { GitHubAuthService } from '../services/github-auth.service';
import { IMPLEMENTED_SIGN_IN_PROVIDERS, OAuthConfigService } from '../services/oauth-config.service';
import { OAuthLoginService } from '../services/oauth-login.service';
import { TelegramAuthService } from '../services/telegram-auth.service';
import { Public } from '../../../common/decorators/public.decorator';
import { PrismaService } from '../../../common/prisma/prisma.service';

/** Name of the short-lived CSRF nonce cookie set by `github/authorize`. */
const OAUTH_STATE_COOKIE = 'oauth_state';
/** Must match the `path` the cookie was written with, or `clearCookie` misses. */
const OAUTH_STATE_COOKIE_PATH = '/api/admin/oauth/github';

/**
 * Audience of the short-lived signed state that starts an ACCOUNT-LINKING
 * redirect.
 *
 * The login redirect keeps its double-submit cookie: the browser that began the
 * flow is the one that comes back. The linking flow starts from the panel
 * already authenticated, so the state has to carry `who is linking` as well —
 * a value the callback must be able to trust. A 5-minute JWT scoped to this
 * audience does both jobs: it is the CSRF nonce AND the proof of which admin
 * asked, and it needs no new table.
 */
const OAUTH_LINK_STATE_AUDIENCE = 'rezeis-admin:oauth-link';
const OAUTH_LINK_STATE_TTL = '5m';

// ── Public endpoints (no JWT required) ───────────────────────────────────────

@Controller('admin/oauth')
@Public()
export class OAuthPublicController {
  public constructor(
    private readonly configService: OAuthConfigService,
    private readonly telegramAuth: TelegramAuthService,
    private readonly githubAuth: GitHubAuthService,
    private readonly loginService: OAuthLoginService,
    /**
     * Used only to recognise a signed account-linking state. Optional so a
     * testing module that boots this controller for the sign-in routes alone
     * still resolves; without it the callback simply never takes the linking
     * branch.
     */
    @Optional() private readonly jwtService?: JwtService,
  ) {}

  /**
   * Returns enabled providers for the login page.
   */
  @Get('providers')
  public async getProviders(): Promise<PublicProviderInfo[]> {
    return this.configService.getEnabledProviders();
  }

  /**
   * Telegram Login Widget callback.
   * Receives signed data from the widget and verifies it.
   *
   * `totpCode` is optional and is OURS, not Telegram's. It is lifted out of
   * the body before verification because `verifyTelegramLogin()` recomputes
   * the widget's HMAC over every field except `hash`
   * (`telegram-auth.service.ts:86-105`) — an extra field would make a
   * perfectly good signature mismatch.
   *
   * 10/60 s, matching `PasskeyPublicController` above it — the closest sibling
   * this route has, since both are `@Public()` sign-in paths that end in a
   * signed admin JWT.
   *
   * It had no override, which was the worst instance of the whole defect
   * because this one is unauthenticated. Measured: 700 second-factor guesses
   * from one IP produced `{"401":600,"429":100}` with the first 429 at attempt
   * 601, and 600 of them reached `TwoFactorService.verifyForLogin` — six
   * hundred free TOTP guesses a minute against an account whose owner had
   * switched 2FA on precisely to prevent that. The attacker needed factor one
   * (control of the linked Telegram account) and this route sold them factor
   * two at 600/minute.
   *
   * The per-minute number is only the coarse half. The half that matters is
   * `LoginGuardService`, now called from `OAuthLoginService` so these failures
   * spend the same per-(login, ip) budget a mistyped password spends. That is
   * the control NIST SP 800-63B s5.2.2 is actually asking for — a cap on
   * CONSECUTIVE failures, which no per-minute ceiling can express.
   */
  @Post('telegram/login')
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  public async telegramLogin(
    @Body() data: Record<string, string>,
    @Req() request: Request,
  ): Promise<OAuthLoginResult> {
    const { totpCode, ...widgetData } = data;
    const profile = await this.telegramAuth.verifyTelegramLogin(widgetData);
    try {
      return await this.loginService.processOAuthLogin(profile, {
        totpCode: totpCode ?? null,
        requestMetadata: requestMetadata(request),
      });
    } catch (err) {
      // Same mapping as `admin-auth.controller.ts:132-144`, on purpose: one
      // wire contract for "2FA is on, ask for a code" whichever factor came
      // first.
      if (isTotpRequired(err)) throw buildTotpRequiredException();
      throw err;
    }
  }

  /**
   * GitHub OAuth2: redirect to GitHub authorization page.
   */
  @Get('github/authorize')
  public async githubAuthorize(
    @Res() res: Response,
  ): Promise<void> {
    // Generate cryptographically random state for CSRF protection
    const { randomBytes } = await import('node:crypto');
    const state = randomBytes(16).toString('hex');
    // Store state in a short-lived cookie for validation in callback
    res.cookie('oauth_state', state, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 300_000, // 5 minutes
      path: '/api/admin/oauth/github',
    });
    const url = await this.githubAuth.getAuthorizationUrl(state);
    res.redirect(url);
  }

  /**
   * GitHub OAuth2: callback from GitHub after user authorizes.
   *
   * 30/60 s — and the number is loose on purpose, because this route is NOT a
   * brute-force surface and treating it like one would hurt.
   *
   * It checks no guessable credential. There is no field to put a code in: the
   * browser arrives here from GitHub carrying `code` and `state`, and the 2FA
   * leg below cannot ask for anything, it can only refuse and send the operator
   * back to the sign-in form. The CSRF check is not an oracle either — the
   * caller sets both halves of the comparison, so a mismatch tells an attacker
   * only what they already knew. Nothing here gets closer to an account by
   * being repeated, so the tight limits used on the code-checking routes above
   * would buy exactly nothing.
   *
   * What a 429 would cost, on the other hand, is real. This is a redirect the
   * BROWSER follows, not a call the SPA makes: a refusal is not an error object
   * some `catch` turns into a message, it is the raw throttler body rendered as
   * a page, mid-sign-in, with the application never loaded and no way onward
   * but the back button. That is the worst-shaped failure in this file, and a
   * legitimate operator reaches it in exactly one request per sign-in.
   *
   * So why any override at all: the route makes an OUTBOUND call.
   * `handleCallback(code)` exchanges the code with GitHub, and an attacker can
   * mint themselves state cookies from `github/authorize` all day, so the
   * global 600/60 s let one address drive 600 token exchanges a minute at
   * GitHub's expense and ours. 30 caps that amplification twentyfold while
   * sitting an order of magnitude above anything a human sign-in can produce —
   * thirty sign-ins a minute from one address, which also leaves plenty of head
   * room for a whole office behind one NAT egress.
   *
   * Read the number as "no human can hit this", not as a security budget.
   */
  @Get('github/callback')
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  public async githubCallback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    // Validate CSRF state.
    //
    // This used to read `req.cookies?.['oauth_state']`. `req.cookies` is
    // populated by `cookie-parser`, which is not a dependency of this project
    // and is registered nowhere — so the value was ALWAYS `undefined`, the
    // comparison below always failed, and every GitHub callback answered 403.
    // GitHub login was dead, and the "CSRF protection" validated nothing
    // because it could not run.
    //
    // `readCookie()` reads the header the endpoint actually receives. No new
    // dependency for one cookie whose value is a hex nonce; it still prefers
    // `req.cookies` when something does populate it, so installing
    // `cookie-parser` later cannot break this route.
    // A linking redirect carries its own signed state (see
    // `OAUTH_LINK_STATE_AUDIENCE`). It is checked FIRST and, when valid, the
    // callback links instead of signing in: the state names the admin who
    // pressed "link", which is the half the login flow does not have.
    if (state) {
      const linkState = await this.readLinkState(state);
      if (linkState !== null) {
        if (linkState.provider !== AuthProviderType.GITHUB) {
          res.status(400).send('Unsupported provider for account linking');
          return;
        }
        const linkedProfile = await this.githubAuth.handleCallback(code);
        await this.loginService.linkProvider(linkState.adminId, linkedProfile);
        res.redirect(`/#oauth_linked=${encodeURIComponent(linkedProfile.providerType)}`);
        return;
      }
    }

    const storedState = readCookie(req, OAUTH_STATE_COOKIE);
    if (!state || !storedState || state !== storedState) {
      res.clearCookie(OAUTH_STATE_COOKIE, { path: OAUTH_STATE_COOKIE_PATH });
      res.status(403).send('Invalid OAuth state — possible CSRF attack');
      return;
    }
    res.clearCookie(OAUTH_STATE_COOKIE, { path: OAUTH_STATE_COOKIE_PATH });

    const profile = await this.githubAuth.handleCallback(code);
    let result: OAuthLoginResult;
    try {
      result = await this.loginService.processOAuthLogin(profile, {
        requestMetadata: requestMetadata(req),
      });
    } catch (err) {
      if (isTotpRequired(err)) {
        // Fixing the cookie above turns this route from "always 403" into a
        // working login path, so it has to demand the second factor from the
        // day it starts working — the two changes only make sense together.
        //
        // This leg carries no code and has nowhere to type one: it is a
        // browser redirect back from GitHub. Refusing IS honouring 2FA. The
        // reason travels in the fragment (never the query — same rule the
        // success branch below follows, so nothing lands in access logs) so
        // the SPA can say "finish signing in with your password and code"
        // instead of showing a blank screen. Completing the flow from here
        // would need a second-step screen in the SPA; see the fix report.
        res.redirect('/#oauth_error=totp_required');
        return;
      }
      throw err;
    }
    // Use hash fragment — NOT query param — so token is never sent to server/logged
    res.redirect(`/#oauth_token=${result.accessToken}`);
  }

  /**
   * Decodes a signed account-linking state, or `null` when `state` is not one.
   *
   * `verifyAsync` throws on a bad signature, an expired token or a different
   * audience; every one of those means "this is not a linking state", and the
   * callback then falls through to the ordinary CSRF-cookie path instead of
   * turning a stale link attempt into a 500.
   */
  private async readLinkState(
    state: string,
  ): Promise<{ readonly adminId: string; readonly provider: AuthProviderType } | null> {
    if (!this.jwtService) return null;
    try {
      const payload = await this.jwtService.verifyAsync<{
        sub?: unknown;
        purpose?: unknown;
        provider?: unknown;
      }>(state, { audience: OAUTH_LINK_STATE_AUDIENCE });
      if (
        payload.purpose !== 'oauth_link' ||
        typeof payload.sub !== 'string' ||
        typeof payload.provider !== 'string'
      ) {
        return null;
      }
      return { adminId: payload.sub, provider: payload.provider as AuthProviderType };
    } catch {
      return null;
    }
  }
}

// ── Admin-only endpoints (JWT required) ──────────────────────────────────────

@Controller('admin/oauth/config')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
export class OAuthConfigController {
  public constructor(
    private readonly configService: OAuthConfigService,
    private readonly cryptoService: CryptoService,
  ) {}

  /**
   * Returns all provider configurations (admin view).
   */
  @Get()
  @RequirePermission('auth_providers', 'view')
  public async getAllConfigs(): Promise<AuthProviderConfigInterface[]> {
    return this.configService.getAllConfigs();
  }

  /**
   * Updates a provider configuration.
   */
  @Put(':type')
  @RequirePermission('auth_providers', 'edit')
  public async updateConfig(
    @Param('type') type: AuthProviderType,
    @Body() body: UpdateProviderConfigDto,
  ): Promise<AuthProviderConfigInterface> {
    // Encrypt client secret if provided
    const data: Record<string, unknown> = { ...body };
    if (body.clientSecret !== undefined && body.clientSecret !== null) {
      data['clientSecretEnc'] = this.cryptoService.encrypt(body.clientSecret);
      delete data['clientSecret'];
    } else {
      delete data['clientSecret'];
    }

    return this.configService.updateConfig(type, data as Parameters<typeof this.configService.updateConfig>[1]);
  }
}

// ── Linked accounts management (JWT required) ────────────────────────────────

/** Body of `POST /admin/oauth/links/:type/authorize`. */
class StartOAuthLinkDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  public password!: string;
}

@Controller('admin/oauth/links')
@UseGuards(AdminJwtAuthGuard)
export class OAuthLinksController {
  public constructor(
    private readonly loginService: OAuthLoginService,
    private readonly passwordHashService: PasswordHashService,
    private readonly githubAuth: GitHubAuthService,
    private readonly jwtService: JwtService,
    private readonly prismaService: PrismaService,
  ) {}

  /**
   * Returns linked OAuth providers for the current admin.
   */
  @Get()
  public async getLinkedProviders(@Req() req: Request) {
    const admin = req.user as { id: string };
    return this.loginService.getLinkedProviders(admin.id);
  }

  /**
   * Starts a manual account-linking redirect.
   *
   * The provider identity is NEVER accepted from the client: pressing "link"
   * only gets the operator an authorize URL, the provider redirects back
   * carrying its own signed identity, and `github/callback` links THAT to the
   * admin named inside the state JWT. That is why the dead `linkProvider`
   * method could sit here unused without being an account-takeover hole — an
   * endpoint taking `{providerUserId}` would have been one.
   *
   * Re-authentication is the current password: linking is exactly the moment an
   * attacker holding a live session would attach their own GitHub account and
   * keep coming back without the password.
   */
  @Post(':type/authorize')
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  public async startLinkAuthorization(
    @Req() req: Request,
    @Param('type') type: AuthProviderType,
    @Body() dto: StartOAuthLinkDto,
  ): Promise<{ readonly url: string }> {
    const admin = req.user as { id: string };
    if (!IMPLEMENTED_SIGN_IN_PROVIDERS.has(type)) {
      throw new BadRequestException('This provider cannot be used to sign in yet');
    }
    if (type !== AuthProviderType.GITHUB) {
      throw new BadRequestException('This provider does not support account linking yet');
    }
    const adminRow = await this.prismaService.adminUser.findUnique({
      where: { id: admin.id },
      select: { id: true, passwordHash: true, isActive: true },
    });
    if (!adminRow || !adminRow.isActive) {
      throw new UnauthorizedException('Admin account is inactive');
    }
    const passwordValid = await this.passwordHashService.verifyPassword({
      plainTextPassword: dto.password,
      passwordHash: adminRow.passwordHash,
    });
    if (!passwordValid) {
      throw new UnauthorizedException('Invalid password');
    }
    const state = await this.jwtService.signAsync(
      { sub: adminRow.id, purpose: 'oauth_link', provider: type },
      { expiresIn: OAUTH_LINK_STATE_TTL, audience: OAUTH_LINK_STATE_AUDIENCE },
    );
    return { url: await this.githubAuth.getAuthorizationUrl(state) };
  }

  /**
   * Unlinks a provider from the current admin.
   */
  @Delete(':type')
  public async unlinkProvider(
    @Req() req: Request,
    @Param('type') type: AuthProviderType,
  ) {
    const admin = req.user as { id: string };
    await this.loginService.unlinkProvider(admin.id, type);
    return { ok: true };
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const UNKNOWN_REQUEST_METADATA: RequestMetadataInterface = {
  requestId: null,
  remoteAddress: null,
  userAgent: null,
};

/**
 * Request metadata for the fail2ban counter, guarded the same way
 * `passkey.controller.ts` guards it — one idiom for one job, and its comment
 * carries the full reasoning.
 *
 * The short version: every field here is telemetry, never authority. It is the
 * key `LoginGuardService` groups failures by and the user agent on the attempt
 * row, and nothing downstream makes a trust decision from it. So a caller
 * holding a request object without `headers`/`socket` must degrade to
 * "unknown" rather than turn a sign-in into a 500 — which is not hypothetical:
 * adding the unguarded call broke seven assertions in
 * `oauth-github-callback-csrf-cookie.spec.ts`, every one of them a hand-built
 * request, and a 500 there would have replaced a working GitHub sign-in with a
 * server error for anyone whose request did not look exactly like Express's.
 *
 * `extractRequestMetadata` is still the only thing that derives the address:
 * it is where the trust-proxy-aware resolution lives, and re-deriving it here
 * is precisely the mistake its own comment warns about — a spoofable
 * `X-Forwarded-For` bypassing the counter, or auto-banning a victim's real IP.
 */
function requestMetadata(request: Request): RequestMetadataInterface {
  const partial = request as Partial<Request>;
  if (partial.headers === undefined || partial.socket === undefined) {
    return UNKNOWN_REQUEST_METADATA;
  }
  return extractRequestMetadata(request);
}

/**
 * Reads one cookie off the request.
 *
 * Prefers `request.cookies` when a parser middleware has populated it, and
 * falls back to the raw `Cookie:` header otherwise — which is the only reason
 * this endpoint works at all, since nothing in this app populates
 * `request.cookies`.
 */
function readCookie(request: Request, name: string): string | null {
  const parsed = (request as { cookies?: Record<string, unknown> }).cookies;
  const fromParser = parsed?.[name];
  if (typeof fromParser === 'string' && fromParser.length > 0) return fromParser;

  const header = request.headers?.cookie;
  if (typeof header !== 'string' || header.length === 0) return null;
  for (const pair of header.split(';')) {
    const separator = pair.indexOf('=');
    if (separator === -1) continue;
    if (pair.slice(0, separator).trim() !== name) continue;
    let value = pair.slice(separator + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    try {
      return decodeURIComponent(value);
    } catch {
      // A cookie value that is not valid percent-encoding is returned as sent.
      // The state nonce is hex, so this only ever protects against a stray
      // cookie from elsewhere on the domain crashing the callback.
      return value;
    }
  }
  return null;
}

/**
 * True for the soft "2FA is on, ask for a code" signal thrown by
 * `OAuthLoginService`. The message is the bare string `totp_required`, exactly
 * as `AdminAuthService.loginAdmin()` throws it.
 */
function isTotpRequired(err: unknown): boolean {
  return (
    err instanceof UnauthorizedException &&
    (err.getResponse() as { message?: string }).message === 'totp_required'
  );
}

/**
 * The wire shape the sign-in form understands. `code` must stay spelled
 * `totp_required`: `AdminSafeExceptionFilter` forwards only codes listed in
 * `SAFE_PRODUCT_CODES`, and `sign-in-page.tsx` compares against that literal.
 */
function buildTotpRequiredException(): UnauthorizedException {
  return new UnauthorizedException({
    statusCode: 401,
    code: 'totp_required',
    message: 'Two-factor authentication required',
  });
}

// ── DTO ──────────────────────────────────────────────────────────────────────

interface UpdateProviderConfigDto {
  isEnabled?: boolean;
  displayName?: string;
  clientId?: string | null;
  clientSecret?: string | null;
  frontendDomain?: string | null;
  backendDomain?: string | null;
  authorizationUrl?: string | null;
  tokenUrl?: string | null;
  realm?: string | null;
  providerDomain?: string | null;
  usePkce?: boolean;
  allowedEmails?: string[];
  allowedTelegramIds?: string[];
}
