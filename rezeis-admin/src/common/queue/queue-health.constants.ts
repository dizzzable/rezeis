import { ADD_ON_CUTOVER_QUEUE } from '../../modules/add-on-entitlements/add-on-cutover.constants';
import { ADD_ON_EXPIRY_NOTICE_QUEUE } from '../../modules/add-on-entitlements/addon-expiry-notice.constants';
import { AUTOMATION_QUEUE } from '../../modules/automations/automations.constants';
import { BACKUP_QUEUE } from '../../modules/backup/backup.constants';
import { BROADCAST_DELIVERY_QUEUE } from '../../modules/broadcast/broadcast.constants';
import { CONFIG_DELIVERY_CHECK_QUEUE } from '../../modules/bot-config/config-versions/config-versions.constants';
import { EMAIL_QUEUE } from '../../modules/email/email.constants';
import { IMPORT_QUEUE } from '../../modules/imports/imports.constants';
import { REIWA_RELAY_QUEUE } from '../../modules/notifications/reiwa-relay.constants';
import { TELEGRAM_DIRECT_QUEUE } from '../../modules/notifications/telegram-direct.constants';
import { MOY_NALOG_QUEUE } from '../../modules/payments/constants/moy-nalog.constant';
import { PAYMENT_RECONCILIATION_QUEUE } from '../../modules/payments/constants/payment-reconciliation.constant';
import { PLAN_MIGRATION_QUEUE } from '../../modules/plans/migrations/plan-migration.constants';
import { PROFILE_SYNC_QUEUE } from '../../modules/profile-sync/profile-sync.constants';
import { SUPPORT_AI_QUEUE } from '../../modules/support-tickets/support-ai.constants';
import { WEBHOOK_DELIVERY_QUEUE } from '../../modules/webhooks/webhooks.constants';

/**
 * Every queue a BullMQ processor consumes, named once for the health probe.
 *
 * `HealthService` used to `getJobCounts()` on ONE queue — the broadcast one —
 * and call the result "BullMQ queue health (no stalled workers)". Fifteen
 * queues, backups and payment reconciliation among them, were never looked at,
 * so a queue whose workers had all died reported the panel healthy while its
 * jobs piled up.
 *
 * A hand-maintained list, deliberately: a new `@Processor` that is not added
 * here is invisible to the probe, and there is no decorator metadata to read
 * without booting Nest. `test/queue-health-covers-processors.spec.ts` scans
 * `src` for `@Processor(` and fails when a name is missing, so the list cannot
 * quietly fall behind.
 */
export const HEALTH_PROBED_QUEUE_NAMES: readonly string[] = [
  ADD_ON_CUTOVER_QUEUE,
  ADD_ON_EXPIRY_NOTICE_QUEUE,
  AUTOMATION_QUEUE,
  BACKUP_QUEUE,
  BROADCAST_DELIVERY_QUEUE,
  CONFIG_DELIVERY_CHECK_QUEUE,
  EMAIL_QUEUE,
  IMPORT_QUEUE,
  MOY_NALOG_QUEUE,
  PAYMENT_RECONCILIATION_QUEUE,
  PLAN_MIGRATION_QUEUE,
  PROFILE_SYNC_QUEUE,
  REIWA_RELAY_QUEUE,
  SUPPORT_AI_QUEUE,
  TELEGRAM_DIRECT_QUEUE,
  WEBHOOK_DELIVERY_QUEUE,
];

/** DI token holding the `Queue` instances the health probe reads. */
export const QUEUE_HEALTH_PROBES = 'QUEUE_HEALTH_PROBES';
