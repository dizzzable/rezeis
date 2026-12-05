import {
  AutomationExecutionStatus,
  AutomationTriggerKind,
} from '@prisma/client';

import { AutomationActionDefinition, AutomationActionResult } from './automation-action.interface';
import { LogicExpression } from '../utils/expression-evaluator';

/**
 * Public projection of an `AutomationRule` row. The frontend rule editor
 * round-trips this shape, so any new field MUST be additive (the editor
 * preserves unknown fields verbatim).
 */
export interface AutomationRuleInterface {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly isEnabled: boolean;
  readonly triggerKind: AutomationTriggerKind;
  readonly triggerSpec: string;
  readonly conditions: LogicExpression | null;
  readonly actions: readonly AutomationActionDefinition[];
  readonly createdById: string | null;
  readonly lastRunAt: string | null;
  readonly lastRunStatus: AutomationExecutionStatus | null;
  readonly lastRunMessage: string | null;
  readonly runCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Public projection of `AutomationExecution` row. */
export interface AutomationExecutionInterface {
  readonly id: string;
  readonly ruleId: string;
  readonly status: AutomationExecutionStatus;
  readonly trigger: string;
  readonly triggerPayload: Readonly<Record<string, unknown>>;
  readonly actionResults: readonly AutomationActionResult[];
  readonly errorMessage: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly durationMs: number | null;
  readonly createdAt: string;
}

export interface ListExecutionsResult {
  readonly items: readonly AutomationExecutionInterface[];
  readonly nextCursor: string | null;
}

/**
 * What one `show_hint_to_audience` in a previewed rule would find — resolved,
 * never acted on. `matched` is how many customers the audience holds right now
 * (capped at the run's ceiling, `truncated` says so); `cause`/`limit` carry a
 * refusal the same way the action's own result does.
 */
export interface AutomationPreviewAudience {
  readonly index: number;
  readonly hintKey: string | null;
  readonly audience: string | null;
  /**
   * `resolved` — the audience was worked out and nobody was hinted;
   * `blind` — the panel cannot tell right now who connected;
   * `refused` — too large for a pop-up, or the query was stopped;
   * `unavailable` — this panel cannot resolve audiences at all.
   */
  readonly kind: 'resolved' | 'blind' | 'refused' | 'unavailable';
  readonly matched: number | null;
  readonly truncated: boolean;
  readonly cause: string | null;
  readonly limit: number | null;
  readonly reason: string | null;
}

/**
 * Answer to «Проверить на примере» — a DRY RUN: what this rule would do with
 * the payload given, and nothing done.
 *
 * It exists because a rule with conditions could not be tried before it was
 * switched on: «Запустить сейчас» is a real run, so the only way to find out
 * whether the conditions matched was to let the actions happen and read the
 * log. Here the condition gate is evaluated against a payload the operator
 * types, every action is named, and an audience action reports who it would
 * reach — with no webhook sent, nobody blocked and no hint queued.
 */
export interface AutomationRulePreview {
  /** The condition gate, exactly as the executor asks it. */
  readonly conditions: {
    readonly configured: boolean;
    readonly matched: boolean;
    /** Why the condition gate could not be read, when the stored rule is broken. */
    readonly problem: string | null;
  };
  /** True when the actions would run — i.e. the condition gate passed. */
  readonly wouldRun: boolean;
  readonly actions: readonly {
    readonly index: number;
    readonly type: string;
    /** A type this panel knows, on a gate that passed. */
    readonly wouldRun: boolean;
    /** Why it would not run, in English for an older client; `null` when it would. */
    readonly why: string | null;
  }[];
  readonly audiences: readonly AutomationPreviewAudience[];
}
