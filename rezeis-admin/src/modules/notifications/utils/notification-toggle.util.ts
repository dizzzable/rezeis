/**
 * Notification toggle resolution.
 *
 * The admin panel persists two opt-out maps on the `Settings` singleton:
 *   - `userNotifications`   — gates user-facing delivery (Telegram bot + web-push)
 *   - `systemNotifications` — gates the operator firehose (admin group)
 *
 * Keys in those maps are notification slugs that match the
 * `USER_NOTIFICATION_KEYS` / `SYSTEM_NOTIFICATION_KEYS` arrays in the SPA
 * and the `NotificationTemplate.type` catalog. Emitters, however,
 * historically fired a few divergent `type` strings (e.g. auto-renew used
 * `subscription_expiring_3d` while the toggle/template key is
 * `expires_in_3_days`). This map normalises those legacy aliases so a
 * single canonical key drives the template lookup AND the toggle gate.
 *
 * New emitters should fire the canonical key directly — the alias map is
 * only here to keep older rows / in-flight events working through the
 * transition.
 */
const TYPE_ALIAS_TO_TOGGLE_KEY: Readonly<Record<string, string>> = {
  // Auto-renew expiry warnings — legacy fired strings → catalog keys.
  subscription_expiring_3d: 'expires_in_3_days',
  subscription_expiring_2d: 'expires_in_2_days',
  subscription_expiring_1d: 'expires_in_1_days',
  subscription_expired: 'expired',
  subscription_limited: 'limited',
  // Partner dot-notation events → underscore toggle keys.
  'partner.earning': 'partner_earning',
  'partner.withdrawal_approved': 'partner_withdrawal_completed',
  'partner.withdrawal_rejected': 'partner_withdrawal_rejected',
  'partner.withdrawal_request_created': 'partner_withdrawal_request_created',
  // Referral dot-notation → underscore.
  'referral.attached': 'referral_attached',
  'referral.reward': 'referral_reward',
  'referral.qualified': 'referral_qualified',
  // «Помощь с подключением» for a trial or a gift. Its own TEMPLATE, because
  // the paid text says «оплачена», but ONE switch for the customer: whoever
  // turned the help off in the cabinet turned off both. So this alias drives
  // the subscriber's switch, the push tag and the mail gate — and must never
  // drive the template lookup: `deliverFirstReachable` fetches the template
  // by the exact type, or a trial would be told it paid.
  connect_help_trial: 'connect_help',
};

/**
 * «Возврат покупателя» (the owner, 15.10.2026): a customer who has paid, whose
 * subscription ended and who has not come back, is reminded 3, 7 and 14 days
 * after the end (`AutoRenewService.createExpiredNotices`).
 *
 * OFF until the operator turns each on — the one exception to the opt-out rule
 * below: a fresh install, and every install updated to this release, sends
 * none of them unless somebody asked. And each one only reaches anybody while
 * the subscription is still there: the panel deletes the Remnawave profile of
 * an expired subscription after «Удалять через (дней после истечения)», and
 * the reminders look for subscriptions that are expired, not deleted. The
 * panel says so beside the switches (`notifications-page.tsx`) and beside
 * that setting (Remnawave → Настройки).
 */
export const WINBACK_NOTIFICATION_TYPES = [
  'expired_3_days_ago',
  'expired_7_days_ago',
  'expired_14_days_ago',
] as const;

export type WinbackNotificationType = (typeof WINBACK_NOTIFICATION_TYPES)[number];

/** How many days after the end each reminder goes out. */
export const WINBACK_NOTICE_DAYS: Readonly<Record<WinbackNotificationType, number>> = {
  expired_3_days_ago: 3,
  expired_7_days_ago: 7,
  expired_14_days_ago: 14,
};

/**
 * The last hours before the end (the owner, 17.10.2026): 3 hours and 1 hour
 * before the subscription ends (`AutoRenewService.createExpiryWarnings`).
 * Extra reminders, OFF until the operator turns each on, like «Возврат
 * покупателя»: an install updated to this release sends none of them unless
 * somebody asked.
 */
export const LAST_HOURS_NOTIFICATION_TYPES = ['expires_in_3_hours', 'expires_in_1_hour'] as const;

export type LastHoursNotificationType = (typeof LAST_HOURS_NOTIFICATION_TYPES)[number];

/** How many hours before the end each reminder goes out. */
export const LAST_HOURS_NOTICE_HOURS: Readonly<Record<LastHoursNotificationType, number>> = {
  expires_in_3_hours: 3,
  expires_in_1_hour: 1,
};

/** The types that stay off until the operator switches them on. */
const DEFAULT_OFF_NOTIFICATION_TYPES: readonly string[] = [
  ...WINBACK_NOTIFICATION_TYPES,
  ...LAST_HOURS_NOTIFICATION_TYPES,
];

/**
 * Whether `type` stays off until the operator switches it on: an absent key
 * reads as OFF for these, where it reads as ON for every other type.
 */
export function isDefaultOffNotificationType(type: string): boolean {
  return DEFAULT_OFF_NOTIFICATION_TYPES.includes(resolveToggleKey(type));
}

/**
 * Resolve a fired notification `type` to the canonical toggle / template
 * key. Identity when no alias is registered.
 */
export function resolveToggleKey(type: string): string {
  return TYPE_ALIAS_TO_TOGGLE_KEY[type] ?? type;
}

/**
 * Decide whether a notification of `type` is enabled for user-facing
 * delivery given the operator's `userNotifications` toggle map.
 *
 * Opt-out semantics: a key that is absent / null / anything-but-false is
 * treated as enabled. Only an explicit `false` suppresses delivery. This
 * matches the SPA's `notifSettings[key] ?? true` default so an empty
 * settings record (fresh install) sends every notification — but for the
 * types that stay off until switched on ({@link isDefaultOffNotificationType}),
 * which need an explicit `true`.
 *
 * `ADMIN_MESSAGE` and any other operator-initiated explicit sends are
 * never gated here because their type isn't in the toggle catalog —
 * they fall through to the opt-out default and always deliver.
 */
export function isNotificationDeliveryEnabled(
  toggleMap: Record<string, unknown>,
  type: string,
): boolean {
  const key = resolveToggleKey(type);
  const value = toggleMap[key];
  if (value === undefined || value === null) return !isDefaultOffNotificationType(key);
  return value !== false;
}

/**
 * The notification types a SUBSCRIBER may switch off for themselves.
 *
 * A closed list on purpose. `support_reply`, `ADMIN_MESSAGE` and the
 * operator's own sends are conversations somebody started with this person —
 * an opt-out there would let a customer silence the answer to their own
 * question. What is here is the expiry family: reminders the system sends on
 * its own schedule, which is exactly the kind a person is entitled to stop.
 *
 * The cabinet's switches are keyed by these values, so adding one here is
 * also what makes a new switch possible.
 *
 * `connect_help` is the one outside the expiry family, and it is here for the
 * same reason: «Не получилось подключиться?» is sent on the system's own
 * schedule, and a customer who does not want it is entitled to say so. One
 * key covers both of its types (`connect_help_trial` resolves to it). Being on
 * this list also makes it mailable, which the help's e-mail step relies on.
 *
 * `addon_ends_in_3_days` and `addon_ended` — a dated add-on three days before
 * it ends and when it has ended (`AddOnExpiryNoticeService`) — are here for
 * the expiry family's reason, and each is ONE switch for its three templates
 * (`SUBSCRIBER_SWITCH_OF_TYPE`). Being mailable is what the owner asked of
 * them: the bot and the letter.
 */
export const SUBSCRIBER_MUTABLE_NOTIFICATION_TYPES = [
  'expires_in_3_days',
  'expires_in_2_days',
  'expires_in_1_days',
  // The last hours: offered to the subscriber only while the operator has
  // them on (`subscriberSwitchesOffered`).
  ...LAST_HOURS_NOTIFICATION_TYPES,
  'expired',
  'expired_1_day_ago',
  // «Возврат покупателя»: offered to the subscriber only while the operator
  // has it on (`subscriberSwitchesOffered`).
  ...WINBACK_NOTIFICATION_TYPES,
  'connect_help',
  'addon_ends_in_3_days',
  'addon_ended',
  // «Рассылки» — the operator's own broadcasts, as a channel a person can
  // stop. A broadcast is the one message that reaches EVERY customer, and it
  // arrives on every surface at once (Telegram DM, web-push, the cabinet feed,
  // and — since the email leg exists — the inbox). Without a switch here the
  // only way out was the «Отписаться» link in the letter, which silenced the
  // inbox alone; the Telegram DM and the push kept coming.
  //
  // The cabinet feed row is still written, for the same reason the expiry
  // switches do not hide their event: the switch says "stop pushing this at
  // me", not "hide it". `BroadcastDeliveryService` reads it before every
  // recipient's email and Telegram legs.
  'broadcast',
] as const;

/**
 * Types whose customer switch is another type's: one switch in the cabinet,
 * each with its own template and its own operator toggle.
 *
 * A device add-on's notice has its own words for each setting of
 * `ADDON_DEVICE_CLEANUP_AUTO` (the devices disconnected by themselves, or new
 * ones refused) — three templates per moment — and the customer is asked once:
 * «За 3 дня до окончания опции», «Когда опция закончилась». Not the alias
 * map above: that one drives the template lookup too (`fetchTemplate` reads the
 * canonical type first), and a device notice would be sent in the traffic
 * notice's words.
 */
const SUBSCRIBER_SWITCH_OF_TYPE: Readonly<Record<string, string>> = {
  addon_devices_ends_in_3_days: 'addon_ends_in_3_days',
  addon_devices_auto_ends_in_3_days: 'addon_ends_in_3_days',
  // Traffic that ends with the traffic reset: the same two switches.
  addon_reset_ends_in_3_days: 'addon_ends_in_3_days',
  addon_devices_ended: 'addon_ended',
  addon_devices_auto_ended: 'addon_ended',
  addon_reset_ended: 'addon_ended',
};

/** The customer's switch for `type`: its canonical key, or the switch it shares. */
function subscriberSwitchOf(type: string): string {
  const key = resolveToggleKey(type);
  return SUBSCRIBER_SWITCH_OF_TYPE[key] ?? key;
}

export type SubscriberMutableNotificationType =
  (typeof SUBSCRIBER_MUTABLE_NOTIFICATION_TYPES)[number];

/**
 * Whether this subscriber still wants the PUSH channels for `type`.
 *
 * Opt-OUT, like the operator map above: an absent key, a malformed column and
 * a customer who never opened the screen all mean "send it". The direction
 * matters — the inverse would silence every subscriber who predates the
 * feature.
 *
 * The cabinet feed row is written regardless, and that is deliberate: the
 * switch says "stop pushing this at me", not "hide it from me". A customer
 * who opens the app should still find out their subscription ended.
 */
export function isSubscriberNotificationEnabled(prefs: unknown, type: string): boolean {
  // Canonicalize FIRST, exactly as the operator gate above does. An event
  // fired under a legacy alias (`subscription_expiring_3d` and friends)
  // renders fine, because `fetchTemplate` canonicalizes too — so without this
  // the alias would sail past a switch the subscriber had turned off, and the
  // one delivery a person explicitly asked to stop is the one that arrives.
  // And the switch a type shares with others (`SUBSCRIBER_SWITCH_OF_TYPE`).
  const key = subscriberSwitchOf(type);
  if (!isSubscriberMutableType(key)) return true;
  if (prefs === null || typeof prefs !== 'object' || Array.isArray(prefs)) return true;
  return (prefs as Record<string, unknown>)[key] !== false;
}

/**
 * Mailable, and NOT a switch the customer owns: a paid add-on that could not be
 * applied (`addon_not_applied`, `addon_not_applied_other`). The customer paid,
 * nothing was delivered, and the operator will be in touch — an answer to
 * their own purchase, like a receipt, which a customer with no Telegram and no
 * browser push would otherwise never get. The same letter as every notice
 * (the catalogue's template in the branded layout), under the same three gates
 * (`UserNotificationsService.deliverEmail`): SMTP on, «Слать уведомления
 * клиентам на почту» on, a verified address.
 */
export const MAILABLE_WITHOUT_SWITCH_TYPES = [
  'addon_not_applied',
  'addon_not_applied_other',
  // The first automatic SBP charge did not come, so the plan the customer signed
  // up for was not given (`autopay_first_charge_failed`, `…_new`): the answer to
  // their own purchase, as above, and the only word a customer with no Telegram
  // would get that their VPN is not paid for.
  'autopay_first_charge_failed',
  'autopay_first_charge_failed_new',
  // A subscription of two parts spent the traffic of its SECOND one
  // (`second_part_limited`, the owner, 29.11): half of what they paid for
  // stopped. Mailed for the same reason as the two above — it is a statement
  // about the service the customer already bought, and for the customer whose
  // second part is the one they actually use, the letter is how they find out.
  // Nor is there a switch to put it under: the cabinet offers none for
  // «Трафик исчерпан» either, and a notice about what the service is doing is
  // not the marketing a person is entitled to turn off.
  'second_part_limited',
] as const;

/**
 * The switches the cabinet draws for this install: every one the subscriber
 * owns, but a reminder that is off until the operator turns it on and still
 * off — a switch for a message nobody sends is the dead control this screen
 * was rebuilt to be rid of.
 */
export function subscriberSwitchesOffered(toggleMap: Record<string, unknown>): readonly string[] {
  return SUBSCRIBER_MUTABLE_NOTIFICATION_TYPES.filter(
    (type) => !isDefaultOffNotificationType(type) || isNotificationDeliveryEnabled(toggleMap, type),
  );
}

/** Whether `key` is one of the switches a subscriber owns. Canonical keys only. */
function isSubscriberMutableType(key: string): boolean {
  return (SUBSCRIBER_MUTABLE_NOTIFICATION_TYPES as readonly string[]).includes(key);
}

/**
 * Whether a notification of `type` may be sent to a customer's INBOX.
 *
 * Deliberately the same closed list the subscriber's switches are built from,
 * and that is the whole point: most addresses on file were given to sign in,
 * not to hear from the product. Mail is the one channel a person cannot
 * dismiss with a swipe, so the product may only use it for messages the
 * recipient can also switch off — anything else is a letter with no "stop"
 * on the other end of it.
 *
 * Without this the operator's single `notifyUsers` switch opened the inbox to
 * every active template — cashback, referrals, promo codes, partner payouts,
 * placement approvals — while the cabinet offered a way to stop exactly five.
 *
 * One exception, {@link MAILABLE_WITHOUT_SWITCH_TYPES}: a notice about money the
 * customer has just paid is not the product talking to them, and nothing about
 * it is theirs to stop.
 */
export function isSubscriberMailableType(type: string): boolean {
  const key = subscriberSwitchOf(type);
  return isSubscriberMutableType(key) || (MAILABLE_WITHOUT_SWITCH_TYPES as readonly string[]).includes(key);
}

/**
 * Narrow an arbitrary payload down to the switches this build knows, so a
 * client cannot store keys nobody reads — or mute a type it was never
 * allowed to.
 */
export function readSubscriberNotificationPrefs(input: unknown): Record<string, boolean> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return {};
  const source = input as Record<string, unknown>;
  const out: Record<string, boolean> = {};
  for (const type of SUBSCRIBER_MUTABLE_NOTIFICATION_TYPES) {
    const value = source[type];
    if (typeof value === 'boolean') out[type] = value;
  }
  return out;
}
