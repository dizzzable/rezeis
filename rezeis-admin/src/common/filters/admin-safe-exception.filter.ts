import { STATUS_CODES } from 'node:http';

import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Request, Response } from 'express';

import { isSafeRequestId, sanitizePath } from './filter-utils';

interface SafeErrorResponse {
  timestamp: string;
  path: string;
  requestId: string | null;
  statusCode: number;
  message: string | string[];
  errorCode: string;
  /**
   * Stable product code from intentional HttpException bodies
   * (`{ code: 'SUBSCRIPTION_LIMIT_REACHED', message: '...' }`). Allowlisted —
   * never forwards arbitrary exception fields.
   */
  code?: string;
  /** Only a known SDK 3.3 category and its configured byte ceiling on a 413. */
  kind?: string;
  limit?: number;
  /**
   * Which credential a re-authentication refusal is asking for. Carried only
   * by the codes in `CODES_CARRYING_REAUTH_FACTOR`, and only with one of the
   * two literal values below — see `extractSafeReauthFactor`.
   */
  factor?: SafeReauthFactor;
  /**
   * Per-row refusals for a document the operator submitted whole. Carried only
   * by the codes in `CODES_CARRYING_ISSUES` — see `extractSafeIssues`.
   */
  issues?: readonly SafeIssue[];
  /**
   * When a temporary refusal ends, as an ISO-8601 instant. Carried only by the
   * codes in `CODES_CARRYING_HOLD_UNTIL` — see `extractSafeHoldUntil`.
   */
  holdUntil?: string;
  /**
   * The operator's minimum partner withdrawal, in minor units. Carried only by
   * the codes in `CODES_CARRYING_MIN_WITHDRAWAL_AMOUNT` — see
   * `extractSafeMinWithdrawalAmount`.
   */
  minWithdrawalAmount?: number;
  /**
   * Why a refusal was made, where the client answers the reasons differently.
   * Carried only by the codes in `CODES_CARRYING_REASON`, and only with one of
   * the values in `SAFE_REFUSAL_REASONS` — see `extractSafeReason`.
   */
  reason?: string;
  /**
   * What a refused deletion names, counted per kind. Carried only by the codes
   * in `CODES_CARRYING_BLOCKED_BY`, and only as the keys in
   * `SAFE_BLOCKED_BY_KEYS` with whole non-negative counts — see
   * `extractSafeBlockedBy`.
   */
  blockedBy?: Readonly<Record<string, number>>;
  error?: string;
}

/**
 * The complete set of credentials the panel can demand a second time. Declared
 * as a union rather than `string` so widening it is an edit somebody has to
 * make on purpose, not a value that arrives from an exception body.
 */
type SafeReauthFactor = 'totp' | 'password';

/**
 * One refused row of a submitted document: where it is, and what is wrong with
 * it. Both halves are rebuilt from validated primitives, never the objects the
 * exception body carried — see `extractSafeIssues`.
 */
interface SafeIssue {
  readonly path: string;
  readonly message: string;
}

const GENERIC_INTERNAL_ERROR_MESSAGE = 'Internal server error';
const GENERIC_INTERNAL_ERROR_CODE = 'INTERNAL_SERVER_ERROR';
/**
 * Product codes that BFF/SPA may branch on. Only these survive the safe filter
 * when thrown as `new BadRequestException({ code, message })`.
 *
 * EXPORTED so the two-set rule below can be checked mechanically instead of
 * remembered — the same reason `SAFE_PRODUCT_MESSAGES` is exported. Read-only
 * at the type level: this is the filter's allowlist, not a registry anything
 * else may add to at runtime.
 */
export const SAFE_PRODUCT_CODES: ReadonlySet<string> = new Set<string>([
  'EXTENSION_INVALID',
  'EXTENSION_CONFLICT',
  'EXTENSION_REVIEW_EXPIRED',
  'EXTENSION_UNSUPPORTED',
  'EXTENSION_GRANTS_REQUIRED',
  'EXTENSION_LIMIT',
  'EXTENSION_PACKAGE_LIMIT',
  'EXTENSION_UPLOAD_BUSY',
  'EXTENSION_RECOVERY',
  'EXTENSION_LAYOUT_OCCUPIED',
  'EXTENSION_ENTRY_OCCUPIED',
  'EXTENSION_PANEL_VERSION',
  'EXTENSION_FIX_OCCUPIED',
  'EXTENSION_DISABLE_FIRST',
  'EXTENSION_SETTINGS',
  'EXTENSION_KIND',
  'SUBSCRIPTION_LIMIT_REACHED',
  // Its sibling at the same draft guard: the buyer holds a trial, so the
  // purchase has to UPGRADE it rather than create a subscription. The cabinet
  // answers it by re-reading the subscriptions and pricing the conversion; as
  // an untyped 400 the buyer would only be told the payment failed.
  'TRIAL_UPGRADE_REQUIRED',
  'REGISTRATION_DISABLED',
  'INVITE_REQUIRED',
  // Sits with its two neighbours above for the same reason: all three are
  // registration refusals at 403, and without the code the BFF cannot tell
  // them apart. Collapsed into one message, "accept the terms" reaches the
  // visitor as "registration is disabled" — false whenever registration is in
  // fact enabled, and nothing they can act on.
  'LEGAL_CONSENT_REQUIRED',
  'SERVICE_RESTRICTED',
  'PURCHASES_DISABLED',
  'GATEWAY_CALLBACK_CHANGED',
  'GATEWAY_LIMITS_INVALID',
  'GATEWAY_AMOUNT_BELOW_MIN',
  'GATEWAY_AMOUNT_ABOVE_MAX',
  'GATEWAY_LIMITS_CURRENCY_CHANGED',
  'PAYMENT_DRAFT_QUOTE_NOT_ELIGIBLE',
  // The one ineligible quote a client answers differently: the plan or its term
  // is no longer offered, so the cabinet drops its stale plan list and sends the
  // subscriber back to choose. Under the shared code above that answer also met
  // refusals that are not about the list (a paid trial the buyer cannot claim is
  // still listed) and looped. Thrown by `PaymentsTransactionsService`; its spec
  // checks the code through this filter.
  'PAYMENT_DRAFT_PLAN_NOT_AVAILABLE',
  'PAYMENT_DRAFT_TRIAL_UNSUPPORTED',
  // «для автоматического списания» refused for this purchase (a promo price,
  // kopecks, a term the provider has no period for, add-ons, several
  // subscriptions, or approval switched off since the list loaded). The cabinet
  // answers it by offering the ordinary payment — except for the one reason
  // that asks the opposite, which is why its reason rides along
  // (`CODES_CARRYING_REASON`). `provider-subscription-terms.util.ts`.
  'AUTOPAY_NOT_AVAILABLE_FOR_PURCHASE',
  'PARTNER_BALANCE_DISABLED',
  'PARTNER_BALANCE_NOT_AVAILABLE',
  // An add-on paid from the partner balance (`PartnerBalancePaymentService.payAddOn`):
  // the balance does not cover it, the same press is still being paid, or the
  // add-on could not be delivered and nothing was taken. The cabinet words each
  // in the subscriber's language; fixed labels that carry no amount.
  'INSUFFICIENT_PARTNER_BALANCE',
  'PARTNER_BALANCE_PAYMENT_IN_PROGRESS',
  'ADDON_NOT_DELIVERABLE',
  'USER_DELETE_PROTECTED_HISTORY',
  // Its nearest neighbour, and here for the same reason: both are deletions
  // refused on the STATE OF THE DATA rather than on the request, both are 409,
  // and a 409 without a code is indistinguishable from every other conflict the
  // panel can answer with. This one refuses because the subscription's stored
  // Remnawave identity is not a 3.x numeric id (a 2.x uuid), so a deletion
  // would remove whatever the address fallback resolves to instead of the
  // profile the row was written for. The operator's next action is specific —
  // link the subscription to its numeric id («Подписки» → «Инструменты» →
  // «Подписки без привязки к Remnawave»), then delete again — and stripped of
  // the code the SPA can only offer a retry, which presses the same refusal a
  // second time.
  'SUBSCRIPTION_DELETE_STALE_PANEL_LINK',
  // The same refusal on the DEVICE verb, and a separate code rather than a
  // second use of the one above because a client BRANCHES on it and the two
  // branches differ. `deletePanelUserDevice` addresses its owner through the
  // identical `panelUserAddress` fallback, so a stale 2.x identity unbinds a
  // device belonging to whichever account is live at that address. What the
  // client has to say afterwards is not what the subscription
  // refusal says: the subscription is intact and it is the DEVICE that is still
  // bound, so the follow-up is "revoke it again after the repair", not "delete
  // it again". Sharing the code would put subscription-deletion copy on a
  // device dialog and offer the wrong retry.
  //
  // It is raised at three call sites across TWO audiences — the operator panel
  // and the reiwa cabinet — with one code and two sentences; the code is what
  // each client branches on, and the sentence is the fallback for a build that
  // does not know the code yet. Stripped of the code, the cabinet would print
  // an untyped 409 and the customer would be invited to press revoke again.
  'SUBSCRIPTION_DEVICE_DELETE_STALE_PANEL_LINK',
  // The same refusal on the REGENERATE verb, and a THIRD code for the same
  // reason the second one exists: a client branches on it and the branches
  // differ. `regeneratePanelUserSubscription` addresses its target through the
  // identical `panelUserAddress` fallback, so a stale 2.x identity rotates the
  // subscription short uuid of whichever account is live at that address —
  // and unlike the other two, that is IRREVERSIBLE: every
  // client link the real customer holds dies at once, the panel cannot re-issue
  // the old value, and nothing here ever held it in a restorable form.
  //
  // What the client has to say is the OPPOSITE of what a successful
  // regeneration means: the links were NOT rotated and all of them still work,
  // so the follow-up is "regenerate again after the repair" — not "delete it
  // again", not "revoke it again". Stripped of the code the cabinet prints an
  // untyped 409 and invites the customer to press regenerate a second time,
  // which presses the same refusal, and the one fact they needed — that the
  // link they wanted rotated is still live — is never said at all.
  'SUBSCRIPTION_REGENERATE_STALE_PANEL_LINK',
  // A Remnawave 2.x panel, refused on every path: the old adapter's throwing
  // senders raise `RemnawavePanelTooOldError` with this code before any
  // request goes out. The sentence beside it («Обновите панель до 3.x») is
  // Russian and passes the scrub; stripped of the code, the SPA could not tell
  // "upgrade your panel" from any other 502 and would offer a retry that can
  // never succeed. `LEGACY_PANEL_REFUSAL_CODE` in `panel-transport.ts`.
  'REZEIS_PANEL_TOO_OLD',
  // The two paid-trial refusals ask the buyer for opposite things — one is
  // final, the other is resolvable by abandoning their own unfinished
  // checkout. Without both here the filter strips the code and the BFF can
  // only report a generic failure, which is the very confusion these codes
  // were split apart to end.
  'TRIAL_ALREADY_USED',
  'TRIAL_PENDING_CHECKOUT_STALE',
  // Abandon refusals. Both mean "not now, and here is why" — collapsed into an
  // untyped 400 the buyer would just see a cancel button that does nothing.
  'PAYMENT_ALREADY_AT_PROVIDER',
  'PAYMENT_PROVIDER_CREATE_IN_FLIGHT',
  // The three renewal-checkout outcomes the reiwa BFF maps in
  // `api/routes/payments-errors.ts` (`RENEWAL_ERROR_MESSAGES`). It reads the
  // `code` field off the upstream body and nothing else, so a stripped code
  // is not a degraded message — it is a different one, or none at all.
  //
  // `QUOTE_CHANGED` and `IDEMPOTENCY_KEY_CONFLICT` are both 409, and the BFF
  // falls back to QUOTE_CHANGED for *any* untyped 409. So the key conflict
  // did not go missing; it arrived wearing the other one's name and told the
  // buyer to refresh a quote that was never the problem, while the retry key
  // that actually blocked them stayed bound to someone else's renewal.
  //
  // `PROVIDER_CHECKOUT_CREATION_UNRESOLVED` is worse, because it is 503: no
  // fallback catches it, the BFF finds no contract and reports a generic
  // "failed to create renewal checkout". The one thing that warning exists to
  // say — the payment may already exist at the provider, check before
  // retrying — never reached the buyer at all, and a blind retry can charge
  // them twice. The filter reads the code independently of status, so 503
  // carries it exactly as 401 and 409 do; the allowlist was the only gate.
  'QUOTE_CHANGED',
  'IDEMPOTENCY_KEY_CONFLICT',
  'PROVIDER_CHECKOUT_CREATION_UNRESOLVED',
  // The fourth renewal refusal, missed twice over: it was thrown as a bare
  // string, so there was no code for this list to forward, and it was not
  // here. The cabinet saw an untyped 400 and answered its buyer 500 "Failed to
  // create renewal checkout" — a server fault, for a refusal that means the
  // reviewed terms no longer hold (usually a plan withdrawn between review and
  // Pay). With the code the BFF answers a typed conflict and the renewal page
  // re-prices the review. Thrown by `renewalItemNotPriceable()`.
  'RENEWAL_ITEM_NOT_PRICEABLE',
  // The renewal of a subscription with no end date, refused by every checkout
  // before money is asked (`lifetime-renewal.util.ts`): the combined renewal,
  // its keyed replay, and the single draft (a gateway or the partner balance).
  // The cabinet says «Подписка бессрочная — продлевать не нужно»; stripped of
  // the code it could only report a failed payment. Thrown by
  // `subscriptionIsLifetime()`.
  'SUBSCRIPTION_IS_LIFETIME',
  // «Доп. услуги» → «Настройки»: a switch a line in `.env` decides, and a
  // switch-off sent without its confirmation (`AddOnSwitchesService`). The page
  // prevents both and names each in its own words when one reaches it anyway.
  'ADD_ON_SWITCH_SET_IN_ENV',
  'ADD_ON_SWITCH_OFF_NOT_CONFIRMED',
  // The same page's «Часовой пояс Remnawave»: a zone name this runtime does not
  // know (`remnawave-time-zone.ts`), refused before anything is written.
  'ADD_ON_TIME_ZONE_INVALID',
  // The panel's own second-factor pivot, and the only entry here that is not
  // SCREAMING_SNAKE: the label is the wire value the sign-in form compares
  // against, so it is spelled the way the client reads it, not the way the
  // neighbours are spelled. Do not 'tidy' the case.
  //
  // Without it the filter strips the code from the 401 the login endpoint
  // returns when 2FA is on and no code was supplied. The form then never
  // reaches its second step, and every operator who enabled 2FA is locked
  // out of the panel with no way in.
  'totp_required',
  // The same lesson as `totp_required` above, on the path nobody re-read it
  // for. Enrolling a passkey now demands a factor the bearer token does not
  // carry, and the refusal is a 401 — the one status the SPA's axios
  // interceptor also spends on "your session is over". Stripped of its code
  // the two are indistinguishable on the wire, so the operator who opens the
  // enrol dialog is thrown out of a session that was never invalid, and the
  // hardening reads as a bug rather than a prompt.
  //
  // Spelled lowercase for the same reason as its neighbour: the label IS the
  // wire value the SPA compares against. Do not 'tidy' the case.
  'passkey_reauth_required',
  // The same 401, on the enrolment half, and it was MISSING here while sitting
  // in `CODES_CARRYING_REAUTH_FACTOR` below — which is not a smaller version of
  // the same bug, it is the whole bug. `findSafeProductPayload` gates on THIS
  // set and returns `undefined` on a miss, and `extractSafeReauthFactor` takes
  // that payload as its argument. So the missing entry stripped the code AND
  // the factor: `two-factor.service.ts` threw `totp_enroll_reauth_required` +
  // `factor: 'password'`, the wire carried an untyped 401, and
  // `two-factor-page.tsx`'s `readDemandedFactor` found nothing, never raised
  // the password prompt, and NOBODY COULD SWITCH 2FA ON AT ALL.
  //
  // It shipped green because `two-factor-enrollment-reauth.spec.ts` asserts on
  // the thrown exception's own body, which never passes through this filter.
  // The regression test now lives beside this file's spec, at the boundary
  // where the loss actually happened.
  'totp_enroll_reauth_required',
  // ── Account-state gates ───────────────────────────────────────────────────
  // `AdminAuthPolicyInterceptor` refuses the whole authenticated surface with
  // these two codes while the account is in a state that must not use it: the
  // password is expired (`password_change_required`, everything but the change
  // form and the profile probes) or the panel's policy demands a second factor
  // the account has not enrolled (`two_factor_enrollment_required`, everything
  // but the 2FA self-service routes). Stripped of the code, the SPA's 403 is
  // indistinguishable from a missing permission and the operator is told to ask
  // for rights instead of finishing the setup the panel is waiting for.
  'password_change_required',
  'two_factor_enrollment_required',
  // Step-up: the 401 `StepUpGuard` answers when a sensitive mutation arrived
  // without a fresh factor. It carries which factor the account needs, through
  // `CODES_CARRYING_REAUTH_FACTOR` below, because only the server may choose it.
  'reauth_required',
  // The same guard's answer to a factor that was supplied and was wrong.
  'reauth_failed',
  // EVERY OPERATOR-FACING REFUSAL ON THE PLAN WRITE PATHS, from
  // `plans-admin.validators.ts`. They are here because the panel SPA has to
  // TRANSLATE them and the server cannot: it has no idea which language the
  // operator reads, so it keeps writing English diagnostics and lets the
  // client own the wording.
  //
  // Stripped of the code each of these is an untyped 400, and the only thing
  // the SPA can do with an untyped 400 is print `data.message`. That is how a
  // Russian-language panel answered a plan save with the English sentence
  // 'Replacement and upgrade plans must be active non-trial public plans:
  // cmsxo98e8006r01jgn33gtpbe' — raw cuid included, in the middle of an
  // otherwise translated screen. The sentence stays on the wire beside the
  // code, as the fallback for an older SPA mid-rolling-deploy and for a code a
  // build does not recognise yet.
  //
  // `PLAN_SQUAD_VALIDATION_UNAVAILABLE` is the entry that loses most by being
  // stripped, and the reason it is not folded into its neighbours: it is a 503
  // meaning "we could not ask the panel", not a 400 meaning "this is wrong".
  // Nothing the operator typed is known to be invalid and the next action is to
  // retry once the panel answers — the opposite of what the two squad
  // NOT_FOUND refusals ask for, and indistinguishable from them without a code.
  //
  // Restated as literals rather than imported from
  // `plan-write-refusal-codes.ts`: an allowlist that imports the set it gates
  // admits every future member automatically, which is not an allowlist.
  // `plan-write-refusal-codes.spec.ts` checks the correspondence by name, so a
  // code added there and forgotten here fails a test instead of reaching
  // production with the code silently removed.
  'PLAN_NAME_TAKEN',
  'PLAN_DURATION_DUPLICATE',
  'PLAN_CURRENCY_DUPLICATE',
  'PLAN_TRANSITION_SELF_REFERENCE',
  'PLAN_TRANSITION_REPLACEMENT_REQUIRED',
  'PLAN_TRANSITION_RENEW_MODE_NOT_ARCHIVED',
  'PLAN_TRANSITION_TARGET_NOT_FOUND',
  'PLAN_TRANSITION_TARGET_NOT_ASSIGNABLE',
  'PLAN_TRIAL_CONVERSION_FORBIDDEN',
  'PLAN_TRIAL_ALREADY_EXISTS',
  'PLAN_TRIAL_DURATION_COUNT',
  'PLAN_TRIAL_PRICE_REQUIRED',
  'PLAN_ALLOWED_USERS_NOT_FOUND',
  'PLAN_INTERNAL_SQUADS_NOT_FOUND',
  'PLAN_EXTERNAL_SQUAD_NOT_FOUND',
  'PLAN_SQUAD_VALIDATION_UNAVAILABLE',
  'PLAN_DELETE_REFERENCED',
  // The plan delete dialog's "move subscriptions off this plan" refusals
  // (`plans/migrations/plan-migration.codes.ts`). Here for the same reason as
  // the `PLAN_*` block above — the SPA translates them and branches on them:
  // a target that is the plan itself, gone, or a trial plan points the operator
  // back at the target picker; a duplicate or oversized selection at the list;
  // an already running migration at the run in progress. Stripped, all seven
  // are one untyped 400/409 the dialog can only print.
  //
  // Unprefixed because they are the wire names the dialog's contract fixed.
  // Restated as literals, never imported, for the reason given on the block
  // above; `plan-migration.controller.spec.ts` checks the correspondence by
  // value.
  'TARGET_IS_SOURCE',
  'TARGET_NOT_FOUND',
  'TARGET_IS_TRIAL',
  'DUPLICATE_SUBSCRIPTION',
  'EMPTY_ASSIGNMENT',
  'TOO_MANY_IDS',
  'MIGRATION_ALREADY_RUNNING',
  // The per-user invite quota, refused at the one place a `ReferralInvite` row
  // is written (`ReferralsService.createInvite`). Here for the same reason as
  // the `PLAN_*` block above: the panel has to TRANSLATE the refusal and the
  // server cannot, so it keeps writing an English diagnostic and lets the
  // client own the wording.
  //
  // What makes it worth a code rather than the bare sentence is that the two
  // AUDIENCES want opposite advice. The subscriber path
  // (`ReferralInviteLimitsService.validateCanCreateInvite`, reached through the
  // bot) says "earn more by qualifying referrals", which is the only thing a
  // subscriber can do. An OPERATOR holding an admin token can simply raise the
  // limit on the Invites tab, and telling them to go earn referrals sends them
  // to a screen that is not theirs. Stripped of the code the panel can only
  // print whichever sentence arrived, in whatever language it was written in.
  //
  // Spelled exactly as the label already embedded in the limits service's own
  // message, so one refusal has one name; see
  // `INVITE_SLOT_LIMIT_REACHED_CODE` in `referrals.service.ts`, whose spec
  // asserts this entry by name.
  'INVITE_SLOT_LIMIT_REACHED',
  // The one 409 on `POST /admin/push/subscribe` that is NOT a refusal of the
  // caller. Here for the same reason as the three stale-panel-link codes above:
  // the route answers 409 for two opposite reasons and a client has to BRANCH
  // on which.
  //
  // Without the code the SPA can only read the lasting one — another admin owns
  // this browser's endpoint — because that is the only one it can name. So a
  // transient race in which the blocking row was deleted mid-request told the
  // operator their own browser was registered to another administrator, left
  // the push toggle off, and hid the one fact that mattered: pressing it again
  // would have worked. `subscribeAdmin` now retries that case itself, bounded,
  // and only a budget spent entirely on it reaches this code — at which point
  // "try again" is still the correct advice and "go find the administrator who
  // holds your browser" is still a dead end.
  //
  // Restated as a literal rather than imported from `WebPushService`, for the
  // reason stated on the `PLAN_*` block: an allowlist that imports the set it
  // gates admits every future member automatically, which is not an allowlist.
  // `admin-push-subscribe-endpoint-race.spec.ts` checks the correspondence by
  // name.
  'PUSH_SUBSCRIBE_ENDPOINT_RACE_UNSETTLED',
  // The connect-screen catalog is submitted as ONE document and refused per
  // row, so the refusal is worthless collapsed: without the rows, a catalog of
  // five platforms and thirty apps answers "could not save" and the operator
  // has nowhere to look. The rows ride in `issues`, gated a second time by
  // `CODES_CARRYING_ISSUES` below.
  //
  // It reached this list the same way `totp_enroll_reauth_required` did — by
  // being missing. `connect-page.service.ts` threw the rows from the day it was
  // written, `issuesFromError` read them from the day IT was written, and this
  // filter dropped them in between, so the editor's own red card could not be
  // reached from the save path at all. The dry run showed the rows only because
  // it answers 200 and never meets this filter.
  'CONNECT_PAGE_CATALOG_INVALID',
  // The partner balance held for three days after a password recovery by
  // login alone (`recovery-withdrawal-hold.util.ts`), refused alike by a
  // withdrawal request and by paying with the balance. The customer has to be
  // told it is temporary and until when; stripped of the code the cabinet had
  // only "Withdrawal request failed". Its `holdUntil` rides along through
  // `CODES_CARRYING_HOLD_UNTIL` below.
  'WITHDRAWAL_HOLD_AFTER_RECOVERY',
  // The other refusals of a partner withdrawal request
  // (`partners/utils/partner-withdrawal-rules.ts`). The first two used to be a
  // 2xx `{ error }` body; the last three reached the cabinet as bare 400s it
  // could only reword as "failed", sending the customer to try again at a
  // refusal that would not change. Each needs different words and a different
  // next step — ask support, lower the amount, raise it to the minimum — so
  // each is a code. `WITHDRAWAL_BELOW_MINIMUM` carries the minimum itself
  // through `CODES_CARRYING_MIN_WITHDRAWAL_AMOUNT` below.
  'PARTNER_NOT_FOUND',
  'PARTNER_PROGRAM_INVITED_ONLY',
  'PARTNER_NOT_ACTIVE',
  'WITHDRAWAL_INSUFFICIENT_BALANCE',
  'WITHDRAWAL_BELOW_MINIMUM',
  // Sign-in with Google, Yandex or Mail.ru whose e-mail matches an account
  // where this panel never verified that address (`external-auth.service.ts`).
  // Refused, not linked — and without the code the cabinet could only say
  // "external sign-in failed", which sends the customer to try again forever.
  'EXTERNAL_EMAIL_UNVERIFIED_ACCOUNT',
  // The customer's «Автосписание» switch or «Отвязать» met a payment being made
  // with that method (409, `saved-payment-method.service.ts`): nothing changed,
  // and the same action goes through in a minute. The cabinet's «Способы
  // оплаты» says exactly that; stripped of the code it could only say the
  // change failed. Also the 503 a charge answers when another holds the method.
  'SAVED_PAYMENT_METHOD_BUSY',
  // «Назначить план» met a paid renewal period queued with add-ons bought for
  // it (409, `users/controllers/plan-assignment-refusals.ts`): nothing
  // changed. The SPA says so in the operator's language; stripped of the code
  // it could only print the server's English sentence.
  'PLAN_ASSIGNMENT_BLOCKED_BY_QUEUED_RENEWAL',
  // The add-on purchase page of Reiwa 0.9.7.54 re-reads its add-on list on it; a fixed label that carries no data.
  'ADDON_LIFETIME_UNAVAILABLE',
  // The add-on purchase page of Reiwa 0.9.7.54 re-reads the changed add-on on it; a fixed label naming no add-on.
  'ADDON_REVISION_CONFLICT',
  // A traffic add-on or a traffic reset on a subscription of two parts (`add-on-target-part.ts`): both parts can
  // take it and the request named neither, or it named one that cannot. The cabinet asks which part, or re-reads
  // its listing; two fixed labels that carry no data.
  'ADDON_TARGET_PART_REQUIRED',
  'ADDON_TARGET_PART_UNAVAILABLE',
  // «Выдать доп. услугу» in the user card (`AddOnPurchaseService.grantByOperator`): the request carried no
  // usable idempotency key, or an earlier attempt under the same key failed and was not applied. The SPA
  // says each in the operator's language; two fixed labels that carry no data.
  'OPERATOR_GRANT_KEY_REQUIRED',
  'OPERATOR_GRANT_FAILED',
  // The add-on purchase page of Reiwa 0.9.7.54 says the provider did not answer (503); a fixed label, no provider text.
  'PROVIDER_OUTCOME_UNKNOWN',
  // Reiwa ends the session of a blocked customer on it (stale-user-session.ts, since 0.9.7.19); only about the calling account.
  'USER_BLOCKED',
  // The Antilopay settings are refused because of a KEY, and the settings page says which and how:
  // a key that cannot be read, or the private and the public key in each other's fields. They
  // are four codes rather than one code with a reason because a reason must be one of the
  // provider-subscription refusals (`SAFE_REFUSAL_REASONS`). `antilopay-keys.util.ts` restates them; no key text rides along.
  'ANTILOPAY_PRIVATE_KEY_UNREADABLE',
  'ANTILOPAY_PRIVATE_KEY_IS_PUBLIC',
  'ANTILOPAY_PUBLIC_KEY_UNREADABLE',
  'ANTILOPAY_PUBLIC_KEY_IS_PRIVATE',
]);
/**
 * Codes whose refusal is meaningless without naming the credential it wants.
 * Kept as a set of its own rather than a flag on `SAFE_PRODUCT_CODES` so that
 * adding a product code never silently opens a second field: a code has to
 * appear in BOTH places before any `factor` leaves this filter.
 *
 * Without the passthrough, `passkey_reauth_required` tells the SPA only that
 * something more is wanted. Which factor is not the client's to guess — the
 * server picks it from the ACCOUNT (a TOTP or recovery code when 2FA is on,
 * the current password when it is not) precisely so a hijacked session cannot
 * nominate the weaker one. A client left guessing gets it wrong exactly when
 * its cached 2FA state is stale, which is the only way this refusal is reached
 * at all, and then re-prompts for the same wrong field forever.
 *
 * THE RULE IS "BOTH SETS", AND IT IS A SUBSET RULE, NOT A PAIRING RULE. This
 * set is strictly contained in {@link SAFE_PRODUCT_CODES}: a code listed only
 * here forwards NEITHER field, because `extractSafeReauthFactor` is fed the
 * payload `findSafeProductPayload` returns and that function gates on the
 * product allowlist. `totp_enroll_reauth_required` sat here alone and 2FA could
 * not be turned on. Exported so `admin-safe-exception.filter.spec.ts` enforces
 * the containment by name rather than leaving it to whoever edits next.
 */
export const CODES_CARRYING_REAUTH_FACTOR: ReadonlySet<string> = new Set<string>([
  'passkey_reauth_required',
  // Beginning a TOTP enrolment now demands the current password, for the same
  // reason passkey enrolment does: both mint a credential that outlives the
  // session asking for it. Without the code AND the factor on the wire the SPA
  // gets an untyped 401, cannot raise the prompt, and the operator simply
  // cannot turn 2FA on.
  'totp_enroll_reauth_required',
  // Step-up on sensitive panel mutations (`StepUpGuard`). Same reasoning as its
  // neighbours: the SPA cannot guess whether to ask for a password or a code,
  // and the choice is made from the account, so the factor must reach the wire.
  'reauth_required',
  // The wrong-factor refusal says which factor was wrong («Неверный пароль» or
  // «Неверный код»), so it carries the factor the same way.
  'reauth_failed',
]);
/**
 * And the values that field may hold. The point of a second allowlist on the
 * value is that the filter still never forwards anything an exception body
 * chose: `factor` is not copied, it is matched against these two and the match
 * is what gets written. An exception carrying `factor: <anything else>` — a
 * path, an id, a stack fragment — leaves nothing behind.
 */
const SAFE_REAUTH_FACTORS = new Set<string>(['totp', 'password'] satisfies SafeReauthFactor[]);
/**
 * Codes whose refusal names the rows it refused. Same shape and same rule as
 * `CODES_CARRYING_REAUTH_FACTOR` above, on a different field: a subset of
 * {@link SAFE_PRODUCT_CODES}, checked mechanically by
 * `connect-page-refusal-wire.spec.ts`, and a code listed only here forwards
 * nothing.
 *
 * Kept narrow on purpose. This is the one channel through which a list of
 * sentences written elsewhere in the app reaches an operator's screen, so every
 * entry has to be a path where the rows are per-row diagnostics for a document
 * that operator just submitted — not a place where a caught error's text could
 * take their place.
 */
export const CODES_CARRYING_ISSUES: ReadonlySet<string> = new Set<string>([
  'EXTENSION_INVALID',
  'CONNECT_PAGE_CATALOG_INVALID',
]);
/**
 * Codes whose refusal names the moment it ends. Same subset rule as the two
 * sets above, on a third field: a code listed only here forwards nothing.
 *
 * The value is not copied either. `extractSafeHoldUntil` accepts only a string
 * that IS an ISO-8601 instant — one `new Date(value).toISOString()` gives back
 * unchanged — and writes that re-serialised instant, so a `holdUntil` carrying
 * anything else leaves nothing behind.
 */
export const CODES_CARRYING_HOLD_UNTIL: ReadonlySet<string> = new Set<string>([
  'WITHDRAWAL_HOLD_AFTER_RECOVERY',
]);
/**
 * Codes whose refusal names the minimum it was held to. Same subset rule as the
 * sets above, on a fourth field: a code listed only here forwards nothing.
 *
 * The value is not copied either: only a safe non-negative whole number is
 * written, so an amount carrying a string, a fraction or an object leaves
 * nothing behind.
 */
export const CODES_CARRYING_MIN_WITHDRAWAL_AMOUNT: ReadonlySet<string> = new Set<string>([
  'WITHDRAWAL_BELOW_MINIMUM',
]);
/**
 * Codes whose refusal names its reason. Same subset rule as the sets above, on
 * a fifth field: a code listed only here forwards nothing.
 *
 * «для автоматического списания» refused for a purchase is ONE code for many
 * reasons, and one of them asks the buyer for the opposite of the rest: with
 * `PENDING_SIGN_UP` another sign-up converting the same trial still waits for
 * the bank, and the ordinary payment the other reasons point to would convert
 * the trial twice. The cabinet can only tell them apart by the reason. The code
 * itself is unchanged, so a cabinet that reads no reason answers as it did.
 */
export const CODES_CARRYING_REASON: ReadonlySet<string> = new Set<string>([
  'AUTOPAY_NOT_AVAILABLE_FOR_PURCHASE',
]);
/**
 * Codes whose refusal names what it was refused on, counted. Same subset rule
 * as the sets above, on a sixth field.
 *
 * The ordinary user deletion counts what holds the account — payments, trial
 * claims, the add-on model's paid rows — and the SPA prints those counts and
 * offers «Удалить полностью» against them. Stripped here, every refusal reached
 * the dialog as an empty list, which is the «нельзя» with no subject the
 * counters were written to end (`user-deletion.service.ts`).
 */
export const CODES_CARRYING_BLOCKED_BY: ReadonlySet<string> = new Set<string>([
  'USER_DELETE_PROTECTED_HISTORY',
]);
/**
 * And the counters that field may hold: `ProtectedHistoryCounts` and
 * `DurableHistoryCounts` (`users/services/user-deletion.service.ts`), restated
 * as literals for the reason given on `SAFE_REFUSAL_REASONS`. Only a safe
 * non-negative whole number is written for each; any other key or value
 * leaves nothing behind.
 */
export const SAFE_BLOCKED_BY_KEYS: ReadonlySet<string> = new Set<string>([
  'transactions',
  'promocodeActivations',
  'referralPointsExchanges',
  'referralRewards',
  'partnerTransactions',
  'partnerWithdrawals',
  'trialClaims',
  'addOnPurchases',
  'paidTerms',
  'resetPeriods',
  'deviceReductions',
  'openIncidents',
]);
/**
 * And the values that field may hold: every reason the panel refuses
 * `AUTOPAY_NOT_AVAILABLE_FOR_PURCHASE` with (`ProviderSubscriptionRefusal`,
 * `payments/utils/provider-subscription-terms.util.ts`). Restated as literals,
 * for the reason stated on the `PLAN_*` block: an allowlist that imports the set
 * it gates admits every future member automatically.
 * `admin-safe-exception.filter.spec.ts` checks the correspondence by value. A
 * reason outside this list leaves nothing behind.
 */
export const SAFE_REFUSAL_REASONS: ReadonlySet<string> = new Set<string>([
  'NOT_APPROVED',
  'GATEWAY',
  'PURCHASE_TYPE',
  'TRIAL',
  'CURRENCY',
  'DISCOUNT',
  'DURATION',
  'AMOUNT',
  'ITEMS',
  'ALREADY_ACTIVE',
  'PENDING_SIGN_UP',
  'PLAN',
  'PLAN_CHANGE',
  'METHOD',
  'DELAY_CHANGED',
]);
/**
 * Caps on the list, so a refusal cannot become a payload.
 *
 * Twenty matches `MAX_REPORTED_ISSUES` in `connect-page.service.ts`, which is
 * where both the preview and the save slice — they have to agree, or the two
 * answer the same catalog with different lists and the operator fixes rows
 * that are already fixed. This cap is the independent backstop, not the
 * primary one: a throw site that forgets to slice loses rows HERE, silently,
 * so the sameness is asserted on the service side rather than assumed.
 *
 * The two lengths are generous for a path like `platforms[0].apps[2].steps[1]`
 * and for a sentence; anything longer is trimmed, never dropped.
 */
const MAX_SAFE_ISSUES = 20;
const MAX_SAFE_ISSUE_PATH_LENGTH = 200;
const MAX_SAFE_ISSUE_MESSAGE_LENGTH = 300;
/**
 * Sentences the panel wrote on purpose, and is therefore allowed to say out
 * loud. Matched on EXACT equality against the whole string.
 *
 * The pattern list below exists because exception text is untrusted: a driver
 * error carries the connection string it failed to open, a provider client
 * carries the bearer token it sent. It cannot tell those apart from a sentence
 * a person sat down and wrote for an operator to read, so it scrubbed both --
 * and the sign-in form, whose own refusal is the four words "Invalid login or
 * password", answered a mistyped password with "Request failed". A panel that
 * cannot say "wrong password" reads as unfinished to everyone who installs it.
 *
 * This is the SAME mechanism as `SAFE_PRODUCT_CODES` above, applied to the
 * message channel instead of the code channel -- a short hand-audited list of
 * literals that a body must equal exactly before anything of it survives --
 * and deliberately not a second, looser idea:
 *
 *   - Equality is on the ENTIRE string. Not `startsWith`, not `includes`, not
 *     a trimmed or case-folded form. A message that merely CONTAINS one of
 *     these -- 'Invalid login or password: postgres://admin:pw@db/rezeis' is
 *     the shape a careless `${err}` interpolation produces -- differs from the
 *     entry and meets the unchanged pattern scrub exactly as before.
 *   - Nothing here is interpolated. Every entry is a fixed literal that some
 *     throw site passes verbatim, so there is no position in it where a value
 *     from the environment, the request, or a caught error can appear.
 *   - It gates `message` only. Error LABELS still go through the patterns
 *     untouched (`sanitizeHttpExceptionError`), because that field carries
 *     Nest's status word, never product copy.
 *
 * The alternative was to give these two throw sites an allowlisted `code` the
 * way `totp_required` has one and let the client own the wording. That is the
 * better shape where the client must BRANCH on the refusal; here it does not
 * -- it prints one sentence -- and the code would have to be recognised from
 * the message anyway, since the throw sites are shared by four modules. This
 * costs one allowlist instead of an allowlist plus a wire field.
 *
 * Adding an entry is a claim that the string is a constant somebody wrote for
 * an operator's eyes. Exported so `safe-exception-product-messages.spec.ts`
 * can re-check that claim mechanically: no entry may itself trip a sensitive
 * pattern, and none may carry an interpolation marker.
 */
export const SAFE_PRODUCT_MESSAGES: ReadonlySet<string> = new Set<string>([
  // The sign-in form's own refusal, and the reason this list exists. It is
  // deliberately the SAME sentence for a login that does not exist and for a
  // password that is wrong -- telling those two apart is an enumeration oracle
  // -- so releasing it hands the operator the reason without handing an
  // attacker anything the 401 did not already give them.
  'Invalid login or password',
  // A session cut short by a password change or a revoked passkey: the token
  // is well formed and correctly signed, and its version no longer matches the
  // account. "Request failed" gives the operator nothing to do; the real
  // sentence tells them to sign in again. The word "token" is the only reason
  // it was ever scrubbed -- the sentence names no token and carries none.
  'Admin token is no longer valid',
  // The two account-state refusals above, phrased as the operator's next step.
  // Both trip the sensitive-word scrub on their own ("password", "factor"), so
  // without this entry the body carries the code and "Forbidden" — the client
  // can branch, but a client that only prints the message says nothing useful.
  'Password change required',
  'Two-factor enrollment required',
]);
const SENSITIVE_HTTP_TEXT_PATTERNS = [
  /\b(?:postgres|mysql|mongodb|redis|amqp|http|https):\/\/\S+/iu,
  /\b(?:auth|authorization|bearer|cookie|credential|password|profile|secret|token)\b/iu,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/u,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu,
  /\b[0-9a-f]{24,}\b/iu,
  /\b(?:acct|cus|evt|gw|in|pay|pi|pm|price|prod|re|rfnd|seti|si|sub|txn|wh)_[A-Za-z0-9][A-Za-z0-9_-]{3,}\b/iu,
];

/**
 * Keeps HTTP error responses predictable without exposing unexpected exception internals.
 *
 * Intentional HttpExceptions keep their status/message for compatibility with existing API
 * contracts. Unexpected exceptions are reduced to a stable generic 500 response. The filter
 * never includes stack traces, raw query strings, request/response bodies, or headers.
 */
@Catch()
export class AdminSafeExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(AdminSafeExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<Request>();
    const responseBody = this.buildResponseBody(exception, request);

    // Below 500 is the client's problem whatever class carried it: a
    // deliberate HttpException, or a body-parser refusal read by
    // `readExposedClientHttpError`. Neither is a server fault worth a stack.
    if (exception instanceof HttpException || responseBody.statusCode < 500) {
      this.logger.warn(
        [
          `requestId=${responseBody.requestId ?? 'unknown'}`,
          `status=${responseBody.statusCode}`,
          `path=${responseBody.path}`,
          `errorCode=${responseBody.errorCode}`,
        ].join(' '),
      );
    } else {
      this.logger.error(
        [
          `requestId=${responseBody.requestId ?? 'unknown'}`,
          `status=${responseBody.statusCode}`,
          `path=${responseBody.path}`,
          `errorCode=${responseBody.errorCode}`,
        ].join(' '),
      );
      // Phase E2E: surface the underlying exception name + message + the
      // first few stack frames so server logs aren't a black hole on 500s.
      // We deliberately log to stdout (not into the safe response body)
      // so CI-style aggregation picks it up while clients still see a
      // generic 500.
      const err = exception as { name?: string; message?: string; stack?: string };
      const stackPreview = (err.stack ?? '')
        .split('\n')
        .slice(0, 6)
        .join(' | ');
      this.logger.error(
        `unhandled: ${err?.name ?? 'unknown'}: ${err?.message ?? '(no message)'} :: ${stackPreview}`,
      );
    }

    response.status(responseBody.statusCode).json(responseBody);
  }

  private buildResponseBody(exception: unknown, request: Request): SafeErrorResponse {
    const requestId = resolveResponseRequestId(request.headers['x-request-id']);
    const path = sanitizePath(request.originalUrl ?? request.url);
    const timestamp = new Date().toISOString();

    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const response = exception.getResponse();
      const message = extractHttpExceptionMessage(response, exception.message, statusCode);
      const error = extractHttpExceptionError(response, statusCode);
      const payload = findSafeProductPayload(response);
      const productCode = payload?.code;
      const factor = extractSafeReauthFactor(payload);
      const issues = extractSafeIssues(payload);
      const { kind, limit } = payload?.body ?? {};
      const ceiling = statusCode === 413 && productCode === 'EXTENSION_PACKAGE_LIMIT' &&
        typeof kind === 'string' && ['fix', 'theme', 'page', 'game', 'module'].includes(kind) &&
        typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 1024 && limit <= 50 * 1024 * 1024
        ? { kind, limit } : undefined;
      const holdUntil = extractSafeHoldUntil(payload);
      const minWithdrawalAmount = extractSafeMinWithdrawalAmount(payload);
      const reason = extractSafeReason(payload);
      const blockedBy = extractSafeBlockedBy(payload);
      return {
        timestamp,
        path,
        requestId,
        statusCode,
        message,
        // Prefer the stable product code for BFF branching when present;
        // otherwise keep the generic status-derived code.
        errorCode: productCode ?? mapStatusToErrorCode(statusCode),
        ...(productCode ? { code: productCode } : {}),
        ...(factor ? { factor } : {}),
        ...(issues ? { issues } : {}),
        ...ceiling,
        ...(holdUntil ? { holdUntil } : {}),
        ...(minWithdrawalAmount !== undefined ? { minWithdrawalAmount } : {}),
        ...(reason ? { reason } : {}),
        ...(blockedBy ? { blockedBy } : {}),
        ...(error ? { error } : {}),
      };
    }

    const clientError = readExposedClientHttpError(exception);
    if (clientError !== undefined) {
      const reason = STATUS_CODES[clientError.statusCode];
      return {
        timestamp,
        path,
        requestId,
        statusCode: clientError.statusCode,
        message: sanitizeHttpExceptionMessage(clientError.message, clientError.statusCode),
        errorCode: mapStatusToErrorCode(clientError.statusCode),
        ...(reason ? { error: reason } : {}),
      };
    }

    return {
      timestamp,
      path,
      requestId,
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: GENERIC_INTERNAL_ERROR_MESSAGE,
      errorCode: GENERIC_INTERNAL_ERROR_CODE,
      error: 'Internal Server Error',
    };
  }
}

/**
 * A client error raised by Express middleware before any route ran — the body
 * parser above all: a JSON body over `HTTP_BODY_PARSER_LIMIT` (413), too many
 * form parameters (413), an unsupported charset or content encoding (415), an
 * aborted or mis-sized body (400). These are `http-errors` instances, not
 * HttpExceptions, and Nest's Express adapter turns only SyntaxError and
 * URIError into one (`ExpressAdapter.mapException`). So they reached the
 * generic branch: an 11 MB JSON body answered 500 "Internal server error" and
 * was logged with a stack as a server fault.
 *
 * `expose: true` is the gate. `http-errors` sets it on every 4xx it creates and
 * on no 5xx, and it is that library's statement that the message was written
 * for the client. The status is range-checked regardless, and the message still
 * meets the pattern scrub, because it can quote the request (the unsupported
 * charset's name, say). An error without the flag keeps the generic 500.
 */
function readExposedClientHttpError(
  exception: unknown,
): { readonly statusCode: number; readonly message: string } | undefined {
  if (!isRecord(exception) || exception.expose !== true) return undefined;
  const status: unknown = exception.status ?? exception.statusCode;
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 400 || status > 499) {
    return undefined;
  }
  const message: unknown = exception.message;
  return { statusCode: status, message: typeof message === 'string' ? message : '' };
}

function extractHttpExceptionMessage(response: string | object, fallback: string, statusCode: number): string | string[] {
  if (typeof response === 'string') {
    return sanitizeHttpExceptionMessage(response, statusCode);
  }
  if (isRecord(response) && 'message' in response) {
    const message = response.message;
    if (typeof message === 'string') {
      return sanitizeHttpExceptionMessage(message, statusCode);
    }
    if (Array.isArray(message)) {
      const sanitizedMessages = message
        .filter((item): item is string => typeof item === 'string')
        .map((item) => sanitizeHttpExceptionMessage(item, statusCode));
      return sanitizedMessages.length > 0 ? sanitizedMessages : safeHttpMessageForStatus(statusCode);
    }
  }
  return sanitizeHttpExceptionMessage(fallback, statusCode);
}

function extractHttpExceptionError(response: string | object, statusCode: number): string | undefined {
  if (isRecord(response) && typeof response.error === 'string') {
    return sanitizeHttpExceptionError(response.error, statusCode);
  }
  return undefined;
}

/**
 * Locate the intentional part of an HttpException body: the record carrying an
 * allowlisted product `code`. Nested Nest shape `{ message: { code, ... } }` is
 * also accepted.
 *
 * Returns the record rather than just the code so that every other allowlisted
 * field is read off the SAME object. Re-walking the body per field would let a
 * response pair a code taken from one level with a `factor` taken from the
 * other — a shape no thrower produces, and therefore one nobody would notice
 * being assembled here.
 */
function findSafeProductPayload(
  response: string | object,
): { readonly code: string; readonly body: Record<string, unknown> } | undefined {
  if (!isRecord(response)) return undefined;
  const direct = response.code;
  if (typeof direct === 'string' && SAFE_PRODUCT_CODES.has(direct)) {
    return { code: direct, body: response };
  }
  const nested = response.message;
  if (isRecord(nested) && typeof nested.code === 'string' && SAFE_PRODUCT_CODES.has(nested.code)) {
    return { code: nested.code, body: nested };
  }
  return undefined;
}

/**
 * The `factor` passthrough, gated twice: the code must be one that declares it
 * carries a factor, and the value must be one of the two literals. Anything
 * else — including a `factor` riding along on a product code that has no
 * business having one — is dropped exactly as before.
 */
function extractSafeReauthFactor(
  payload: { readonly code: string; readonly body: Record<string, unknown> } | undefined,
): SafeReauthFactor | undefined {
  if (!payload || !CODES_CARRYING_REAUTH_FACTOR.has(payload.code)) return undefined;
  const candidate = payload.body.factor;
  return typeof candidate === 'string' && SAFE_REAUTH_FACTORS.has(candidate)
    ? (candidate as SafeReauthFactor)
    : undefined;
}

/**
 * The `holdUntil` passthrough, gated twice like `factor`: the code must be one
 * that declares it carries the moment, and the value must be an exact
 * ISO-8601 instant. What is written is the re-serialised instant, never the
 * string the body held.
 */
function extractSafeHoldUntil(
  payload: { readonly code: string; readonly body: Record<string, unknown> } | undefined,
): string | undefined {
  if (!payload || !CODES_CARRYING_HOLD_UNTIL.has(payload.code)) return undefined;
  const candidate = payload.body.holdUntil;
  if (typeof candidate !== 'string') return undefined;
  const instant = new Date(candidate);
  if (Number.isNaN(instant.getTime())) return undefined;
  const serialised = instant.toISOString();
  return serialised === candidate ? serialised : undefined;
}

/**
 * The `reason` passthrough, gated twice like `factor`: the code must be one that
 * declares it carries a reason, and the value must be one of the allowlisted
 * reasons. What is written is the allowlisted value the body matched.
 */
function extractSafeReason(
  payload: { readonly code: string; readonly body: Record<string, unknown> } | undefined,
): string | undefined {
  if (!payload || !CODES_CARRYING_REASON.has(payload.code)) return undefined;
  const candidate = payload.body.reason;
  return typeof candidate === 'string' && SAFE_REFUSAL_REASONS.has(candidate) ? candidate : undefined;
}

/**
 * The `blockedBy` passthrough, gated on the code and then REBUILT, like
 * `issues`: a fresh object of the allowlisted keys whose value is a safe
 * non-negative whole number. Anything else in the body's object — another key,
 * a string, a fraction, a nested object — leaves nothing behind. `undefined`
 * when nothing survives.
 */
function extractSafeBlockedBy(
  payload: { readonly code: string; readonly body: Record<string, unknown> } | undefined,
): Readonly<Record<string, number>> | undefined {
  if (!payload || !CODES_CARRYING_BLOCKED_BY.has(payload.code)) return undefined;
  const candidate: unknown = payload.body.blockedBy;
  if (!isRecord(candidate)) return undefined;
  const counts: Record<string, number> = {};
  for (const key of SAFE_BLOCKED_BY_KEYS) {
    const value: unknown = candidate[key];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) counts[key] = value;
  }
  return Object.keys(counts).length === 0 ? undefined : counts;
}

/**
 * The `minWithdrawalAmount` passthrough, gated twice like `holdUntil`: the code
 * must be one that declares it carries the minimum, and the value must be a
 * safe non-negative whole number. What is written is that number, never the
 * value the body held.
 */
function extractSafeMinWithdrawalAmount(
  payload: { readonly code: string; readonly body: Record<string, unknown> } | undefined,
): number | undefined {
  if (!payload || !CODES_CARRYING_MIN_WITHDRAWAL_AMOUNT.has(payload.code)) return undefined;
  const candidate: unknown = payload.body.minWithdrawalAmount;
  return typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate >= 0
    ? candidate
    : undefined;
}

/**
 * The `issues` passthrough. Gated on the code like `factor`, and then REBUILT
 * rather than forwarded: every row that survives is a fresh `{ path, message }`
 * of two strings this function checked itself, so a body carrying
 * `issues: [{ path, message, sql }]` leaves the `sql` behind. That rebuild is
 * the whole safety property here, and it is unconditional.
 *
 * ── Why the pattern scrub is NOT applied to these two strings ────────────────
 *
 * It was, briefly, and it was worse than useless. Three things, in order:
 *
 *   1. It protected nothing. The same rows are already served on 200 by
 *      `POST /admin/connect-page/validate`, to the same caller, under the same
 *      `subpage_config:edit`, and a 200 never meets this filter. The editor
 *      calls it one click before the save. A sentence this filter refuses to
 *      say on 400 is a sentence the same operator just read on 200.
 *   2. It corrupted real diagnostics. Half of what a row quotes is text the
 *      OPERATOR typed, and `slugify` turns an icon named "Password Manager"
 *      into the key `password-manager` — which the scrub's own patterns treat
 *      as a credential. So `icons.password-manager` became `` and the row lost
 *      the one thing the editor scrolls to, while "Password Manager" in a
 *      message replaced the sentence outright.
 *   3. Its patterns cannot do the job anyway. They look for driver and provider
 *      leakage — connection strings, tokens in URLs. They are not, and were
 *      never, a filter on what an authenticated operator may read back about
 *      their own submitted document.
 *
 * What DOES hold the line stays: the code allowlist above, the rebuild below,
 * and the caps. Add a code to {@link CODES_CARRYING_ISSUES} only when its rows
 * are per-row diagnostics for a document that operator just submitted.
 *
 * ── Too long is trimmed, never dropped ──────────────────────────────────────
 *
 * Dropping was the first shape and it reinstated the bug this channel exists to
 * fix: twenty unknown top-level keys make zod write ONE 367-character sentence,
 * the only row was dropped, `issues` came back absent, and the editor said
 * "could not save" and nothing else — exactly the mute refusal, now reachable
 * from a longer document instead of from the filter. A trimmed row still names
 * its address and still says most of its sentence.
 */
function extractSafeIssues(
  payload: { readonly code: string; readonly body: Record<string, unknown> } | undefined,
): readonly SafeIssue[] | undefined {
  if (!payload || !CODES_CARRYING_ISSUES.has(payload.code)) return undefined;
  const candidate: unknown = payload.body.issues;
  if (!Array.isArray(candidate)) return undefined;
  // Typed back to `unknown[]` immediately: `Array.isArray` narrows to `any[]`,
  // and every field read off an `any` is unchecked for the rest of the block.
  const rows: readonly unknown[] = candidate;
  const issues: SafeIssue[] = [];
  for (const row of rows.slice(0, MAX_SAFE_ISSUES)) {
    if (!isRecord(row)) continue;
    const path: unknown = row.path;
    const message: unknown = row.message;
    if (typeof path !== 'string' || typeof message !== 'string') continue;
    issues.push({
      path: trimTo(path, MAX_SAFE_ISSUE_PATH_LENGTH),
      message: trimTo(message, MAX_SAFE_ISSUE_MESSAGE_LENGTH),
    });
  }
  return issues.length > 0 ? issues : undefined;
}

/** Cut to a ceiling, and say so, so a trimmed sentence cannot read as a whole one. */
function trimTo(value: string, ceiling: number): string {
  return value.length <= ceiling ? value : `${value.slice(0, ceiling - 1)}…`;
}

function sanitizeHttpExceptionMessage(message: string, statusCode: number): string {
  // Exact, whole-string membership -- see `SAFE_PRODUCT_MESSAGES`. Anything
  // that is not byte for byte one of those literals is untrusted exception
  // text and meets the unchanged pattern scrub on the next line.
  if (SAFE_PRODUCT_MESSAGES.has(message)) {
    return message;
  }
  return containsSensitiveHttpText(message) ? safeHttpMessageForStatus(statusCode) : message;
}

function sanitizeHttpExceptionError(error: string, statusCode: number): string {
  return containsSensitiveHttpText(error) ? safeHttpErrorForStatus(statusCode) : error;
}

function containsSensitiveHttpText(value: string): boolean {
  return SENSITIVE_HTTP_TEXT_PATTERNS.some((pattern) => pattern.test(value));
}

function safeHttpMessageForStatus(statusCode: number): string {
  if (statusCode >= 500) {
    return GENERIC_INTERNAL_ERROR_MESSAGE;
  }
  return 'Request failed';
}

function safeHttpErrorForStatus(statusCode: number): string {
  switch (statusCode) {
    case HttpStatus.BAD_REQUEST:
      return 'Bad Request';
    case HttpStatus.UNAUTHORIZED:
      return 'Unauthorized';
    case HttpStatus.FORBIDDEN:
      return 'Forbidden';
    case HttpStatus.NOT_FOUND:
      return 'Not Found';
    case HttpStatus.CONFLICT:
      return 'Conflict';
    case HttpStatus.TOO_MANY_REQUESTS:
      return 'Too Many Requests';
    default:
      return statusCode >= 500 ? 'Internal Server Error' : 'Error';
  }
}

function mapStatusToErrorCode(statusCode: number): string {
  switch (statusCode) {
    case HttpStatus.BAD_REQUEST:
      return 'BAD_REQUEST';
    case HttpStatus.UNAUTHORIZED:
      return 'UNAUTHORIZED';
    case HttpStatus.FORBIDDEN:
      return 'FORBIDDEN';
    case HttpStatus.NOT_FOUND:
      return 'NOT_FOUND';
    case HttpStatus.CONFLICT:
      return 'CONFLICT';
    case HttpStatus.TOO_MANY_REQUESTS:
      return 'TOO_MANY_REQUESTS';
    default:
      if (statusCode >= 500) {
        return GENERIC_INTERNAL_ERROR_CODE;
      }
      return `HTTP_${statusCode}`;
  }
}

function resolveResponseRequestId(headerValue: string | string[] | undefined): string | null {
  const candidate = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  return isSafeRequestId(candidate) ? candidate : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
