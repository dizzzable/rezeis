import { Injectable } from '@nestjs/common';

import { ConfigDeliveryState } from './config-delivery-state';
import {
  CONFIG_DELIVERY_REPORT_FRESH_MS,
  CONFIG_VERSION_CONSUMERS,
  CONFIG_VERSION_KEYS,
  type ConfigVersionConsumer,
  type ConfigVersionKey,
} from './config-versions.constants';
import { ConfigVersionsService } from './config-versions.service';

/** One process's copy of one group, as the cabinet last reported it. */
export interface ConfigDeliveryConsumerView {
  readonly consumer: ConfigVersionConsumer;
  /** The version the process holds; `null` when it holds nothing (its next read asks). */
  readonly held: string | null;
  /** Epoch ms of the last poll that reported this group; `null` when it never did. */
  readonly reportedAt: number | null;
  /** A report younger than `CONFIG_DELIVERY_REPORT_FRESH_MS`. */
  readonly fresh: boolean;
  /** The report is fresh and holds either the current version or nothing. */
  readonly delivered: boolean;
}

/** One settings group: what the panel has now and what each process holds. */
export interface ConfigDeliveryGroupView {
  readonly key: ConfigVersionKey;
  /** The version the internal routes would serve now; `null` when it could not be computed. */
  readonly current: string | null;
  readonly consumers: readonly ConfigDeliveryConsumerView[];
}

/** The operator's read-only view of the cabinet's config delivery (`GET /admin/bot-config/delivery`). */
export interface ConfigDeliveryView {
  readonly checkedAt: string;
  readonly groups: readonly ConfigDeliveryGroupView[];
}

/**
 * ConfigDeliveryViewService
 * ─────────────────────────
 * Reads what the delivery check reads — the panel's versions and the cabinet's
 * last report per process — and hands the operator the same evidence: which
 * settings group the cabinet holds the current version of, which it has not
 * taken, and which process has gone quiet. Nothing is warned here; the check
 * still owns the two-minute card (`ConfigDeliveryCheckService`).
 *
 * No report for a consumer means "it has never polled" — shown as such, not as
 * a failure: the panel cannot tell a cabinet from before the version poll from
 * one that is simply down (the check has the same limit).
 */
@Injectable()
export class ConfigDeliveryViewService {
  public constructor(
    private readonly versions: ConfigVersionsService,
    private readonly state: ConfigDeliveryState,
  ) {}

  public async view(now: number = Date.now()): Promise<ConfigDeliveryView> {
    const [current, reports] = await Promise.all([this.versions.current(), this.state.reports()]);
    const groups: ConfigDeliveryGroupView[] = CONFIG_VERSION_KEYS.filter(
      (key) => current[key] !== undefined,
    ).map((key) => {
      const version = current[key] ?? null;
      const consumers = CONFIG_VERSION_CONSUMERS.map((consumer): ConfigDeliveryConsumerView => {
        const report = reports[consumer];
        const held = report !== null && Object.prototype.hasOwnProperty.call(report.held, key)
          ? report.held[key] ?? null
          : null;
        const reportedAt = report?.reportedAt ?? null;
        const fresh = reportedAt !== null && now - reportedAt <= CONFIG_DELIVERY_REPORT_FRESH_MS;
        return {
          consumer,
          held,
          reportedAt,
          fresh,
          delivered: fresh && (held === null || held === version),
        };
      });
      return { key, current: version, consumers };
    });
    return { checkedAt: new Date(now).toISOString(), groups };
  }
}
