import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { ListAuditEventsV2QueryDto } from '../dto/list-audit-events.dto';
import { ListAdminAuditEventsQueryDto } from '../dto/list-admin-audit-events-query.dto';
import { ListLoginAttemptsQueryDto } from '../dto/list-login-attempts.dto';
import {
  AdminAuditActorInterface,
  AdminAuditEventInterface,
} from '../interfaces/admin-audit-event.interface';
import {
  AuditActorFacetInterface,
  AuditEventListV2Result,
  AuditEventV2Interface,
  AuditFacetsInterface,
} from '../interfaces/audit-event-v2.interface';

const AUDIT_EVENT_INCLUDE = {
  adminUser: {
    select: {
      id: true,
      login: true,
      email: true,
      name: true,
    },
  },
} as const;

type AuditEventRecord = Prisma.AdminAuditLogGetPayload<{
  include: typeof AUDIT_EVENT_INCLUDE;
}>;

const FACET_LIMIT = 100;

/** One `AdminLoginAttempt` row as the «Входы» tab renders it. */
export interface LoginAttemptListItemInterface {
  readonly id: string;
  readonly login: string;
  readonly ipAddress: string;
  readonly success: boolean;
  readonly reason: string | null;
  readonly userAgent: string | null;
  readonly createdAt: string;
}

export interface LoginAttemptListResult {
  readonly items: readonly LoginAttemptListItemInterface[];
  readonly nextCursor: string | null;
}

/**
 * Audit log read service.
 *
 * Two contracts are supported simultaneously:
 *   - Legacy `/admin/audit/events` (action / adminUserId / metadata).
 *   - V2 `/admin/audit` consumed by the React UI (kind / actorId /
 *     payload + cursor pagination + facets).
 *
 * Writes happen inline at the call sites that emit events
 * (auth flows, settings updates, payment ops). The shared event bus
 * lives in `SystemEventsService.emit()`.
 */
@Injectable()
export class AuditService {
  public constructor(private readonly prismaService: PrismaService) {}

  /**
   * Render recent events as a downloadable plain-text report. Covers panel
   * (rezeis) events AND reiwa-reported errors (persisted as `event.reiwa.*`),
   * so a single .txt captures everything from both services. `systemOnly`
   * restricts to the SystemEventsService stream (`action` starts with
   * `event.`); otherwise the full audit log is exported. Capped to bound the
   * response. Read-only.
   */
  public async exportEventsTxt(input: {
    readonly systemOnly: boolean;
    readonly kind?: string;
    readonly q?: string;
    readonly actorId?: string;
    readonly targetType?: string;
    readonly from?: string;
    readonly to?: string;
    readonly max?: number;
  }): Promise<string> {
    const max = Math.min(Math.max(input.max ?? 5000, 1), 20000);
    const where = buildAuditWhere({
      systemOnly: input.systemOnly,
      kind: input.kind,
      q: input.q,
      actorId: input.actorId,
      targetType: input.targetType,
      from: input.from,
      to: input.to,
    });
    const rows = await this.prismaService.adminAuditLog.findMany({
      where,
      include: AUDIT_EVENT_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: max,
    });
    const header = [
      '# Rezeis events export',
      `# generated: ${new Date().toISOString()}`,
      `# scope: ${input.systemOnly ? 'system-events' : 'all-audit'}`,
      `# filters: ${describeExportFilters(input)}`,
      `# count: ${rows.length}`,
      '',
      '',
    ].join('\n');
    const body = rows.map((row) => formatEventTxtLine(mapAuditEventV2(row))).join('\n');
    return `${header}${body}\n`;
  }

  // ── Legacy contract ────────────────────────────────────────────────────

  public async listEvents(
    query: ListAdminAuditEventsQueryDto,
  ): Promise<readonly AdminAuditEventInterface[]> {
    const where: Prisma.AdminAuditLogWhereInput = {
      action: query.action,
      adminUserId: query.adminUserId,
    };
    if (query.from !== undefined || query.to !== undefined) {
      where.createdAt = {
        gte: query.from === undefined ? undefined : new Date(query.from),
        lte: query.to === undefined ? undefined : new Date(query.to),
      };
    }
    const events: AuditEventRecord[] = await this.prismaService.adminAuditLog.findMany({
      where,
      include: AUDIT_EVENT_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit ?? 100,
      skip: query.offset ?? 0,
    });
    return events.map(mapAuditEvent);
  }

  // ── V2 contract ────────────────────────────────────────────────────────

  public async listEventsV2(
    query: ListAuditEventsV2QueryDto,
  ): Promise<AuditEventListV2Result> {
    const limit = query.limit ?? 50;
    const where = buildAuditWhere({
      systemOnly: query.systemOnly === 'true',
      kind: query.kind,
      actorId: query.actorId,
      targetType: query.targetType,
      q: query.q,
      from: query.from,
      to: query.to,
    });

    if (query.cursor) {
      const last = await this.prismaService.adminAuditLog.findUnique({
        where: { id: query.cursor },
        select: { id: true, createdAt: true },
      });
      if (last) {
        const seek: Prisma.AdminAuditLogWhereInput = {
          OR: [
            { createdAt: { lt: last.createdAt } },
            { createdAt: last.createdAt, id: { lt: last.id } },
          ],
        };
        where.AND = where.AND
          ? [...(Array.isArray(where.AND) ? where.AND : [where.AND]), seek]
          : seek;
      }
    }

    const rows = await this.prismaService.adminAuditLog.findMany({
      where,
      include: AUDIT_EVENT_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const items = rows.slice(0, limit).map(mapAuditEventV2);
    const nextCursor = rows.length > limit ? items[items.length - 1].id : null;
    return { items, nextCursor };
  }

  /**
   * Distinct values used to populate the filter dropdowns. Bounded at
   * `FACET_LIMIT` so the call stays cheap on large audit tables.
   */
  public async getFacets(): Promise<AuditFacetsInterface> {
    const [kindRows, actorRows, targetRows] = await Promise.all([
      this.prismaService.adminAuditLog.findMany({
        select: { action: true },
        distinct: ['action'],
        orderBy: { action: 'asc' },
        take: FACET_LIMIT,
      }),
      this.prismaService.adminAuditLog.findMany({
        where: { adminUser: { isNot: null } },
        // `id` travels with the login now. The dropdown used to send the LOGIN
        // as `actorId` while the server compared `where.adminUserId` to it, so
        // choosing an actor emptied the page — and the event projection carried
        // no login at all, so the column printed the cuid.
        select: {
          adminUserId: true,
          adminUser: { select: { login: true } },
        },
        distinct: ['adminUserId'],
        orderBy: { createdAt: 'desc' },
        take: FACET_LIMIT,
      }),
      this.prismaService.$queryRaw<{ targetType: string | null }[]>(
        Prisma.sql`
          SELECT DISTINCT metadata->>'targetType' AS "targetType"
          FROM admin_audit_log
          WHERE metadata->>'targetType' IS NOT NULL
          ORDER BY "targetType" ASC
          LIMIT ${FACET_LIMIT}
        `,
      ),
    ]);
    return {
      kinds: kindRows.map((r) => r.action),
      actors: actorRows.flatMap((row): AuditActorFacetInterface[] => {
        const id = row.adminUserId;
        if (typeof id !== 'string') return [];
        return [{ id, login: row.adminUser?.login ?? id }];
      }),
      targetTypes: targetRows
        .map((r) => r.targetType)
        .filter((v): v is string => typeof v === 'string'),
    };
  }

  /**
   * The sign-in attempts log — successes and failures, exactly as
   * `LoginGuardService` and the two sign-in services wrote them.
   *
   * Until this method existed the table had one reader, the fail2ban counter,
   * so an operator could not answer "who tried to sign in as me, and from
   * where" without a database client. Sorted and paginated the same way the
   * audit list is, because the two tables sit on one page.
   */
  public async listLoginAttempts(
    query: ListLoginAttemptsQueryDto,
  ): Promise<LoginAttemptListResult> {
    const limit = query.limit ?? 50;
    const where: Prisma.AdminLoginAttemptWhereInput = {};
    if (query.login) {
      where.loginNormalized = { contains: query.login.trim().toLowerCase() };
    }
    if (query.ip) where.ipAddress = query.ip.trim();
    if (query.success === 'true') where.success = true;
    if (query.success === 'false') where.success = false;
    if (query.from !== undefined || query.to !== undefined) {
      where.createdAt = {
        gte: query.from === undefined ? undefined : new Date(query.from),
        lte: query.to === undefined ? undefined : new Date(query.to),
      };
    }
    if (query.cursor) {
      const last = await this.prismaService.adminLoginAttempt.findUnique({
        where: { id: query.cursor },
        select: { id: true, createdAt: true },
      });
      if (last) {
        const seek: Prisma.AdminLoginAttemptWhereInput = {
          OR: [
            { createdAt: { lt: last.createdAt } },
            { createdAt: last.createdAt, id: { lt: last.id } },
          ],
        };
        where.AND = where.AND
          ? [...(Array.isArray(where.AND) ? where.AND : [where.AND]), seek]
          : seek;
      }
    }
    const rows = await this.prismaService.adminLoginAttempt.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map((row): LoginAttemptListItemInterface => ({
      id: row.id,
      login: row.loginNormalized,
      ipAddress: row.ipAddress,
      success: row.success,
      reason: row.reason,
      userAgent: row.userAgent,
      createdAt: row.createdAt.toISOString(),
    }));
    return {
      items,
      nextCursor: rows.length > limit ? items[items.length - 1].id : null,
    };
  }
}

function mapAuditEvent(event: AuditEventRecord): AdminAuditEventInterface {
  return {
    id: event.id,
    action: event.action,
    actor: mapActor(event.adminUser),
    ipAddress: event.ipAddress,
    userAgent: event.userAgent,
    metadata: normalizeMetadata(event.metadata),
    createdAt: event.createdAt.toISOString(),
  };
}

function mapAuditEventV2(event: AuditEventRecord): AuditEventV2Interface {
  const metadata = normalizeMetadata(event.metadata);
  const targetType = typeof metadata['targetType'] === 'string'
    ? (metadata['targetType'] as string)
    : null;
  const targetId = typeof metadata['targetId'] === 'string'
    ? (metadata['targetId'] as string)
    : null;
  // Strip targetType/targetId from the payload — the UI shows them in
  // their own column. Anything else stays in `payload`.
  const { targetType: _t, targetId: _tid, ...payloadRest } = metadata;
  return {
    id: event.id,
    kind: event.action,
    actorId: event.adminUserId ?? null,
    actorLogin: event.adminUser?.login ?? null,
    actorIp: event.ipAddress,
    targetType,
    targetId,
    payload: Object.keys(payloadRest).length > 0 ? payloadRest : null,
    createdAt: event.createdAt.toISOString(),
  };
}

function mapActor(
  actor: AuditEventRecord['adminUser'],
): AdminAuditActorInterface | null {
  if (actor === null) {
    return null;
  }
  return {
    id: actor.id,
    login: actor.login,
    email: actor.email,
    name: actor.name,
  };
}

function normalizeMetadata(value: Prisma.JsonValue): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

/**
 * Render one event as a single plain-text line for the .txt export:
 *   [ISO time] [SEVERITY] [CATEGORY] kind | message | actor:<ip> | {payload}
 * Severity/category/message come from the SystemEventsService payload; for
 * plain admin-action audit rows they're absent and rendered as "-".
 */
function formatEventTxtLine(event: AuditEventV2Interface): string {
  const payload = event.payload ?? {};
  const severity =
    typeof payload['severity'] === 'string' ? (payload['severity'] as string) : '-';
  const category =
    typeof payload['category'] === 'string' ? (payload['category'] as string) : '-';
  const message =
    typeof payload['message'] === 'string' ? (payload['message'] as string) : '';
  const actor =
    event.actorLogin ??
    event.actorId ??
    (event.actorIp === 'system' ? 'system' : event.actorIp ?? '-');
  const target = event.targetType !== null ? ` target:${event.targetType}/${event.targetId ?? ''}` : '';
  let payloadJson = '';
  try {
    payloadJson = JSON.stringify(payload);
  } catch {
    payloadJson = '{}';
  }
  return (
    `[${event.createdAt}] [${severity}] [${category}] ${event.kind}` +
    ` | ${message}` +
    ` | actor:${actor}${target}` +
    ` | ${payloadJson}`
  );
}

interface AuditWhereInput {
  readonly systemOnly: boolean;
  readonly kind?: string;
  readonly actorId?: string;
  readonly targetType?: string;
  readonly q?: string;
  readonly from?: string;
  readonly to?: string;
}

/**
 * The one translation from the page's filters to a Prisma `where`.
 *
 * Shared by `listEventsV2` and `exportEventsTxt` on purpose. The export route
 * used to filter by `kind`/`systemOnly` only and the SPA called it with no
 * parameters at all, so "download the incident" downloaded something else:
 * the last 5000 rows of everything, regardless of the actor, target or period
 * the operator had on screen.
 */
function buildAuditWhere(input: AuditWhereInput): Prisma.AdminAuditLogWhereInput {
  const where: Prisma.AdminAuditLogWhereInput = {};
  if (input.kind) {
    where.action = input.kind;
  } else if (input.systemOnly) {
    // System-events feed: only rows emitted by SystemEventsService, which
    // persist with an `event.<type>` action prefix.
    where.action = { startsWith: 'event.' };
  }
  if (input.actorId) {
    where.adminUserId = input.actorId === 'system' ? null : input.actorId;
  }
  if (input.targetType) {
    where.metadata = {
      path: ['targetType'],
      equals: input.targetType,
    } as Prisma.JsonFilter;
  }
  if (input.from !== undefined || input.to !== undefined) {
    where.createdAt = {
      gte: input.from === undefined ? undefined : new Date(input.from),
      lte: input.to === undefined ? undefined : new Date(input.to),
    };
  }
  if (input.q) {
    // Search across action / username / metadata-as-text. JSON-as-text
    // contains() needs `string_filter` so we OR the obvious text columns.
    where.OR = [
      { action: { contains: input.q, mode: 'insensitive' } },
      {
        adminUser: {
          OR: [
            { login: { contains: input.q, mode: 'insensitive' } },
            { email: { contains: input.q, mode: 'insensitive' } },
            { name: { contains: input.q, mode: 'insensitive' } },
          ],
        },
      },
    ];
  }
  return where;
}

/** Human-readable filter summary for the exported file's header. */
function describeExportFilters(input: {
  readonly systemOnly: boolean;
  readonly kind?: string;
  readonly q?: string;
  readonly actorId?: string;
  readonly targetType?: string;
  readonly from?: string;
  readonly to?: string;
}): string {
  const parts: string[] = [];
  if (input.kind) parts.push(`kind=${input.kind}`);
  if (input.actorId) parts.push(`actor=${input.actorId}`);
  if (input.targetType) parts.push(`target=${input.targetType}`);
  if (input.q) parts.push(`q=${input.q}`);
  if (input.from) parts.push(`from=${input.from}`);
  if (input.to) parts.push(`to=${input.to}`);
  return parts.length > 0 ? parts.join(' ') : 'none';
}
