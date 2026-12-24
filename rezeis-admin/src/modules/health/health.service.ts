import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { promises as fsp } from 'node:fs';

import { appConfig } from '../../common/config/app.config';
import { redisConfig } from '../../common/config/redis.config';
import { remnawaveConfig } from '../../common/config/remnawave.config';
import { PrismaService } from '../../common/prisma/prisma.service';
import { QUEUE_HEALTH_PROBES } from '../../common/queue/queue-health.constants';
import { BROADCAST_DELIVERY_QUEUE } from '../broadcast/broadcast.constants';
import { RemnawaveVersionService } from '../remnawave/services/remnawave-version.service';

interface ComponentHealth {
  readonly status: 'up' | 'down';
  readonly latencyMs?: number;
  readonly details?: string;
}

/**
 * How long one probe may take before its component is reported down.
 *
 * `/api/health` answers the compose healthcheck, whose `wget` docker kills
 * after 10 s in production (`docker-compose.yml`) and after 5 s in the e2e and
 * demo stacks. The four probes run side by side, so bounding each one at 3 s
 * bounds the whole answer at about 3 s — inside the tighter budget, with room
 * left for the response itself.
 *
 * Without it a stalled dependency made the endpoint hang instead of answering.
 * A paused Valkey keeps its TCP connection open and simply never replies, and
 * ioredis has no command timeout unless one is configured, so PING — and
 * `getJobCounts` on the same connection — stayed pending until docker gave up
 * on the probe, and nothing said which component was down.
 */
const HEALTH_PROBE_TIMEOUT_MS = 3_000;

/**
 * Backlogs worth telling the operator about.
 *
 * Delayed jobs are timed work (`@Cron`-driven sweeps, broadcast schedules); a
 * thousand of them means the scheduler stopped draining. Failed jobs are kept
 * for inspection and retried by nothing, so the number only ever shrinks by an
 * operator's hand — a few thousand is a real pile, not a transient retry.
 */
const MAX_DELAYED_JOBS = 1_000;
const MAX_FAILED_JOBS = 5_000;

interface HealthResponse {
  readonly status: 'ok' | 'degraded' | 'error';
  readonly service: string;
  readonly version: string;
  readonly gitSha: string | null;
  readonly timestamp: string;
  readonly uptime: number;
  readonly components: {
    readonly database: ComponentHealth;
    readonly redis: ComponentHealth;
    readonly queues: ComponentHealth;
    readonly disk: ComponentHealth;
    /**
     * The Remnawave panel this deployment drives. `up` with
     * `details: 'not_configured'` when the integration is off on purpose —
     * an unconfigured dependency is not a failed one.
     */
    readonly remnawave: ComponentHealth;
  };
}

/**
 * Comprehensive health check service.
 *
 * Checks:
 *   - PostgreSQL connectivity (SELECT 1)
 *   - Redis connectivity (PING)
 *   - BullMQ queue health (no stalled workers)
 *   - Disk space (backup volume writable)
 *
 * Status logic:
 *   - "ok" — all components up
 *   - "degraded" — non-critical component down (disk, queues)
 *   - "error" — critical component down (database, redis)
 */
@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);
  private readonly startTime = Date.now();

  public constructor(
    private readonly prismaService: PrismaService,
    @Inject(appConfig.KEY)
    private readonly appConfiguration: ConfigType<typeof appConfig>,
    @Inject(redisConfig.KEY)
    private readonly redisConfiguration: ConfigType<typeof redisConfig>,
    @InjectQueue(BROADCAST_DELIVERY_QUEUE)
    private readonly sampleQueue: Queue,
    @Inject(remnawaveConfig.KEY)
    private readonly remnawaveConfiguration: ConfigType<typeof remnawaveConfig>,
    private readonly remnawaveVersionService: RemnawaveVersionService,
    /**
     * Every queue a processor consumes, registered by `HealthModule`. Optional
     * so a unit test can construct this service with the sample queue alone;
     * `checkQueues` then keeps its single-queue behaviour.
     */
    @Optional()
    @Inject(QUEUE_HEALTH_PROBES)
    private readonly queueProbes?: readonly Queue[],
  ) {}

  public async getHealth(): Promise<HealthResponse> {
    const [database, redis, queues, disk, remnawave] = await Promise.all([
      this.checkDatabase(),
      this.checkRedis(),
      this.checkQueues(),
      this.checkDisk(),
      this.checkRemnawave(),
    ]);

    const critical = database.status === 'down' || redis.status === 'down';
    const degraded =
      queues.status === 'down' || disk.status === 'down' || remnawave.status === 'down';

    return {
      status: critical ? 'error' : degraded ? 'degraded' : 'ok',
      service: this.appConfiguration.serviceName,
      version: process.env.APP_VERSION ?? process.env.npm_package_version ?? 'unknown',
      gitSha: normalizeGitSha(process.env.REZEIS_GIT_SHA),
      timestamp: new Date().toISOString(),
      uptime: Math.floor((Date.now() - this.startTime) / 1000),
      components: { database, redis, queues, disk, remnawave },
    };
  }

  private async checkDatabase(): Promise<ComponentHealth> {
    const start = Date.now();
    try {
      await withinProbeBudget(this.prismaService.$queryRawUnsafe('SELECT 1'), 'Database SELECT 1');
      return { status: 'up', latencyMs: Date.now() - start };
    } catch (err) {
      this.logger.warn(`Database health check failed: ${safeHealthLogMessage(err)}`);
      return { status: 'down', latencyMs: Date.now() - start, details: 'database_unavailable' };
    }
  }

  private async checkRedis(): Promise<ComponentHealth> {
    const start = Date.now();
    try {
      const pong = await withinProbeBudget(this.pingQueueConnection(), 'Redis PING');
      if (pong !== 'PONG') throw new Error(`Unexpected PING response: ${String(pong)}`);
      return { status: 'up', latencyMs: Date.now() - start };
    } catch (err) {
      this.logger.warn(`Redis health check failed: ${safeHealthLogMessage(err)}`);
      return { status: 'down', latencyMs: Date.now() - start, details: 'redis_unavailable' };
    }
  }

  /**
   * PING on the BullMQ queue's own connection. In BullMQ 6 that
   * connection is typed as BullMQ's `IRedisClient`, which declares only the
   * commands BullMQ itself sends, and PING is not one of them. The object is a
   * Proxy over the ioredis client BullMQ built, and it forwards PING to it
   * (via getBackend().client), so the method is looked for rather than cast to. Any
   * client that has it will do: PING means the same on every client, and the
   * reply is checked. The undelivered-alert gate insists on ioredis itself
   * (`gateRedisOf`) because its SET … NX is not portable; this is.
   *
   * Reaching the connection is inside the probe budget too: `client` waits for
   * BullMQ to finish connecting, and that wait is as unbounded as the PING.
   */
  private async pingQueueConnection(): Promise<unknown> {
    const client: unknown = await this.sampleQueue.getBackend().client;
    if (!answersPing(client)) throw new Error('The queue connection has no PING');
    return client.ping();
  }

  /**
   * Queue health across EVERY queue a processor consumes.
   *
   * The single-queue answer used to be `counts.active < 50` on the broadcast
   * queue, described in the header as "no stalled workers" — which it never
   * checked and could not: a queue whose worker process died reports
   * `active: 0` while its `waiting` list grows for ever, and the other fifteen
   * queues were not read at all.
   *
   * A queue is unhealthy when
   *   - it has active jobs and NO live workers consuming it (the stalled case),
   *     or
   *   - its delayed set is past {@link MAX_DELAYED_JOBS} (a wedged scheduler), or
   *   - its failed set is past {@link MAX_FAILED_JOBS} (nothing is retrying it).
   * Anything that cannot be read at all keeps the old `queue_unavailable`
   * answer.
   *
   * A single queue (the unit-test construction, and the shape before the probe
   * covered all of them) keeps the old active-count rule unchanged.
   */
  private async checkQueues(): Promise<ComponentHealth> {
    const queues =
      this.queueProbes !== undefined && this.queueProbes.length > 0
        ? this.queueProbes
        : [this.sampleQueue];

    if (queues.length === 1) {
      try {
        const counts = await withinProbeBudget(this.sampleQueue.getJobCounts(), 'Queue job counts');
        // If there are active jobs but no workers, queues are stalled
        const healthy = counts.active === 0 || counts.active < 50;
        return {
          status: healthy ? 'up' : 'down',
          details: `waiting=${counts.waiting} active=${counts.active} failed=${counts.failed}`,
        };
      } catch (err) {
        this.logger.warn(`Queue health check failed: ${safeHealthLogMessage(err)}`);
        return { status: 'down', details: 'queue_unavailable' };
      }
    }

    try {
      const samples = await withinProbeBudget(
        Promise.all(queues.map((queue) => readQueueSample(queue))),
        'Queue job counts',
      );
      const stalled: string[] = [];
      let delayed = 0;
      let failed = 0;
      let active = 0;
      let waiting = 0;
      samples.forEach((sample, index) => {
        const name = queues[index]?.name ?? 'unknown';
        active += sample.counts.active;
        waiting += sample.counts.waiting;
        delayed += sample.counts.delayed;
        failed += sample.counts.failed;
        if (sample.counts.active > 0 && sample.workers === 0) stalled.push(name);
      });
      const wedged = stalled.length > 0 || delayed > MAX_DELAYED_JOBS || failed > MAX_FAILED_JOBS;
      return {
        status: wedged ? 'down' : 'up',
        details:
          `queues=${queues.length} waiting=${waiting} active=${active} delayed=${delayed} ` +
          `failed=${failed}${stalled.length > 0 ? ` stalled=${stalled.join(',')}` : ''}`,
      };
    } catch (err) {
      this.logger.warn(`Queue health check failed: ${safeHealthLogMessage(err)}`);
      return { status: 'down', details: 'queue_unavailable' };
    }
  }

  /**
   * Whether the Remnawave panel answers.
   *
   * Read through the version service on purpose: it already caches its answer
   * (five minutes while the panel answers, fifteen seconds while it does not,
   * see `CAPABILITIES_*_TTL_MS`), so a healthcheck every ten seconds does not
   * become a panel probe every ten seconds — while a panel that goes down is
   * still noticed inside the short negative TTL.
   *
   * An integration that is simply not configured is `up` with
   * `not_configured`: CI, the demo stack and any deployment with the panel
   * turned off must not read as degraded. A CONFIGURED panel that does not
   * answer is `down` — that is the whole point of the probe, and it used to be
   * visible only on the dashboard card and in transport logs.
   */
  private async checkRemnawave(): Promise<ComponentHealth> {
    // `typeof … === 'string' && length > 0`, not `!== null`: the configured
    // shape is `string | null`, but a partial config object (a unit test, a
    // mis-wired provider) leaves both `undefined`, and an absent host must read
    // as "not configured" rather than as "configured and down".
    const configured =
      typeof this.remnawaveConfiguration?.host === 'string' &&
      this.remnawaveConfiguration.host.length > 0 &&
      typeof this.remnawaveConfiguration?.token === 'string' &&
      this.remnawaveConfiguration.token.length > 0;
    if (!configured) {
      return { status: 'up', details: 'not_configured' };
    }
    const start = Date.now();
    try {
      const capabilities = await withinProbeBudget(
        this.remnawaveVersionService.getCapabilities(),
        'Remnawave capabilities',
      );
      if (!capabilities.reachable) {
        return { status: 'down', latencyMs: Date.now() - start, details: 'remnawave_unreachable' };
      }
      if (capabilities.tooOld) {
        // Answered, but every request to it is refused — a dependency that
        // cannot serve this build is not a healthy one.
        return { status: 'down', latencyMs: Date.now() - start, details: 'remnawave_too_old' };
      }
      return {
        status: 'up',
        latencyMs: Date.now() - start,
        details: capabilities.version ?? 'version_unknown',
      };
    } catch (err) {
      this.logger.warn(`Remnawave health check failed: ${safeHealthLogMessage(err)}`);
      return {
        status: 'down',
        latencyMs: Date.now() - start,
        details: 'remnawave_unreachable',
      };
    }
  }

  private async checkDisk(): Promise<ComponentHealth> {
    const backupDir = process.env.BACKUP_LOCATION ?? '/app/data/backups';
    try {
      // Check if backup directory is writable
      const testFile = `${backupDir}/.health-check-${Date.now()}`;
      await withinProbeBudget(writeAndRemove(testFile), 'Backup directory write');
      return { status: 'up' };
    } catch (err) {
      this.logger.warn(`Disk health check failed: ${safeHealthLogMessage(err)}`);
      return { status: 'down', details: 'disk_unavailable' };
    }
  }
}

/**
 * `probe`, or a rejection once {@link HEALTH_PROBE_TIMEOUT_MS} has passed —
 * whichever comes first.
 *
 * The timer is cleared on either outcome, so a probe that answers leaves
 * nothing armed behind it. A probe that never answers is abandoned rather than
 * awaited: `Promise.race` has already attached its handlers, so a late
 * rejection from it is handled and cannot surface as an unhandled one.
 */
async function withinProbeBudget<T>(probe: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} did not answer within ${HEALTH_PROBE_TIMEOUT_MS} ms`)),
      HEALTH_PROBE_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([probe, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** One queue's counts and the number of workers currently signed up to it. */
async function readQueueSample(queue: Queue): Promise<{
  readonly counts: Awaited<ReturnType<Queue['getJobCounts']>>;
  readonly workers: number;
}> {
  const [counts, workers] = await Promise.all([queue.getJobCounts(), queue.getWorkersCount()]);
  return { counts, workers };
}

async function writeAndRemove(file: string): Promise<void> {
  await fsp.writeFile(file, 'ok');
  await fsp.unlink(file);
}

function normalizeGitSha(value: string | undefined): string | null {
  const normalized = value?.trim();
  if (!normalized || normalized === 'unknown') return null;
  return normalized.slice(0, 40);
}

function safeHealthLogMessage(error: unknown): string {
  if (error instanceof Error && typeof error.message === 'string') {
    return redactHealthDiagnostic(error.message);
  }
  return redactHealthDiagnostic(String(error));
}

function redactHealthDiagnostic(value: string): string {
  return value
    .replace(/\b(?:postgres(?:ql)?|redis):\/\/\S+/giu, '[redacted-url]')
    .replace(/https?:\/\/\S+/giu, '[redacted-url]')
    .replace(/[A-Za-z]:\\[^\s'"`]+/gu, '[redacted-path]')
    .replace(/\/(?:app|data|home|mnt|opt|srv|tmp|var)\/[^\s'"`]+/gu, '[redacted-path]')
    .replace(/\b(?:api[_-]?key|auth(?:orization)?|bearer\w*|cookie|credential|password|secret|token)\s*[:=]\s*\S+/giu, '[redacted]')
    .replace(/\b(?:api[_-]?key|auth(?:orization)?|bearer\w*|cookie|credential|password|secret|token)\b/giu, '[redacted]')
    .slice(0, 256);
}

/** Whether a connection answers PING: looked for, because its declared type does not promise it. */
function answersPing(client: unknown): client is { ping(): Promise<unknown> } {
  return (
    typeof client === 'object' &&
    client !== null &&
    typeof (client as { ping?: unknown }).ping === 'function'
  );
}
