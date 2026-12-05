import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

import {
  EVENT_TYPES,
  SystemEventsService,
  type SystemEventPayload,
} from '../../../common/services/system-events.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { EmailDeliveryService } from './email-delivery.service';
import { coerceNotificationLocale } from '../../notifications/utils/notification-template-locale.util';

/**
 * Events about the ACCOUNT'S OWN CREDENTIALS. Their letters go only to the
 * address the web account VERIFIED — never to an unconfirmed one, which may be
 * a typo and so a stranger, and never to `User.email`, which an import or a
 * social sign-up can set without anybody confirming it. Without a verified
 * address the letter is not sent: a notice about somebody's password is worse
 * than no notice when it reaches somebody else.
 */
export const VERIFIED_ADDRESS_ONLY_EVENTS: ReadonlySet<string> = new Set<string>([
  EVENT_TYPES.AUTH_PASSWORD_RECOVERY,
  EVENT_TYPES.AUTH_PASSWORD_CHANGED,
  EVENT_TYPES.AUTH_WEB_LOGIN,
]);

/**
 * Bridges SystemEventsService → Email delivery.
 *
 * Listens to system events via `registerHook()` and sends an email for an
 * event that has ALL of:
 *   1. a notification template in the catalogue with the SAME `type`, ACTIVE;
 *   2. a target user in the event's metadata, with an address this bridge may
 *      use (verified-only for the credential events above);
 *   3. SMTP switched on (`Settings.systemNotifications.email.enabled`).
 *
 * WHICH events actually reach the inbox
 * ──────────────────────────────────────
 * This comment used to list five types — `subscription.expired`,
 * `payment.completed`, `payment.failed`, `auth.password_recovery`,
 * `user.web_registered` — and said they were «configurable via Settings».
 * None of the five has a template in the catalogue
 * (`default-templates.catalog.ts`), so the lookup below refused every one of
 * them; nothing read a setting, and no switch ever existed. The list was a
 * promise in a doc comment that no screen or customer could observe.
 *
 * What CAN go out is exactly what the catalogue holds a template for and an
 * emitter fires with a `userId`: today the partner events
 * (`partner.earning`, `partner.withdrawal_approved|rejected`) and any template
 * the operator adds for an event type the panel already emits. There is no
 * per-type enable switch beyond `notifyUsers`, and there is deliberately no
 * second list here — the catalogue IS the list.
 *
 * This service does NOT send emails for admin-only events (audit, system).
 */
@Injectable()
export class EmailEventBridgeService implements OnModuleInit {
  private readonly logger = new Logger(EmailEventBridgeService.name);

  public constructor(
    private readonly systemEventsService: SystemEventsService,
    private readonly emailDeliveryService: EmailDeliveryService,
    private readonly prismaService: PrismaService,
  ) {}

  public onModuleInit(): void {
    this.systemEventsService.registerHook((event) => {
      void this.handleEvent(event).catch((err) => {
        this.logger.warn(`Email bridge error: ${(err as Error).message}`);
      });
    });
    this.logger.log('Email event bridge installed');
  }

  private async handleEvent(event: SystemEventPayload & { timestamp: string }): Promise<void> {
    // Only process user-facing events that have a userId in metadata
    const userId = this.extractUserId(event.metadata);
    if (!userId) return;

    // Check if this event type has an email template
    const template = await this.prismaService.notificationTemplate.findUnique({
      where: { type: event.type },
      select: { isActive: true },
    });
    if (!template?.isActive) return;

    // Resolve user email
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        name: true,
        // Without this the letter is Russian for everybody.
        language: true,
        webAccount: { select: { email: true, emailVerifiedAt: true } },
      },
    });

    const email = VERIFIED_ADDRESS_ONLY_EVENTS.has(event.type)
      ? user?.webAccount?.emailVerifiedAt
        ? user.webAccount.email
        : null
      : (user?.email ?? user?.webAccount?.email);
    if (!email) return;

    // Build variables from event metadata
    const variables: Record<string, string | number | null> = {
      name: user?.name ?? 'User',
      email,
      ...(event.metadata as Record<string, string | number | null> ?? {}),
    };

    await this.emailDeliveryService.send({
      to: email,
      // `event.message` is the operator's own audit sentence and is Russian.
      // It is inert today — the renderer honours `subject` only on the
      // `rawHtml` path — but leaving it here invites somebody to add that
      // branch and ship operator prose into a customer's inbox. The template's
      // own localized title is the subject, so say nothing.
      templateType: event.type,
      variables,
      locale: coerceNotificationLocale(user?.language),
    });
  }

  private extractUserId(metadata: Record<string, unknown> | undefined): string | null {
    if (!metadata) return null;
    const userId = metadata.userId;
    return typeof userId === 'string' && userId.length > 0 ? userId : null;
  }
}
