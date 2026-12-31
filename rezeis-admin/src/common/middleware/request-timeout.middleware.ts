import { Injectable, NestMiddleware, RequestTimeoutException } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

/**
 * Global request timeout middleware.
 *
 * Aborts requests that exceed the configured timeout (default 30s).
 * Exceptions:
 *   - SSE streams (/internal/user/.../stream) - infinite timeout
 *   - File uploads (/admin/imports/..., /admin/broadcast/upload-media,
 *     /admin/faq/uploads) - 120s
 *   - Backup download (/admin/backup/download/...) - 120s
 *   - Plan migration start, preview and retry (/admin/plans/:id/migrations...) - 120s
 *   - Plan save, archive and unarchive (/admin/plans/:id, .../archive, .../unarchive) - 120s
 *   - Running an automation rule by hand (/admin/automations/rules/:id/run) - 120s
 *   - «Вернуть бессрочность» (/admin/subscriptions/lifetime-restore) - 120s
 *
 * This prevents slow/hung requests from consuming worker threads
 * indefinitely and protects against slowloris-style attacks.
 */
const DEFAULT_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;
/**
 * A branding video can be 100 MB (`AUTH_BACKGROUND_VIDEO_MAX_FILE_SIZE`).
 * At 120 s it fits only links above ~7 Mbps, and a phone-recorded clip is
 * exactly the file somebody uploads from a home connection: the request would
 * die mid-body and the operator would see a timeout for an upload that was
 * still going. 300 s is the backstop, not the expectation.
 */
const LARGE_UPLOAD_TIMEOUT_MS = 300_000;

/** Routes that accept a file big enough to need more than the upload budget. */
const LARGE_UPLOAD_PATTERNS = [/\/admin\/settings\/branding\/auth-background-upload(?:[?]|$)/];

const LONG_TIMEOUT_PATTERNS = [
  // THE FULL CUSTOMER EXPORT. Up to 20 000 rows across 41 columns, plus a walk
  // of the panel's whole device inventory when a device column is ticked. That
  // does not finish in thirty seconds on a real base, and what the operator got
  // instead was a 408 JSON body served under a `text/csv` disposition — while
  // the server kept working and the audit row recorded a successful export they
  // never received.
  /\/admin\/users\/export\//,
  /\/admin\/imports\//,
  /\/admin\/broadcast\/upload-media/,
  /\/admin\/faq\/uploads(?:[/?]|$)/,
  /\/admin\/settings\/branding\/auth-background-upload/,
  /\/admin\/backup\/download\//,
  // Both restore routes, and the reason the shapes differ: `restore/:filename`
  // ends in a slash, `restore-upload` ends at the path end. The pattern used to
  // be `restore\/` alone, so POST /admin/backup/restore-upload fell through to
  // the 30s default -- while the edge proxies advertise `client_max_body_size
  // 2g` for that exact path. A restore large enough to need the raised ceiling
  // was killed by the app three seconds into the minute it needed.
  /\/admin\/backup\/restore(?:-upload)?(?:[/?]|$)/,
  // MOVING A PLAN'S SUBSCRIPTIONS BEFORE ITS DELETE: start, preview, retry.
  // Starting locks the plan, resolves every subscription on it (a JSON-path
  // scan no index serves) and inserts the items inside a 60 s transaction
  // (`PLAN_MIGRATION_CREATE_TIMEOUT_MS`); the preview's first page computes the
  // whole plan's summary; a sync retry re-drives failed jobs one by one. The
  // delete dialog waits 120 s for each. At the 30 s default the app answered a
  // 408 while the handler went on and committed: the dialog read "could not
  // start" and stayed on the preview while the move ran, and a large plan could
  // never be previewed at all. The run's status, `current` and the subscription
  // list stay at the default — they are short reads the dialog polls.
  /\/admin\/plans\/[^/?]+\/migrations(?:\/preview|\/[^/?]+\/retry)?(?:[?]|$)/,
  // «ТАРИФЫ» → «РЕДАКТИРОВАТЬ ТАРИФ» → «СОХРАНИТЬ» (PATCH /admin/plans/:planId),
  // and every other door into the very same save (`PlansAdminService.
  // updatePlan`): the card's «Переключить активность тарифа» (the same PATCH),
  // «Архивировать тариф» and «Восстановить тариф» (POST …/:planId/archive,
  // …/:planId/unarchive). The save moves every subscriber of the plan inside
  // its transaction — the snapshot's keys, the squads, their pushes — which
  // may take up to 25 s on a big plan (`PLAN_SAVE_TRANSACTION_OPTIONS`), after
  // the validation has asked Remnawave for its squads and before the pushes
  // are queued. At the 30 s default the app answered 408 while the save went
  // on and committed, and the operator read «не сохранилось» (review R5-03).
  // The page sends these four with the same 120 s (`PLAN_SAVE_TIMEOUT_MS`,
  // `web/src/features/plans/plans-api.ts`), not its client-wide 30 s. The GET
  // and the DELETE of the same path share the widening, which costs them
  // nothing; the literal routes beside it (`reorder`, `unknown-squads`) and
  // `…/move` do not.
  /\/admin\/plans\/(?!(?:reorder|unknown-squads)(?:[?]|$))[^/?]+(?:\/(?:un)?archive)?(?:[?]|$)/,
  // RUNNING A RULE BY HAND. The run is synchronous — «Запустить сейчас» waits
  // for every action's result — and one rule can outlast thirty seconds on its
  // own: an audience action resolves a cohort and raises a hint for up to five
  // hundred customers one by one, and each `webhook_post` may take its full
  // 10 s. At the default the app answered 408 while the run went on and wrote
  // its execution row, so the operator read a failure for a run that happened.
  // Only the run itself: the rule's reads, save, toggle and execution log stay
  // at the default.
  /\/admin\/automations\/rules\/[^/?]+\/run(?:[?]|$)/,
  // «ВЕРНУТЬ БЕССРОЧНОСТЬ». The POST restores up to 200 subscriptions, each in
  // a transaction of its own — the term model, the add-ons it brings back, the
  // projection, the audit row — and the tab sends them fifty at a time. At the
  // default the app answered 408 while the restores went on and committed, and
  // the tab showed «Нет ответа» for rows that were restored. The census GET
  // shares the path and is a single bounded read; the extra time costs it
  // nothing. Nothing else under /admin/subscriptions is widened.
  /\/admin\/subscriptions\/lifetime-restore(?:[?]|$)/,
];

// `:userRef` on the SSE stream is EITHER a numeric telegramId OR a CUID
// reiwa_id — the cabinet prefers the WebSession reiwa_id (see reiwa's
// `resolveUserIdentity`), so most real streams carry a CUID. A `\d+` class
// here would let those fall through to the 30s default instead of the
// no-timeout branch.
const INFINITE_TIMEOUT_PATTERNS = [/\/internal\/user\/[^/]+\/stream(?:[/?]|$)/, /\/realtime/];

@Injectable()
export class RequestTimeoutMiddleware implements NestMiddleware {
  public use(req: Request, res: Response, next: NextFunction): void {
    const path = req.originalUrl ?? req.url;
    const timeout = resolveRequestTimeoutMs(path, req.method);

    // SSE/WebSocket streams — no timeout
    if (timeout === null) {
      next();
      return;
    }

    // File uploads / downloads — extended timeout
    const timer = setTimeout(() => {
      if (!res.headersSent) {
        const error = new RequestTimeoutException(`Request timed out after ${timeout}ms`);
        res.status(408).json({
          statusCode: 408,
          message: error.message,
          error: 'Request Timeout',
        });
      }
    }, timeout);

    // Clear timeout when response finishes
    res.on('finish', () => clearTimeout(timer));
    res.on('close', () => clearTimeout(timer));

    next();
  }
}

/** Resolve timeout policy independently so special routes are regression-testable. */
export function resolveRequestTimeoutMs(path: string, method?: string): number | null {
  // Both phases upload the same SDK 3.3 archive, up to 50 MiB.
  if (method === 'POST' && /^\/(?:api\/)?admin\/extensions\/(?:inspect|installations)\/?(?:\?|$)/.test(path)) {
    return LARGE_UPLOAD_TIMEOUT_MS;
  }
  // The operator agent may need 90 seconds to confirm a container change.
  // Restoring a signed snapshot includes upload time plus a DB transaction.
  if (method === 'POST' &&
      /^\/(?:api\/)?admin\/extensions\/installations\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/platform\/(?:control|restore)\/?(?:\?|$)/i.test(path)) {
    return UPLOAD_TIMEOUT_MS;
  }
  if (INFINITE_TIMEOUT_PATTERNS.some((pattern) => pattern.test(path))) return null;
  if (LARGE_UPLOAD_PATTERNS.some((pattern) => pattern.test(path))) return LARGE_UPLOAD_TIMEOUT_MS;
  if (LONG_TIMEOUT_PATTERNS.some((pattern) => pattern.test(path))) return UPLOAD_TIMEOUT_MS;
  return DEFAULT_TIMEOUT_MS;
}
