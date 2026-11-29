import { Prisma } from '@prisma/client';

export const SECOND_PART_SHOWN_IN_APP = ['primary', 'secondary'] as const;
export type SecondPartShownInApp = (typeof SECOND_PART_SHOWN_IN_APP)[number];

export const SECOND_PART_LABEL_MAX_LENGTH = 24;

export interface PlanSecondPart {
  readonly internalSquads: readonly string[];
  readonly trafficLimit: number | null;
  readonly primaryLabel: string;
  readonly serverLabel: string;
  readonly shownInApp: SecondPartShownInApp;
}

export function readPlanSecondPart(value: unknown): PlanSecondPart | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const squads = Array.isArray(record['internalSquads'])
    ? [...new Set(record['internalSquads'].filter((squad): squad is string => typeof squad === 'string' && squad.trim() !== '').map((squad) => squad.trim()))]
    : [];
  if (squads.length === 0) return null;
  const limit = record['trafficLimit'];
  const trafficLimit = typeof limit === 'number' && Number.isInteger(limit) && limit > 0 ? limit : null;
  const primaryLabel = readLabel(record['primaryLabel']);
  const serverLabel = readLabel(record['serverLabel']);
  if (primaryLabel === null || serverLabel === null) return null;
  const shownInApp = record['shownInApp'] === 'primary' ? 'primary' : 'secondary';
  return { internalSquads: squads, trafficLimit, primaryLabel, serverLabel, shownInApp };
}

export function serializePlanSecondPart(
  part: PlanSecondPart | null,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (part === null) return Prisma.DbNull;
  return {
    internalSquads: [...part.internalSquads],
    trafficLimit: part.trafficLimit,
    primaryLabel: part.primaryLabel,
    serverLabel: part.serverLabel,
    shownInApp: part.shownInApp,
  };
}

/**
 * The two columns a subscription's second part lives in, written TOGETHER by
 * everything that issues a subscription or moves it onto a plan: `secondPart`
 * is the part as the plan issued it, `secondTrafficLimit` its effective limit
 * in GB (`null` = unlimited) — what the second Remnawave profile is given
 * (`SecondProfileSyncService`), and what a traffic add-on addressed to the
 * second part raises. They start equal; written apart, a subscription of two
 * parts would hold a second part whose profile has no limit at all.
 *
 * Spread into a `subscription.create` / `update`: `...secondPartColumns(part)`.
 * A plan of one part clears both.
 */
export function secondPartColumns(part: PlanSecondPart | null): {
  secondPart: Prisma.InputJsonValue | typeof Prisma.DbNull;
  secondTrafficLimit: number | null;
} {
  return {
    secondPart: serializePlanSecondPart(part),
    secondTrafficLimit: part === null ? null : part.trafficLimit,
  };
}

export function overlappingSecondPartSquads(
  internalSquads: readonly string[],
  part: PlanSecondPart | null,
): readonly string[] {
  if (part === null) return [];
  const first = new Set(internalSquads);
  return part.internalSquads.filter((squad) => first.has(squad));
}

function readLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const label = value.trim();
  return label.length > 0 && label.length <= SECOND_PART_LABEL_MAX_LENGTH ? label : null;
}
