/**
 * Default notification templates for the "seed" action exposed to the
 * admin panel.
 *
 * Keys mirror the slugs declared by the React notifications page (in
 * `web/src/features/notifications/notifications-page.tsx`). When a new
 * notification kind is added, list it here so the operator can re-seed
 * the row instead of writing the title/body from scratch in the UI.
 *
 * Body templates use minimal Handlebars-style placeholders (`{{name}}`)
 * which are resolved by the consuming emitter. The seeding logic does
 * NOT overwrite existing rows.
 *
 * Locale model: each template ships with RU + optional EN copy. When the
 * EN copy is empty at delivery time, the bot falls back to the RU
 * column — so a deployment that hasn't authored EN translations keeps
 * working unchanged.
 *
 * Buttons: each template carries an ordered array of action buttons
 * (`webApp` / `url` / `callback`) attached to the rendered Telegram
 * message. The expiry-warning rows now own the "Продлить" / "Главное
 * меню" pair that used to live in `auto-renew.service.ts`; replacing
 * the hard-coded constant means operators can edit those buttons from
 * the new "Карта бота" module.
 */
export interface DefaultNotificationTemplateButton {
  readonly labelRu: string;
  readonly labelEn?: string;
  readonly kind: 'webApp' | 'url' | 'callback';
  /** Mini App route for `webApp`; absolute URL for `url`; callback id for `callback`. */
  readonly target: string;
}

export interface DefaultNotificationTemplate {
  readonly type: string;
  readonly title: string;
  readonly body: string;
  readonly titleEn?: string;
  readonly bodyEn?: string;
  readonly buttons?: ReadonlyArray<DefaultNotificationTemplateButton>;
}

/** Canonical "Продлить + Главное меню" button pair for expiry-related rows. */
const EXPIRY_BUTTONS: ReadonlyArray<DefaultNotificationTemplateButton> = [
  { labelRu: '🔄 Продлить подписку', labelEn: '🔄 Renew subscription', kind: 'webApp', target: '/renew' },
  { labelRu: '🏠 Главное меню', labelEn: '🏠 Main menu', kind: 'callback', target: 'menu:main' },
];

/** Referral-program rows deep-link the user into the cabinet referrals page. */
const REFERRAL_BUTTONS: ReadonlyArray<DefaultNotificationTemplateButton> = [
  { labelRu: '👥 Реферальная программа', labelEn: '👥 Referrals', kind: 'webApp', target: '/referrals' },
  { labelRu: '🏠 Главное меню', labelEn: '🏠 Main menu', kind: 'callback', target: 'menu:main' },
];

/**
 * Points rows land on the exchange, not the referrals page: a subscriber told
 * they just earned points wants to see what those points buy.
 */
const POINTS_BUTTONS: ReadonlyArray<DefaultNotificationTemplateButton> = [
  { labelRu: '🪙 Обменять баллы', labelEn: '🪙 Exchange points', kind: 'webApp', target: '/referrals/exchange' },
  { labelRu: '🏠 Главное меню', labelEn: '🏠 Main menu', kind: 'callback', target: 'menu:main' },
];

/** Contest rows open «Конкурсы» (`/events`), where the contest, the result and the prize are. */
const CONTEST_BUTTONS: ReadonlyArray<DefaultNotificationTemplateButton> = [
  { labelRu: '🎉 Открыть конкурсы', labelEn: '🎉 Open contests', kind: 'webApp', target: '/events' },
  { labelRu: '🏠 Главное меню', labelEn: '🏠 Main menu', kind: 'callback', target: 'menu:main' },
];

/** Partner-program rows deep-link to the partner cabinet. */
const PARTNER_BUTTONS: ReadonlyArray<DefaultNotificationTemplateButton> = [
  { labelRu: '🤝 Партнёрский кабинет', labelEn: '🤝 Partner dashboard', kind: 'webApp', target: '/partner' },
  { labelRu: '🏠 Главное меню', labelEn: '🏠 Main menu', kind: 'callback', target: 'menu:main' },
];

/**
 * The subscription card every expiry-family message carries.
 *
 * ── Why one shared body instead of six ───────────────────────────────────
 *
 * The six messages differ only in their first line — how long is left, or
 * that nothing is. Everything under it is the same statement of what the
 * customer has, and writing it out six times guarantees the six copies drift:
 * the operator edits one, and the other five keep the old wording.
 *
 * ── The placeholders, and where they come from ───────────────────────────
 *
 * `{{profile}}`  the VPN profile name, read from the panel.
 * `{{plan}}`     the plan snapshot on the subscription.
 * `{{devices}}`  how many devices are free, or the allowance when the bound
 *                count is unknown, or "Безлимит".
 * `{{traffic}}`  a whole line with a traffic light — unlimited, or used /
 *                limit with the remainder. `{{trafficUsed}}`,
 *                `{{trafficLimit}}` and `{{trafficLeft}}` are available
 *                separately for an operator who wants a different shape.
 * `{{expiresDate}}` / `{{expiresTime}}` the deadline, in the time zone the
 *                operator set in platform settings.
 *
 * Every one of them collapses to nothing when the fact is unknown — an
 * unreachable VPN panel costs a line, never the message.
 */
const SUBSCRIPTION_CARD_RU =
  '\n\n' +
  '👤 {{profile}}\n' +
  '📦 Тариф: {{plan}}\n' +
  '📱 Устройств: {{devices}}\n' +
  '📊 Трафик — {{traffic}}\n\n' +
  '📆 Окончание действия подписки: {{expiresDate}}\n' +
  '⏳ Время: {{expiresTime}}';

const SUBSCRIPTION_CARD_EN =
  '\n\n' +
  '👤 {{profile}}\n' +
  '📦 Plan: {{plan}}\n' +
  '📱 Devices: {{devices}}\n' +
  '📊 Traffic — {{traffic}}\n\n' +
  '📆 Subscription ends: {{expiresDate}}\n' +
  '⏳ Time: {{expiresTime}}';

/**
 * «Трафик второй части закончился» — the type of the notice to a customer whose
 * subscription of two parts spent the traffic of its SECOND part. Not `limited`:
 * that one says the whole subscription is restricted, and every reader of it —
 * the renewal button, the push, «Карта бота», an automation — takes it so.
 */
export const SECOND_PART_LIMITED_NOTICE_TYPE = 'second_part_limited';

/**
 * The card under it. `{{part}}` and `{{primaryPart}}` are the part labels the
 * plan gives («Обход», «Обычные»); `{{partTraffic}}` is the second part's
 * traffic line, built like `{{traffic}}` (with `{{partTrafficUsed}}`,
 * `{{partTrafficLimit}}` and `{{partTrafficLeft}}` beside it), and
 * `{{traffic}}` stays the first part's — the subscription's own.
 */
const SECOND_PART_CARD_RU =
  '\n\n' +
  '👤 {{profile}}\n' +
  '📦 Тариф: {{plan}}\n' +
  '📊 {{part}} — {{partTraffic}}\n' +
  '📊 {{primaryPart}} — {{traffic}}\n\n' +
  '📆 Окончание действия подписки: {{expiresDate}}';

const SECOND_PART_CARD_EN =
  '\n\n' +
  '👤 {{profile}}\n' +
  '📦 Plan: {{plan}}\n' +
  '📊 {{part}} — {{partTraffic}}\n' +
  '📊 {{primaryPart}} — {{traffic}}\n\n' +
  '📆 Subscription ends: {{expiresDate}}';

/** More traffic for the part — the add-on page of that subscription — and the menu. */
const SECOND_PART_TOP_UP_BUTTONS: ReadonlyArray<DefaultNotificationTemplateButton> = [
  { labelRu: '📦 Докупить трафик', labelEn: '📦 Buy more traffic', kind: 'webApp', target: '/addons' },
  { labelRu: '🏠 Главное меню', labelEn: '🏠 Main menu', kind: 'callback', target: 'menu:main' },
];

const DURATION_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: 'expires_in_3_days',
    title: '⚠️ Подписка истекает через 3 дня',
    titleEn: '⚠️ Subscription expires in 3 days',
    body: 'Привет, {{name}}! Твоя подписка истекает через 3 дня ⚠️' + SUBSCRIPTION_CARD_RU,
    bodyEn: 'Hi, {{name}}! Your subscription expires in 3 days ⚠️' + SUBSCRIPTION_CARD_EN,
    buttons: EXPIRY_BUTTONS,
  },
  {
    type: 'expires_in_2_days',
    title: '⚠️ Подписка истекает через 2 дня',
    titleEn: '⚠️ Subscription expires in 2 days',
    body: 'Привет, {{name}}! Твоя подписка истекает через 2 дня ⚠️' + SUBSCRIPTION_CARD_RU,
    bodyEn: 'Hi, {{name}}! Your subscription expires in 2 days ⚠️' + SUBSCRIPTION_CARD_EN,
    buttons: EXPIRY_BUTTONS,
  },
  {
    type: 'expires_in_1_days',
    title: '⚠️ Подписка истекает завтра',
    titleEn: '⚠️ Subscription expires tomorrow',
    body: 'Привет, {{name}}! Твоя подписка истекает завтра ⚠️' + SUBSCRIPTION_CARD_RU,
    bodyEn: 'Hi, {{name}}! Your subscription expires tomorrow ⚠️' + SUBSCRIPTION_CARD_EN,
    buttons: EXPIRY_BUTTONS,
  },
  // The last hours (the owner, 17.10.2026): 3 hours and 1 hour before the end.
  // Off until the operator turns each on (`notification-toggle.util.ts`). «Less
  // than»: the 3-hour one covers 3 h down to 1 h before the end.
  {
    type: 'expires_in_3_hours',
    title: '⏳ Подписка закончится через 3 часа',
    titleEn: '⏳ Subscription ends in 3 hours',
    body:
      'Привет, {{name}}! Твоя подписка закончится меньше чем через 3 часа ⏳ Продли её заранее, чтобы VPN не отключился.' +
      SUBSCRIPTION_CARD_RU,
    bodyEn:
      'Hi, {{name}}! Your subscription ends in less than 3 hours ⏳ Renew it now so the VPN does not switch off.' +
      SUBSCRIPTION_CARD_EN,
    buttons: EXPIRY_BUTTONS,
  },
  {
    type: 'expires_in_1_hour',
    title: '⏰ Подписка закончится через час',
    titleEn: '⏰ Subscription ends in an hour',
    body:
      'Привет, {{name}}! Твоя подписка закончится меньше чем через час ⏰ Продли её сейчас, чтобы VPN не отключился.' +
      SUBSCRIPTION_CARD_RU,
    bodyEn:
      'Hi, {{name}}! Your subscription ends in less than an hour ⏰ Renew it now so the VPN does not switch off.' +
      SUBSCRIPTION_CARD_EN,
    buttons: EXPIRY_BUTTONS,
  },
  {
    type: 'expired',
    title: '⛔ Подписка закончилась',
    titleEn: '⛔ Subscription has ended',
    body: 'Привет, {{name}}! Твоя подписка закончилась ⛔' + SUBSCRIPTION_CARD_RU,
    bodyEn: 'Hi, {{name}}! Your subscription has ended ⛔' + SUBSCRIPTION_CARD_EN,
    buttons: EXPIRY_BUTTONS,
  },
  {
    type: 'expired_1_day_ago',
    title: '⏰ Подписка закончилась вчера',
    titleEn: '⏰ Subscription ended yesterday',
    body:
      'Привет, {{name}}! Твоя подписка закончилась вчера — доступ уже отключён ⏰' +
      SUBSCRIPTION_CARD_RU,
    bodyEn:
      'Hi, {{name}}! Your subscription ended yesterday — access is already off ⏰' +
      SUBSCRIPTION_CARD_EN,
    buttons: EXPIRY_BUTTONS,
  },
  // «Возврат покупателя» (the owner, 15.10.2026): a customer who paid and has
  // not come back, 3, 7 and 14 days after the end. Off until the operator
  // turns each on (`notification-toggle.util.ts`); «Продлить» works while the
  // subscription is still there — the panel's Remnawave clean-up must not
  // delete it sooner.
  {
    type: 'expired_3_days_ago',
    title: '💔 Подписка закончилась 3 дня назад',
    titleEn: '💔 Subscription ended 3 days ago',
    body:
      'Привет, {{name}}! Твоя подписка закончилась 3 дня назад, и VPN не работает. Продли её — доступ вернётся сразу 💔' +
      SUBSCRIPTION_CARD_RU,
    bodyEn:
      'Hi, {{name}}! Your subscription ended 3 days ago, and the VPN is off. Renew it and access comes back at once 💔' +
      SUBSCRIPTION_CARD_EN,
    buttons: EXPIRY_BUTTONS,
  },
  {
    type: 'expired_7_days_ago',
    title: '👋 Неделя без VPN',
    titleEn: '👋 A week without VPN',
    body:
      'Привет, {{name}}! Уже неделю твоя подписка не активна. Возвращайся — продлить можно в пару нажатий 👋' +
      SUBSCRIPTION_CARD_RU,
    bodyEn:
      'Hi, {{name}}! Your subscription has been off for a week. Come back — renewing takes a couple of taps 👋' +
      SUBSCRIPTION_CARD_EN,
    buttons: EXPIRY_BUTTONS,
  },
  {
    type: 'expired_14_days_ago',
    title: '🎁 Ждём тебя обратно',
    titleEn: '🎁 We would love to have you back',
    body:
      'Привет, {{name}}! Прошло две недели с окончания подписки. Мы скучаем — возвращайся 🎁' +
      SUBSCRIPTION_CARD_RU,
    bodyEn:
      'Hi, {{name}}! It has been two weeks since your subscription ended. We miss you — come back 🎁' +
      SUBSCRIPTION_CARD_EN,
    buttons: EXPIRY_BUTTONS,
  },
  {
    // A subscription with no end date is never renewed: for it the renewal
    // button goes out as «📦 Докупить трафик» → `/addons` of that subscription
    // when it can buy something that brings traffic back (a traffic add-on or
    // «Сброс трафика» in its offer, `notifications/utils/traffic-top-up.util.ts`),
    // and is left out when it cannot (`offerTrafficTopUpForLifetime`,
    // `user-notifications.service.ts`); «Карта бота» draws both.
    type: 'limited',
    title: '⚠️ Подписка ограничена',
    titleEn: '⚠️ Subscription limited',
    body:
      'Привет, {{name}}! Лимит трафика исчерпан, доступ временно ограничен ⚠️' +
      SUBSCRIPTION_CARD_RU,
    bodyEn:
      'Hi, {{name}}! Your traffic limit is used up and access is temporarily restricted ⚠️' +
      SUBSCRIPTION_CARD_EN,
    buttons: EXPIRY_BUTTONS,
  },
  {
    // The SECOND PART of a subscription of two parts ran out of traffic: only
    // its servers stop, the subscription stays as it is (the owner, 29.11).
    // Sent from the second profile's `user.limited` (`RemnawaveWebhookService`).
    // «📦 Докупить трафик» opens the add-on page of that subscription, where
    // the customer picks the part — and is left out when nothing there brings
    // the part's traffic back (`trafficTopUp: false`), as for «Трафик исчерпан».
    type: SECOND_PART_LIMITED_NOTICE_TYPE,
    title: '⚠️ Трафик «{{part}}» закончился',
    titleEn: '⚠️ “{{part}}” traffic used up',
    body:
      'Привет, {{name}}! Трафик серверов «{{part}}» закончился ⚠️ Они не работают до сброса трафика или докупки — ' +
      'остальные серверы подписки работают как обычно.' +
      SECOND_PART_CARD_RU,
    bodyEn:
      'Hi, {{name}}! The traffic of the “{{part}}” servers is used up ⚠️ They do not work until the traffic resets ' +
      'or you buy more — the rest of your subscription works as usual.' +
      SECOND_PART_CARD_EN,
    buttons: SECOND_PART_TOP_UP_BUTTONS,
  },
];

const REFERRAL_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: 'referral_attached',
    title: '🤝 Вас пригласил {{referrerName}}',
    titleEn: '🤝 You were invited by {{referrerName}}',
    body: 'Теперь вы участвуете в реферальной программе. Бонусы будут начисляться автоматически.',
    bodyEn: 'You\'re now part of the referral program. Rewards will be credited automatically.',
    buttons: REFERRAL_BUTTONS,
  },
  {
    type: 'referral_reward',
    title: '🎁 Реферальный бонус',
    titleEn: '🎁 Referral reward',
    body: 'Вам начислено <b>{{amount}}</b> {{currency}} за активного реферала.',
    bodyEn: 'You earned <b>{{amount}}</b> {{currency}} for an active referral.',
    buttons: REFERRAL_BUTTONS,
  },
  {
    type: 'referral_qualified',
    title: '✅ Реферал подтверждён',
    titleEn: '✅ Referral qualified',
    body: 'Ваш реферал {{referralName}} оплатил подписку — бонусы начислены.',
    bodyEn: 'Your referral {{referralName}} paid for a subscription — rewards credited.',
    buttons: REFERRAL_BUTTONS,
  },
];

const POINTS_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: 'points_cashback_credited',
    title: '🪙 Начислен кэшбэк',
    titleEn: '🪙 Cashback credited',
    body: 'За покупку начислено <b>{{points}}</b> баллов. Ваш баланс: <b>{{balance}}</b>.',
    bodyEn: 'Your purchase earned <b>{{points}}</b> points. Your balance: <b>{{balance}}</b>.',
    buttons: POINTS_BUTTONS,
  },
];

/**
 * Contests (the owner, 29.10.2026): an announcement to everybody who may enter
 * when the operator ticks «Сообщить о конкурсе», and the result to every
 * entrant after the draw. Sent by `ContestNoticeService`. `{{contest}}` and
 * `{{prize}}` are the operator's own titles in the reader's language, and
 * `{{contestEndsDateTime}}` the end in the panel's time zone — derived at
 * render time (`buildContestFacts`), like the subscription's dates.
 */
const CONTEST_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: 'contest_started',
    title: '🎉 Новый конкурс',
    titleEn: '🎉 A new contest',
    body: '{{name}}, начался конкурс <b>«{{contest}}»</b>. Участвуйте до {{contestEndsDateTime}} — призы и условия в разделе «Конкурсы».',
    bodyEn: '{{name}}, the contest <b>“{{contest}}”</b> has started. Enter by {{contestEndsDateTime}} — prizes and rules are under “Contests”.',
    buttons: CONTEST_BUTTONS,
  },
  {
    type: 'contest_won',
    title: '🏆 Вы выиграли!',
    titleEn: '🏆 You won!',
    body: 'Итоги конкурса <b>«{{contest}}»</b>: ваше <b>{{place}} место</b>, приз — {{prize}}. Он уже начислен, подробности — в разделе «Конкурсы».',
    bodyEn: 'Results of <b>“{{contest}}”</b>: you took <b>place {{place}}</b>, prize — {{prize}}. It has been credited; details are under “Contests”.',
    buttons: CONTEST_BUTTONS,
  },
  {
    type: 'contest_won_manual',
    title: '🏆 Вы выиграли!',
    titleEn: '🏆 You won!',
    body: 'Итоги конкурса <b>«{{contest}}»</b>: ваше <b>{{place}} место</b>, приз — {{prize}}. Оператор напишет вам в поддержку, чтобы вручить его.',
    bodyEn: 'Results of <b>“{{contest}}”</b>: you took <b>place {{place}}</b>, prize — {{prize}}. An operator will message you in support to hand it over.',
    buttons: CONTEST_BUTTONS,
  },
  {
    type: 'contest_lost',
    title: '🎲 Итоги конкурса',
    titleEn: '🎲 Contest results',
    body: 'Конкурс <b>«{{contest}}»</b> разыгран. В этот раз не повезло — спасибо, что участвовали! Победители — в разделе «Конкурсы».',
    bodyEn: 'The contest <b>“{{contest}}”</b> has been drawn. No luck this time — thank you for taking part! The winners are under “Contests”.',
    buttons: CONTEST_BUTTONS,
  },
  {
    type: 'contest_won_review',
    title: '🏆 Вы выиграли!',
    titleEn: '🏆 You won!',
    body: 'Итоги конкурса <b>«{{contest}}»</b>: ваше <b>{{place}} место</b>, приз — {{prize}}. Его начислят после проверки оператором — мы сообщим.',
    bodyEn: 'Results of <b>“{{contest}}”</b>: you took <b>place {{place}}</b>, prize — {{prize}}. It will be credited once an operator has checked the results — we will let you know.',
    buttons: CONTEST_BUTTONS,
  },
  {
    type: 'contest_prize_issued',
    title: '🎁 Приз начислен',
    titleEn: '🎁 Prize credited',
    body: 'Приз конкурса <b>«{{contest}}»</b> начислен: {{prize}}. Спасибо за участие!',
    bodyEn: 'Your prize from <b>“{{contest}}”</b> has been credited: {{prize}}. Thank you for taking part!',
    buttons: CONTEST_BUTTONS,
  },
  {
    type: 'contest_rank',
    title: '📊 Итоги конкурса',
    titleEn: '📊 Contest results',
    body: 'Итоги конкурса <b>«{{contest}}»</b>: ваше <b>{{place}} место</b> из {{contestTotal}}, результат — {{contestScore}}. В этот раз без приза — спасибо, что участвовали! Победители — в разделе «Конкурсы».',
    bodyEn: 'Results of <b>“{{contest}}”</b>: you took <b>place {{place}}</b> of {{contestTotal}} with {{contestScore}}. No prize this time — thank you for taking part! The winners are under “Contests”.',
    buttons: CONTEST_BUTTONS,
  },
  {
    type: 'contest_reminder',
    title: '⏳ Остались сутки',
    titleEn: '⏳ One day left',
    body: '{{name}}, конкурс <b>«{{contest}}»</b> заканчивается {{contestEndsDateTime}}. Успейте поучаствовать — призы и условия в разделе «Конкурсы».',
    bodyEn: '{{name}}, the contest <b>“{{contest}}”</b> ends {{contestEndsDateTime}}. There is still time to enter — prizes and rules are under “Contests”.',
    buttons: CONTEST_BUTTONS,
  },
  {
    type: 'contest_reminder_holding',
    title: '⏳ Остались сутки',
    titleEn: '⏳ One day left',
    body: 'Конкурс <b>«{{contest}}»</b> заканчивается {{contestEndsDateTime}}. Вы на <b>{{place}} месте</b> — это призовое место, держитесь!',
    bodyEn: 'The contest <b>“{{contest}}”</b> ends {{contestEndsDateTime}}. You are in <b>place {{place}}</b> — a prize place, keep it up!',
    buttons: CONTEST_BUTTONS,
  },
  {
    type: 'contest_reminder_chasing',
    title: '⏳ Остались сутки',
    titleEn: '⏳ One day left',
    body: 'Конкурс <b>«{{contest}}»</b> заканчивается {{contestEndsDateTime}}. Вы на <b>{{place}} месте</b>, до призового места не хватает: {{contestGap}}.',
    bodyEn: 'The contest <b>“{{contest}}”</b> ends {{contestEndsDateTime}}. You are in <b>place {{place}}</b>; a prize place needs {{contestGap}} more.',
    buttons: CONTEST_BUTTONS,
  },
  {
    type: 'contest_leaderboard_started',
    title: '🏁 Новый конкурс',
    titleEn: '🏁 A new contest',
    body: '{{name}}, начался конкурс <b>«{{contest}}»</b>: места — по {{contestMetric}}. Заявка не нужна, считаются все. Итоги — {{contestEndsDateTime}}, призы и таблица — в разделе «Конкурсы».',
    bodyEn: '{{name}}, the contest <b>“{{contest}}”</b> has started: places go by {{contestMetric}}. No need to enter — everybody counts. Results on {{contestEndsDateTime}}; prizes and the leaderboard are under “Contests”.',
    buttons: CONTEST_BUTTONS,
  },
];

/**
 * The three advertising decisions a partner used to hear nothing about.
 *
 * `AdPlacementRequestService` has emitted these since the module shipped, and
 * `fanout` gates EVERY channel on a rendered template — Telegram, web-push and
 * the operator mirror alike. With no catalogue row, `rendered` was `null` and
 * all three produced nothing at all: the partner's request was countered,
 * rejected or activated in a screen they had no reason to reopen, and the
 * only trace was a feed row with no text.
 *
 * The gap was undiscoverable from the panel too: the Seed button inserts the
 * catalogue, and nothing lists types that HAVE no catalogue entry.
 */
const ADVERTISING_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: 'advertising.request_countered',
    title: '📝 Встречное предложение по размещению',
    titleEn: '📝 Counter-offer on your placement',
    body:
      'По вашей заявке на размещение предложены другие условия: ' +
      '<b>{{approvedWindowDays}}</b> дн. вместо запрошенных {{proposedWindowDays}}. ' +
      'Откройте партнёрский кабинет, чтобы принять или отказаться.',
    bodyEn:
      'Your placement request came back with different terms: ' +
      '<b>{{approvedWindowDays}}</b> days instead of the {{proposedWindowDays}} you asked for. ' +
      'Open the partner dashboard to accept or decline.',
    buttons: PARTNER_BUTTONS,
  },
  {
    type: 'advertising.request_rejected',
    title: '🚫 Заявка на размещение отклонена',
    titleEn: '🚫 Placement request declined',
    body: 'Ваша заявка на размещение отклонена. Причина: {{reviewNotes}}',
    bodyEn: 'Your placement request was declined. Reason: {{reviewNotes}}',
    buttons: PARTNER_BUTTONS,
  },
  {
    type: 'advertising.request_activated',
    title: '🚀 Размещение запущено',
    titleEn: '🚀 Placement is live',
    body:
      'Ваше размещение активировано на <b>{{approvedWindowDays}}</b> дн. ' +
      'Площадок в кампании: {{placements}}. Статистика — в партнёрском кабинете.',
    bodyEn:
      'Your placement is live for <b>{{approvedWindowDays}}</b> days. ' +
      'Placements in the campaign: {{placements}}. Statistics are in the partner dashboard.',
    buttons: PARTNER_BUTTONS,
  },
];

const PARTNER_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: 'partner_referral_registered',
    title: '🆕 Новый реферал партнёра',
    titleEn: '🆕 New partner referral',
    body: 'Зарегистрирован новый пользователь по вашей партнёрской ссылке.',
    bodyEn: 'A new user signed up via your partner link.',
    buttons: PARTNER_BUTTONS,
  },
  {
    type: 'partner_earning',
    title: '💰 Поступление на партнёрский баланс',
    titleEn: '💰 Partner balance credit',
    body: 'На баланс зачислено <b>{{amount}}</b> {{currency}}. Уровень: {{level}}.',
    bodyEn: 'Your balance was credited with <b>{{amount}}</b> {{currency}}. Level: {{level}}.',
    buttons: PARTNER_BUTTONS,
  },
  {
    type: 'partner_withdrawal_request_created',
    title: '🧾 Заявка на вывод создана',
    titleEn: '🧾 Withdrawal request created',
    body: 'Заявка на сумму <b>{{amount}}</b> {{currency}} принята в обработку.',
    bodyEn: 'A withdrawal request for <b>{{amount}}</b> {{currency}} is being processed.',
    buttons: PARTNER_BUTTONS,
  },
  {
    type: 'partner_withdrawal_under_review',
    title: '🔍 Вывод на проверке',
    titleEn: '🔍 Withdrawal under review',
    body: 'Заявка <b>{{requestId}}</b> взята в обработку оператором.',
    bodyEn: 'Request <b>{{requestId}}</b> is being reviewed by an operator.',
    buttons: PARTNER_BUTTONS,
  },
  {
    type: 'partner_withdrawal_completed',
    title: '✅ Выплата выполнена',
    titleEn: '✅ Payout completed',
    body: 'Вывод <b>{{amount}}</b> {{currency}} зачислен. Спасибо за партнёрство.',
    bodyEn: 'Withdrawal of <b>{{amount}}</b> {{currency}} has been paid out. Thanks for partnering.',
    buttons: PARTNER_BUTTONS,
  },
  {
    type: 'partner_withdrawal_rejected',
    title: '❌ Выплата отклонена',
    titleEn: '❌ Payout rejected',
    body: 'Заявка отклонена. Причина: {{reason}}.',
    bodyEn: 'The request was rejected. Reason: {{reason}}.',
    buttons: PARTNER_BUTTONS,
  },
  // Dot-notation aliases that match SystemEvents type strings
  // (partner.earning, partner.withdrawal_approved, ...). Pre-seeded
  // disabled so the Email bridge skips them by default; operators
  // toggle each on per channel via the admin UI.
  {
    type: 'partner.earning',
    title: '💰 Поступление на партнёрский баланс',
    titleEn: '💰 Partner balance credit',
    body: 'На баланс зачислено <b>{{amountMinor}}</b>. Уровень: L{{level}}.',
    bodyEn: 'Balance credited with <b>{{amountMinor}}</b>. Level: L{{level}}.',
    buttons: PARTNER_BUTTONS,
  },
  {
    type: 'partner.withdrawal_approved',
    title: '✅ Выплата выполнена',
    titleEn: '✅ Payout completed',
    body: 'Заявка <b>{{withdrawalId}}</b> на сумму {{amountMinor}} зачислена.',
    bodyEn: 'Withdrawal <b>{{withdrawalId}}</b> for {{amountMinor}} has been paid out.',
    buttons: PARTNER_BUTTONS,
  },
  {
    type: 'partner.withdrawal_rejected',
    title: '❌ Выплата отклонена',
    titleEn: '❌ Payout rejected',
    body:
      'Заявка <b>{{withdrawalId}}</b> на сумму {{amountMinor}} отклонена.\n' +
      'Причина: {{reason}}.',
    bodyEn:
      'Withdrawal <b>{{withdrawalId}}</b> for {{amountMinor}} was rejected.\n' +
      'Reason: {{reason}}.',
    buttons: PARTNER_BUTTONS,
  },
];

const SYSTEM_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: 'bot_lifetime',
    title: '🤖 Бот стартовал',
    titleEn: '🤖 Bot lifecycle event',
    body: 'Запуск/остановка/перезапуск бота: <b>{{event}}</b> в {{at}}.',
    bodyEn: 'Bot start/stop/restart: <b>{{event}}</b> at {{at}}.',
  },
  {
    type: 'bot_update',
    title: '🆙 Обновление бота',
    titleEn: '🆙 Bot update',
    body: 'Версия {{version}} опубликована.',
    bodyEn: 'Version {{version}} published.',
  },
  {
    type: 'user_registered',
    title: '👤 Новый пользователь',
    titleEn: '👤 New user',
    body: 'Зарегистрирован пользователь {{name}} (Telegram ID: {{telegramId}}).',
    bodyEn: 'User {{name}} registered (Telegram ID: {{telegramId}}).',
  },
  {
    type: 'web_user_registered',
    title: '🌐 Новый пользователь (web)',
    titleEn: '🌐 New user (web)',
    body: 'Регистрация через веб-портал: {{email}}.',
    bodyEn: 'Web-portal sign-up: {{email}}.',
  },
  {
    type: 'web_welcome',
    title: '👋 Добро пожаловать',
    titleEn: '👋 Welcome',
    body: 'Ваш аккаунт готов. Ваш логин для входа: {{login}}. Пароль вы задали при регистрации — по соображениям безопасности мы его не отправляем.',
    bodyEn: 'Your account is ready. Your login is {{login}}. You set your password during sign-up — for security we never email it.',
  },
  {
    type: 'web_account_linked',
    title: '🔗 Web-аккаунт привязан',
    titleEn: '🔗 Web account linked',
    body: 'Пользователь {{name}} связал бот с web-аккаунтом ({{email}}).',
    bodyEn: 'User {{name}} linked the bot to a web account ({{email}}).',
  },
  {
    type: 'access_policy',
    title: '🛡 Политика доступа',
    titleEn: '🛡 Access policy',
    body: 'Изменён режим доступа: {{mode}}. Применил: {{adminLogin}}.',
    bodyEn: 'Access mode changed to {{mode}} by {{adminLogin}}.',
  },
  {
    type: 'subscription',
    title: '📦 Подписка',
    titleEn: '📦 Subscription',
    body: 'Событие подписки: {{event}} ({{plan}}, пользователь {{userId}}).',
    bodyEn: 'Subscription event: {{event}} ({{plan}}, user {{userId}}).',
  },
  {
    type: 'promocode_activated',
    title: '🏷 Промокод активирован',
    titleEn: '🏷 Promo code activated',
    body: 'Промокод <b>{{code}}</b> активирован пользователем {{userId}}.',
    bodyEn: 'Promo code <b>{{code}}</b> was activated by user {{userId}}.',
  },
  {
    type: 'trial_getted',
    title: '🎁 Триал выдан',
    titleEn: '🎁 Trial granted',
    body: 'Пользователь {{userId}} получил пробный период.',
    bodyEn: 'User {{userId}} got a trial period.',
  },
  {
    type: 'node_status',
    title: '🛰 Состояние узла',
    titleEn: '🛰 Node status',
    body: 'Узел <b>{{node}}</b>: {{status}}.',
    bodyEn: 'Node <b>{{node}}</b>: {{status}}.',
  },
  {
    type: 'user_first_connected',
    title: '🔌 Первое подключение',
    titleEn: '🔌 First connection',
    body: 'Пользователь {{name}} впервые подключился к ноде {{node}}.',
    bodyEn: 'User {{name}} connected for the first time on node {{node}}.',
  },
  {
    type: 'user_hwid',
    title: '🧷 Привязка устройства',
    titleEn: '🧷 Device bound',
    body: 'Пользователь {{name}} зарегистрировал устройство {{hwid}}.',
    bodyEn: 'User {{name}} registered device {{hwid}}.',
  },
  {
    type: 'user_hwid_revoked',
    title: '🗑️ Удаление устройства',
    titleEn: '🗑️ Device revoked',
    body: 'Пользователь {{name}} удалил устройство {{hwid}}. Осталось устройств: {{remaining}}.',
    bodyEn: 'User {{name}} revoked device {{hwid}}. Remaining devices: {{remaining}}.',
  },
];

/** Support-reply rows deep-link the user into the cabinet tickets section. */
const SUPPORT_BUTTONS: ReadonlyArray<DefaultNotificationTemplateButton> = [
  { labelRu: '💬 Открыть обращение', labelEn: '💬 Open ticket', kind: 'webApp', target: '/support' },
];

const SUPPORT_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: 'support_reply',
    title: '💬 Поддержка ответила',
    titleEn: '💬 Support replied',
    body:
      'По вашему обращению «{{subject}}» есть новый ответ от поддержки. ' +
      'Откройте раздел «Поддержка», чтобы прочитать.',
    bodyEn:
      'There is a new reply to your ticket "{{subject}}". ' +
      'Open the Support section to read it.',
    buttons: SUPPORT_BUTTONS,
  },
  {
    // A thread the OPERATOR started. Separate from `support_reply` because
    // "there is a new reply to your ticket" is false for a ticket the client
    // never opened — and it is the first sentence they read. The delivered
    // notification event still carries type `support_reply`, which is what
    // the cabinet counts and clears; see `SupportNotificationsService`.
    type: 'support_ticket_opened',
    title: '💬 Поддержка написала вам',
    titleEn: '💬 Support started a conversation',
    body:
      'Поддержка открыла обращение «{{subject}}» и ждёт вашего ответа. ' +
      'Откройте раздел «Поддержка», чтобы прочитать и ответить.',
    bodyEn:
      'Support opened the ticket "{{subject}}" and is waiting for your reply. ' +
      'Open the Support section to read and answer.',
    buttons: SUPPORT_BUTTONS,
  },
];

/**
 * «Помощь с подключением»: the connect screen first, a person second.
 *
 * `/dashboard?connect=help` is the cabinet's one deep link for this help — the
 * dashboard opens the connection screen through the operator's own door switch
 * (internal screen or the external subscription page), so the button never
 * bypasses that choice. The bot carries the query string in the Mini App path.
 */
const CONNECT_HELP_BUTTONS: ReadonlyArray<DefaultNotificationTemplateButton> = [
  { labelRu: '📲 Подключить', labelEn: '📲 Connect', kind: 'webApp', target: '/dashboard?connect=help' },
  { labelRu: '💬 Поддержка', labelEn: '💬 Support', kind: 'webApp', target: '/support' },
];

const CONNECT_HELP_ADVICE_RU =
  '\n\nОткройте экран подключения — он подскажет приложение для вашего устройства ' +
  'и добавит подписку в одно касание. Если что-то не выйдет, напишите нам: поможем.';

const CONNECT_HELP_ADVICE_EN =
  '\n\nOpen the connection screen: it suggests an app for your device and adds your ' +
  "subscription in one tap. If something doesn't work, message us and we'll help.";

/**
 * Sent once per subscription, N hours after it was bought (or granted), when
 * its VPN profile has verifiably never connected. Two types, one switch:
 *
 *   connect_help        the customer PAID (a paid trial and a partner-balance
 *                       purchase included) — the text may say «оплачена»;
 *   connect_help_trial  a free trial, an operator's gift, a promo or a 0 ₽
 *                       checkout — nothing was paid, so the text must not say
 *                       it was.
 *
 * No `{{name}}`: a customer who signed up on the web may have none, and a
 * message that opens with a bare comma reads broken. An operator who wants the
 * name can add it — the placeholder works as in every other template.
 */
const CONNECT_HELP_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: 'connect_help',
    title: 'Не получилось подключиться?',
    titleEn: "Couldn't connect?",
    body:
      'Подписка «{{plan}}» оплачена, но VPN на ней ещё ни разу не подключался.' +
      CONNECT_HELP_ADVICE_RU,
    bodyEn:
      "Your “{{plan}}” subscription is paid, but the VPN hasn't connected on it yet." +
      CONNECT_HELP_ADVICE_EN,
    buttons: CONNECT_HELP_BUTTONS,
  },
  {
    type: 'connect_help_trial',
    title: 'Не получилось подключиться?',
    titleEn: "Couldn't connect?",
    body:
      'Подписка «{{plan}}» уже работает, но VPN на ней ещё ни разу не подключался.' +
      CONNECT_HELP_ADVICE_RU,
    bodyEn:
      "Your “{{plan}}” subscription is active, but the VPN hasn't connected on it yet." +
      CONNECT_HELP_ADVICE_EN,
    buttons: CONNECT_HELP_BUTTONS,
  },
];

/**
 * «Купить снова»: the cabinet's add-on purchase, for the subscription the
 * notice is about — the notice carries `subscriptionId`, and the fanout adds
 * it to a bare `/addons` (`linkButtonsToSubscription`), so the page opens on
 * that subscription's offers instead of asking which one.
 */
const ADD_ON_BUTTONS: ReadonlyArray<DefaultNotificationTemplateButton> = [
  { labelRu: '🔁 Купить снова', labelEn: '🔁 Buy again', kind: 'webApp', target: '/addons' },
  { labelRu: '🏠 Главное меню', labelEn: '🏠 Main menu', kind: 'callback', target: 'menu:main' },
];

/** A device add-on's notice: the devices page beside «Купить снова» — where the customer chooses which stay. */
const ADD_ON_DEVICE_BUTTONS: ReadonlyArray<DefaultNotificationTemplateButton> = [
  { labelRu: '🔁 Купить снова', labelEn: '🔁 Buy again', kind: 'webApp', target: '/addons' },
  { labelRu: '📱 Устройства', labelEn: '📱 Devices', kind: 'webApp', target: '/subscription/devices' },
];

const ADD_ON_RENEWAL_RU = '\n\nПродление подписки опцию не продлевает: когда она закончится, её можно купить снова.';
const ADD_ON_RENEWAL_EN =
  '\n\nRenewing the subscription does not renew the add-on: once it ends, you can buy it again.';

/**
 * A dated add-on — one bought while the durable model is on — three days
 * before it ends and when it has ended (`AddOnExpiryNoticeService`). Add-ons
 * bought before the model have no end and get neither.
 *
 * EIGHT TEMPLATES, because a device add-on's end means two different things: with
 * `ADDON_DEVICE_CLEANUP_AUTO` on, the extra devices are disconnected by
 * themselves, newest first; with it off, they stay and new ones over the limit
 * do not connect. And a traffic add-on that ends with Remnawave's traffic reset
 * (stage 4, «Докупка трафика до сброса») has its own pair: it names the reset,
 * with its zone, and says the limit goes back to the plan's — not «продление
 * опцию не продлевает», which is about a different end. Each text is written
 * out whole, where the operator reads and edits it in «Карта бота», and the
 * sender picks the one for the add-on and the flag. The customer has ONE
 * switch per moment for all four (`SUBSCRIBER_SWITCH_OF_TYPE`).
 *
 * A reset add-on on a daily or weekly reset gets neither of its two: a notice
 * every night or every week says nothing the purchase screen and «Мои опции»
 * did not, and its end is the moment the customer's counter starts again
 * (`AddOnExpiryNoticeService`).
 *
 * The words are the cabinet's own: «Дополнительные опции» / «Мои опции» in
 * Russian, "Add-ons" in English.
 *
 * The placeholders: `{{addon}}` the add-on's name as it was sold,
 * `{{addonValue}}` «+2 устройства» / «+10 ГБ», `{{addonAmount}}` the same
 * without the plus, `{{endsDate}}` / `{{endsTime}}` / `{{endsDateTime}}` when
 * it ends, in the operator's time zone; for a reset add-on `{{resetDateTime}}`
 * «1 октября в 03:20 по Москве» (and its parts `{{resetDate}}`, `{{resetTime}}`,
 * `{{resetZone}}`), the reset itself rather than the moment the add-on is taken
 * off half an hour later; `{{plan}}`, `{{profile}}` and the subscription's own
 * `{{expiresDate}}` as in the expiry notices.
 */
const ADD_ON_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: 'addon_ends_in_3_days',
    title: '⏳ Дополнительный трафик заканчивается через 3 дня',
    titleEn: '⏳ Extra traffic ends in 3 days',
    body:
      'Опция «{{addon}}» ({{addonValue}}) к подписке «{{plan}}» действует до {{endsDateTime}}. ' +
      'После этого лимит трафика станет меньше на {{addonAmount}}.{{addonPart}}' +
      ADD_ON_RENEWAL_RU,
    bodyEn:
      'The add-on “{{addon}}” ({{addonValue}}) to your “{{plan}}” subscription runs until {{endsDateTime}}. ' +
      'After that, your traffic limit goes down by {{addonAmount}}.{{addonPart}}' +
      ADD_ON_RENEWAL_EN,
    buttons: ADD_ON_BUTTONS,
  },
  {
    type: 'addon_ended',
    title: '⌛ Дополнительный трафик закончился',
    titleEn: '⌛ Extra traffic has ended',
    body:
      'Опция «{{addon}}» ({{addonValue}}) к подписке «{{plan}}» закончилась {{endsDateTime}}: ' +
      'лимит трафика стал меньше на {{addonAmount}}.{{addonPart}}\n\nЕё можно купить снова.',
    bodyEn:
      'The add-on “{{addon}}” ({{addonValue}}) to your “{{plan}}” subscription ended on {{endsDateTime}}: ' +
      'your traffic limit went down by {{addonAmount}}.{{addonPart}}\n\nYou can buy it again.',
    buttons: ADD_ON_BUTTONS,
  },
  {
    // Traffic that ends with Remnawave's traffic reset (a monthly one: a daily
    // or weekly reset gets no notice at all).
    type: 'addon_reset_ends_in_3_days',
    title: '⏳ Дополнительный трафик заканчивается через 3 дня',
    titleEn: '⏳ Extra traffic ends in 3 days',
    body:
      'Опция «{{addon}}» ({{addonValue}}) к подписке «{{plan}}» действует до сброса трафика {{resetDateTime}}; ' +
      'после сброса лимит вернётся к тарифу.{{addonPart}}',
    bodyEn:
      'The add-on “{{addon}}” ({{addonValue}}) to your “{{plan}}” subscription runs until the traffic reset on ' +
      '{{resetDateTime}}; after the reset, your traffic limit goes back to your plan’s.{{addonPart}}',
    buttons: ADD_ON_BUTTONS,
  },
  {
    type: 'addon_reset_ended',
    title: '⌛ Дополнительный трафик закончился',
    titleEn: '⌛ Extra traffic has ended',
    body:
      'Опция «{{addon}}» ({{addonValue}}) к подписке «{{plan}}» закончилась со сбросом трафика {{resetDateTime}}: ' +
      'лимит вернулся к тарифу.{{addonPart}}\n\nЕё можно купить снова.',
    bodyEn:
      'The add-on “{{addon}}” ({{addonValue}}) to your “{{plan}}” subscription ended with the traffic reset on ' +
      '{{resetDateTime}}: your traffic limit is back to your plan’s.{{addonPart}}\n\nYou can buy it again.',
    buttons: ADD_ON_BUTTONS,
  },
  {
    // `ADDON_DEVICE_CLEANUP_AUTO` off: the devices stay, new ones do not connect.
    type: 'addon_devices_ends_in_3_days',
    title: '⏳ Дополнительные устройства заканчиваются через 3 дня',
    titleEn: '⏳ Extra devices end in 3 days',
    body:
      'Опция «{{addon}}» ({{addonValue}}) к подписке «{{plan}}» действует до {{endsDateTime}}. ' +
      'После этого новые устройства сверх лимита подключить не получится.' +
      ADD_ON_RENEWAL_RU,
    bodyEn:
      'The add-on “{{addon}}” ({{addonValue}}) to your “{{plan}}” subscription runs until {{endsDateTime}}. ' +
      'After that, new devices over the limit will not connect.' +
      ADD_ON_RENEWAL_EN,
    buttons: ADD_ON_DEVICE_BUTTONS,
  },
  {
    type: 'addon_devices_ended',
    title: '⌛ Дополнительные устройства закончились',
    titleEn: '⌛ Extra devices have ended',
    body:
      'Опция «{{addon}}» ({{addonValue}}) к подписке «{{plan}}» закончилась {{endsDateTime}}. ' +
      'Новые устройства сверх лимита подключить не получится.\n\nЕё можно купить снова.',
    bodyEn:
      'The add-on “{{addon}}” ({{addonValue}}) to your “{{plan}}” subscription ended on {{endsDateTime}}. ' +
      'New devices over the limit will not connect.\n\nYou can buy it again.',
    buttons: ADD_ON_DEVICE_BUTTONS,
  },
  {
    // `ADDON_DEVICE_CLEANUP_AUTO` on: the extra devices go by themselves, newest first.
    type: 'addon_devices_auto_ends_in_3_days',
    title: '⏳ Дополнительные устройства заканчиваются через 3 дня',
    titleEn: '⏳ Extra devices end in 3 days',
    body:
      'Опция «{{addon}}» ({{addonValue}}) к подписке «{{plan}}» действует до {{endsDateTime}}. ' +
      'После этого лишние устройства отключатся сами — сначала самые новые. ' +
      'Чтобы выбрать, какие оставить, отключите лишние заранее: «Подписка» → «Управление устройствами».' +
      ADD_ON_RENEWAL_RU,
    bodyEn:
      'The add-on “{{addon}}” ({{addonValue}}) to your “{{plan}}” subscription runs until {{endsDateTime}}. ' +
      'After that, the extra devices are disconnected automatically, newest first. ' +
      'To choose which ones stay, disconnect the extra ones yourself beforehand: “Subscription” → “Manage devices”.' +
      ADD_ON_RENEWAL_EN,
    buttons: ADD_ON_DEVICE_BUTTONS,
  },
  {
    type: 'addon_devices_auto_ended',
    title: '⌛ Дополнительные устройства закончились',
    titleEn: '⌛ Extra devices have ended',
    body:
      'Опция «{{addon}}» ({{addonValue}}) к подписке «{{plan}}» закончилась {{endsDateTime}}. ' +
      'Лишние устройства отключаются сами — сначала самые новые.\n\nЕё можно купить снова.',
    bodyEn:
      'The add-on “{{addon}}” ({{addonValue}}) to your “{{plan}}” subscription ended on {{endsDateTime}}. ' +
      'The extra devices are being disconnected automatically, newest first.\n\nYou can buy it again.',
    buttons: ADD_ON_DEVICE_BUTTONS,
  },
];

/** The type of the notice to a customer whose paid add-on could not be applied (`ADD_ON_PAYMENT_TEMPLATES`). */
export const ADD_ON_NOT_APPLIED_NOTICE_TYPE = 'addon_not_applied';

/** The same notice for any other reason it could not be applied (FX5 item 5). */
export const ADD_ON_NOT_APPLIED_OTHER_NOTICE_TYPE = 'addon_not_applied_other';

/** The payment's problem is the operator's to sort out: the customer's way to them. */
const ADD_ON_NOT_APPLIED_BUTTONS: ReadonlyArray<DefaultNotificationTemplateButton> = [
  { labelRu: '💬 Поддержка', labelEn: '💬 Support', kind: 'webApp', target: '/support' },
  { labelRu: '🏠 Главное меню', labelEn: '🏠 Main menu', kind: 'callback', target: 'menu:main' },
];

/**
 * A paid add-on the payment could not apply. The operator gets the card
 * «Докупка оплачена, но не применена» and decides about the money — nothing is
 * refunded by itself — and the customer, who used to be told nothing while the
 * return page showed a completed payment, gets ONE of these notices
 * (`PaymentSubscriptionMutationService.applyAddOnTopUp`):
 *  - `addon_not_applied` — the subscription was no longer active when the
 *    money came in (review R3a-07), in the owner's words;
 *  - `addon_not_applied_other` — any other reason (FX5 item 5): paid after the
 *    quoted end, no term, no end, a catalogue value that adds nothing — the
 *    same sentence without the clause about the subscription.
 * `{{addon}}` is the add-on's name as it was sold. Not a switch the customer
 * may turn off: it is about their money.
 */
const ADD_ON_PAYMENT_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: ADD_ON_NOT_APPLIED_NOTICE_TYPE,
    title: '⚠️ Докупка не применена',
    titleEn: '⚠️ Add-on not applied',
    body:
      'Оплата докупки «{{addon}}» получена, но применить её не удалось — подписка сейчас не активна. ' +
      'Мы разберёмся и свяжемся с вами.',
    bodyEn:
      'We received your payment for the add-on “{{addon}}”, but could not apply it — your subscription ' +
      'is not active right now. We will look into it and get back to you.',
    buttons: ADD_ON_NOT_APPLIED_BUTTONS,
  },
  {
    type: ADD_ON_NOT_APPLIED_OTHER_NOTICE_TYPE,
    title: '⚠️ Докупка не применена',
    titleEn: '⚠️ Add-on not applied',
    body: 'Оплата докупки «{{addon}}» получена, но применить её не удалось. Мы разберёмся и свяжемся с вами.',
    bodyEn:
      'We received your payment for the add-on “{{addon}}”, but could not apply it. ' +
      'We will look into it and get back to you.',
    buttons: ADD_ON_NOT_APPLIED_BUTTONS,
  },
];

/**
 * The notice to a customer whose first automatic SBP charge (Antilopay) did not
 * come: it failed, or the subscription ended at the bank before it. Since
 * 18.10.2026 the plan comes with that charge and only with it
 * (`deliversOnCharge`), so nothing was given — the owner's words: «Автосписание
 * не прошло, доступ закрыт» with «Продлить подписку». Two types, as the button
 * must go where the customer can pay:
 *  - `autopay_first_charge_failed` — the sign-up renewed (or changed the plan
 *    of) a subscription the customer has: «🔄 Продлить подписку» → `/renew`;
 *  - `autopay_first_charge_failed_new` — it would have made a new one, and the
 *    renewal page has nothing to renew: «🛒 Оформить подписку» → `/plans`.
 * `{{plan}}` and `{{amount}}` are the plan and the sum of the charge. Not a
 * switch the customer may turn off: it is about their access and their money
 * (`MAILABLE_WITHOUT_SWITCH_TYPES`). Sent once per sign-up
 * (`ProviderSubscriptionService.settleUnpaidSignUp`).
 */
export const AUTOPAY_FIRST_CHARGE_FAILED_NOTICE_TYPE = 'autopay_first_charge_failed';

/** The same notice for a sign-up that would have made a new subscription. */
export const AUTOPAY_FIRST_CHARGE_FAILED_NEW_NOTICE_TYPE = 'autopay_first_charge_failed_new';

const AUTOPAY_FIRST_CHARGE_FAILED_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  {
    type: AUTOPAY_FIRST_CHARGE_FAILED_NOTICE_TYPE,
    title: '⚠️ Автосписание не прошло',
    titleEn: '⚠️ Automatic charge failed',
    body:
      'Привет, {{name}}! Первое автосписание {{amount}} ₽ через СБП не прошло, поэтому подписка «{{plan}}» не продлена. ' +
      'Продлите её, чтобы VPN продолжил работать.',
    bodyEn:
      'Hi, {{name}}! The first automatic charge of {{amount}} RUB via SBP did not go through, so your subscription ' +
      '“{{plan}}” was not renewed. Renew it to keep the VPN working.',
    buttons: EXPIRY_BUTTONS,
  },
  {
    type: AUTOPAY_FIRST_CHARGE_FAILED_NEW_NOTICE_TYPE,
    title: '⚠️ Автосписание не прошло',
    titleEn: '⚠️ Automatic charge failed',
    body:
      'Привет, {{name}}! Первое автосписание {{amount}} ₽ через СБП не прошло, поэтому подписка «{{plan}}» не оформлена ' +
      'и доступа к VPN нет. Оформите подписку снова — это пара минут.',
    bodyEn:
      'Hi, {{name}}! The first automatic charge of {{amount}} RUB via SBP did not go through, so the subscription ' +
      '“{{plan}}” was not set up and there is no VPN access. Set it up again — it takes a couple of minutes.',
    buttons: [
      { labelRu: '🛒 Оформить подписку', labelEn: '🛒 Get a subscription', kind: 'webApp', target: '/plans' },
      { labelRu: '🏠 Главное меню', labelEn: '🏠 Main menu', kind: 'callback', target: 'menu:main' },
    ],
  },
];

export const DEFAULT_NOTIFICATION_TEMPLATES: ReadonlyArray<DefaultNotificationTemplate> = [
  ...DURATION_TEMPLATES,
  ...ADD_ON_TEMPLATES,
  ...ADD_ON_PAYMENT_TEMPLATES,
  ...AUTOPAY_FIRST_CHARGE_FAILED_TEMPLATES,
  ...REFERRAL_TEMPLATES,
  ...POINTS_TEMPLATES,
  ...CONTEST_TEMPLATES,
  ...PARTNER_TEMPLATES,
  ...ADVERTISING_TEMPLATES,
  ...SYSTEM_TEMPLATES,
  ...SUPPORT_TEMPLATES,
  ...CONNECT_HELP_TEMPLATES,
];
