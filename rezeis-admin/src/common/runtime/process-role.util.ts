import { Logger } from '@nestjs/common';

/**
 * Process roles for the rezeis-admin runtime.
 *
 * The same Nest application bootstraps both the HTTP API container and
 * the background worker container. Most modules behave identically in
 * both — Prisma, services, BullMQ producers, the request pipeline — but
 * `@Cron` jobs MUST run in exactly one process to avoid double-firing
 * (every tick would be executed twice, leading to duplicated audit
 * entries, double Telegram alerts, double "mark expired" passes, etc.).
 *
 * Roles
 *   - `api`    — HTTP API only. Cron jobs are skipped.
 *   - `worker` — background processing only. HTTP routes are still
 *     registered (Nest doesn't `app.listen()` in the worker entrypoint),
 *     but cron jobs run.
 *   - `all`    — single-container deployments (dev, small installs).
 *     Cron jobs run, HTTP listens, BullMQ processors attach.
 *
 * The role is read once from `RUID_PROCESS_ROLE`, defaulting to `all`,
 * and cached so service code never has to re-parse the env variable.
 */
export type ProcessRole = 'api' | 'worker' | 'all';

const VALID_ROLES: ReadonlySet<ProcessRole> = new Set<ProcessRole>(['api', 'worker', 'all']);
const LOGGER = new Logger('ProcessRole');

let cachedRole: ProcessRole | null = null;

export function getProcessRole(): ProcessRole {
  if (cachedRole !== null) {
    return cachedRole;
  }
  const raw = (process.env.RUID_PROCESS_ROLE ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'all') {
    cachedRole = 'all';
  } else if (VALID_ROLES.has(raw as ProcessRole)) {
    cachedRole = raw as ProcessRole;
  } else {
    LOGGER.warn(
      `Unknown RUID_PROCESS_ROLE "${raw}" — falling back to "all". ` +
        `Valid values: api, worker, all.`,
    );
    cachedRole = 'all';
  }
  return cachedRole;
}

/**
 * Whether this process has been displaced as THE scheduler by another one.
 *
 * Two containers both running `@Cron` fire every schedule twice — duplicated
 * audit rows, two backup dumps, two "mark expired" passes. The roles in compose
 * are supposed to prevent that, but nothing enforced it: two `all` containers,
 * or a second worker left running during an upgrade, both ran every tick.
 *
 * `WorkerHeartbeatService` claims a short Redis lease and flips this flag when
 * somebody else holds it; `shouldRunSchedules()` then goes quiet in the loser.
 * Default `false` (the lease is not lost) so the gap between boot and the first
 * lease tick behaves exactly as before.
 */
let schedulerLeaseLost = false;

/** The lease is ours (again): schedules may run. */
export function markSchedulerLeaseHeld(): void {
  schedulerLeaseLost = false;
}

/** Somebody else holds the scheduler lease: this process stays out of `@Cron`. */
export function markSchedulerLeaseLost(): void {
  schedulerLeaseLost = true;
}

export function isSchedulerLeaseLost(): boolean {
  return schedulerLeaseLost;
}

/**
 * Should the current process run scheduled (`@Cron`) jobs?
 *
 * `worker` and `all` run cron; `api` skips it. The function is safe to
 * call from a cron handler — it simply reads the cached role and lease flag.
 */
export function shouldRunSchedules(): boolean {
  const role = getProcessRole();
  if (role !== 'worker' && role !== 'all') return false;
  return !schedulerLeaseLost;
}

/**
 * Should the current process expose HTTP routes? Currently every role
 * does (the worker process loads controllers but does not call
 * `app.listen()`), but the helper exists so future split-containers can
 * gate Nest's HTTP middleware without touching call sites.
 */
export function shouldExposeHttp(): boolean {
  const role = getProcessRole();
  return role === 'api' || role === 'all';
}

/**
 * Should the current process consume BullMQ jobs?
 *
 * `api` does not: the same `AppModule` is loaded by both containers, and every
 * `@Processor` used to attach its worker in BOTH of them. That made the
 * API container a second consumer of every queue — backups, broadcasts,
 * payment reconciliation — so which container ran a job was a race, and a
 * queue could be drained by the container the operator was about to restart.
 * `docker-compose.yml` sets `RUID_PROCESS_ROLE` for exactly this distinction;
 * until now only `@Cron` honours it.
 *
 * `worker` and `all` consume: a single-container install has no other process
 * to do it.
 */
export function shouldRunProcessors(): boolean {
  return getProcessRole() !== 'api';
}

/**
 * BullMQ worker options for a `@Processor` decorator.
 *
 * Spread into the decorator's options: `{ concurrency: 1, ...processorWorkerRoleOptions() }`.
 * `autorun: false` builds the worker and its connection but never asks BullMQ
 * for jobs, which is the only per-decorator switch the library offers — the
 * decorator's options are evaluated at import time, before Nest exists, so
 * they read the role from the environment the container started with
 * (`docker-compose.yml` sets it, and `worker.ts` defaults it before boot).
 */
export function processorWorkerRoleOptions(): { readonly autorun: boolean } {
  return { autorun: shouldRunProcessors() };
}

/**
 * Fail fast on a misspelt role.
 *
 * `getProcessRole` used to fall back to `all` with a `logger.warn`, so
 * `RUID_PROCESS_ROLE=wroker` started EVERYTHING in BOTH containers without
 * anybody reading the warning — schedules fired twice, queues had two
 * consumers. An unknown value is an operator error worth refusing to boot for;
 * an EMPTY value stays valid and means `all` (single-container default).
 */
export function assertValidProcessRole(raw: string | undefined = process.env.RUID_PROCESS_ROLE): void {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '' || VALID_ROLES.has(value as ProcessRole)) return;
  throw new Error(
    `Unknown RUID_PROCESS_ROLE "${value}". Valid values: api, worker, all. ` +
      'Refusing to boot: a guessed role starts schedules and queue consumers in the wrong container.',
  );
}

/**
 * Test-only — clears the cache so subsequent reads pick up a new env
 * variable. Production code never calls this.
 */
export function _resetProcessRoleCacheForTests(): void {
  cachedRole = null;
  schedulerLeaseLost = false;
}
