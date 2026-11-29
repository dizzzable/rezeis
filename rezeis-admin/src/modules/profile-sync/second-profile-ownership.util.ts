import { Prisma, SubscriptionStatus } from '@prisma/client';

import type { PrismaService } from '../../common/prisma/prisma.service';
import { readPlanSecondPart } from '../plans/utils/plan-second-part.util';

/**
 * WHOSE A SECOND REMNAWAVE PROFILE IS — the one rule every reader of
 * Remnawave's users outside profile sync shares.
 *
 * A subscription of a plan of two parts is one `Subscription` row with two
 * Remnawave profiles. The first is the row's own (`remnawaveId`,
 * `remnawavePanelId`, `remnawavePanelUsername`). The second is created and
 * kept in step by `SecondProfileSyncService`: named `<first>-part2`, described
 * `Rezeis: вторая часть <first>`, with no Telegram id and no e-mail, and
 * recorded on the row as `secondRemnawaveId` — its numeric id in decimal, the
 * same spelling `RemnawavePanelUser.uuid` and a webhook's `data.id` carry.
 *
 * To everything that walks Remnawave's users that profile looks like a
 * customer nobody here knows: no row links it as a first profile, no contact
 * names a person. Read that way it is imported as a new customer, listed as
 * nobody's, flagged as a stranger sharing a device, and its events reach no
 * subscription. So every such reader asks here first.
 *
 * TWO QUESTIONS, AND THEY FAIL IN OPPOSITE DIRECTIONS:
 *
 *  • {@link SecondProfileIndex.isSecondProfile} — MAY this be a second
 *    profile? Yes on either proof alone: a row records its id (whatever the
 *    row's status — a DELETED row whose removal has not run still names it),
 *    or its description is the one the sync writes. A yes means: never import
 *    it as a customer, never offer it for deletion or linking, never judge it
 *    as a customer of its own.
 *  • {@link SecondProfileIndex.ownerOf} — WHICH live subscription is it part
 *    of? Only for a profile with no contact on it, and then when exactly one
 *    live row records its id; or, for a profile no row records (its link not
 *    written yet, or cleared), when its description names a first profile
 *    exactly one live subscription of two parts holds and its own name is the
 *    one the sync derives from that. Anything else is `null`: its traffic,
 *    devices and events are then counted for nobody rather than for the wrong
 *    customer.
 *
 * The name and the description are restated here rather than imported from
 * `second-profile-sync.service.ts` so that this file stays free of services:
 * it is read from `remnawave/`, which that service imports from.
 * `test/second-profile-ownership.spec.ts` holds the two spellings together.
 */

/**
 * What `SecondProfileSyncService` appends to the first profile's name.
 *
 * Not `-2`: that is exactly the name `RemnawaveProfileNamingService` gives a
 * customer's third subscription when the operator's separator is `-`
 * (`rz-ivan-sub` → `rz-ivan-sub-2`), so the two would claim one Remnawave
 * username. A name the service builds ends in its suffix base or in an
 * ordinal, never in `part2`.
 */
export const SECOND_PROFILE_USERNAME_SUFFIX = '-part2';

/** Remnawave's `CreateUserCommand`: a username is 3–36 characters. */
const PANEL_USERNAME_MAX_LENGTH = 36;

/** What `SecondProfileSyncService` writes before the first profile's name. */
export const SECOND_PROFILE_DESCRIPTION_PREFIX = 'Rezeis: вторая часть ';

/** The name the sync gives the second profile of the one named `primary`. */
export function expectedSecondProfileUsername(primary: string): string {
  const base = primary.replace(/[^A-Za-z0-9_-]/g, '').slice(0, PANEL_USERNAME_MAX_LENGTH - SECOND_PROFILE_USERNAME_SUFFIX.length);
  return `${base.length >= 3 ? base : `sub${base}`.slice(0, PANEL_USERNAME_MAX_LENGTH - SECOND_PROFILE_USERNAME_SUFFIX.length)}${SECOND_PROFILE_USERNAME_SUFFIX}`;
}

/**
 * The first profile a description says this one is the second part of, or
 * `null` when it is not the sync's description. Read off a whole line, like
 * the `reiwa_id` marker: the sync writes one line, an operator may add more.
 */
export function readSecondProfileMarker(description: unknown): string | null {
  if (typeof description !== 'string') return null;
  for (const line of description.split('\n')) {
    const text = line.trim();
    if (!text.startsWith(SECOND_PROFILE_DESCRIPTION_PREFIX)) continue;
    const primary = text.slice(SECOND_PROFILE_DESCRIPTION_PREFIX.length).trim();
    if (primary !== '') return primary;
  }
  return null;
}

/** What the rule reads of a Remnawave user. */
export interface SecondProfileCandidate {
  /** The identity a link stores: the numeric id in decimal. */
  readonly identity: string | null;
  readonly username: string | null;
  readonly description: string | null;
  /** A Telegram id or an e-mail on the profile: a second profile has neither. */
  readonly hasContact: boolean;
}

/**
 * A Remnawave user as the rule reads it — a row of the panel's list
 * (`RemnawavePanelUser`, whose `uuid` is the identity) and a webhook's `data`
 * (whose `id` is) alike. Nothing is trusted to be the type it should be: a
 * webhook body is whatever the sender serialised.
 */
export function secondProfileCandidateOf(user: {
  readonly uuid?: unknown;
  readonly id?: unknown;
  readonly panelId?: unknown;
  readonly username?: unknown;
  readonly description?: unknown;
  readonly telegramId?: unknown;
  readonly email?: unknown;
}): SecondProfileCandidate {
  return {
    identity: readIdentity(user.uuid) ?? readIdentity(user.panelId) ?? readIdentity(user.id),
    username: typeof user.username === 'string' && user.username !== '' ? user.username : null,
    description: typeof user.description === 'string' ? user.description : null,
    hasContact: isContact(user.telegramId) || isContact(user.email),
  };
}

/**
 * Whether the profile could be one the sync created, from what it carries
 * alone — no query. The sync always names a second profile with the suffix
 * and no Remnawave version renames a user, so a profile under any other name
 * is not one; a payload that states no name at all is not ruled out.
 */
export function couldBeSecondProfile(candidate: SecondProfileCandidate): boolean {
  if (readSecondProfileMarker(candidate.description) !== null) return true;
  return candidate.username === null || candidate.username.endsWith(SECOND_PROFILE_USERNAME_SUFFIX);
}

/** The subscription a second profile is part of. */
export interface SecondProfileOwner {
  readonly subscriptionId: string;
  readonly userId: string;
  readonly createdAt: Date;
  readonly status: SubscriptionStatus;
  /** The FIRST profile's link, as the row holds it. */
  readonly remnawaveId: string | null;
  readonly remnawavePanelId: number | null;
  readonly remnawavePanelUsername: string | null;
  /** The second profile the row records; `null` while its link is not written. */
  readonly secondRemnawaveId: string | null;
  /** The second part's label on the issued snapshot («Обход»); `null` when the row has no part. */
  readonly partLabel: string | null;
}

/** Everything the rule reads of a row. */
export const SECOND_PROFILE_OWNER_SELECT = {
  id: true,
  userId: true,
  createdAt: true,
  status: true,
  remnawaveId: true,
  remnawavePanelId: true,
  remnawavePanelUsername: true,
  secondPart: true,
  secondRemnawaveId: true,
} satisfies Prisma.SubscriptionSelect;

type SecondProfileOwnerRow = Prisma.SubscriptionGetPayload<{ select: typeof SECOND_PROFILE_OWNER_SELECT }>;

/** The rows that have, or are owed, a second profile. */
const TWO_PART_ROWS: Prisma.SubscriptionWhereInput = {
  OR: [{ secondRemnawaveId: { not: null } }, { secondPart: { not: Prisma.DbNull } }],
};

/**
 * The numeric id of the owner's FIRST profile — what Remnawave's own lists
 * (devices, connections) key a user by: the decimal in `remnawaveId`, else the
 * `remnawavePanelId` kept beside a 2.x uuid.
 */
export function firstProfilePanelId(owner: SecondProfileOwner): number | null {
  if (owner.remnawaveId !== null && /^\d+$/.test(owner.remnawaveId)) {
    const parsed = Number(owner.remnawaveId);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return owner.remnawavePanelId;
}

/**
 * The rows with a second part, indexed for the two questions (see the file
 * note). Built once per walk of Remnawave's list by
 * {@link loadSecondProfileIndex}, or from the few rows one profile can concern
 * by {@link findSecondProfile}.
 */
export class SecondProfileIndex {
  private readonly byIdentity = new Map<string, SecondProfileOwner[]>();
  private readonly byPrimaryUsername = new Map<string, SecondProfileOwner[]>();

  public constructor(rows: readonly SecondProfileOwnerRow[]) {
    for (const row of rows) {
      const owner = toOwner(row);
      if (owner === null) continue;
      if (owner.secondRemnawaveId !== null) push(this.byIdentity, owner.secondRemnawaveId, owner);
      if (owner.remnawavePanelUsername !== null) push(this.byPrimaryUsername, owner.remnawavePanelUsername, owner);
    }
  }

  /** How many second profiles the rows record. */
  public get size(): number {
    return this.byIdentity.size;
  }

  /** Whether some row, live or DELETED, records this identity as its second profile. */
  public linksIdentity(identity: string): boolean {
    return this.byIdentity.has(identity);
  }

  /** MAY this be a second profile — see the file note. Never `false` on doubt. */
  public isSecondProfile(candidate: SecondProfileCandidate): boolean {
    if (candidate.identity !== null && this.byIdentity.has(candidate.identity)) return true;
    return readSecondProfileMarker(candidate.description) !== null;
  }

  /** WHICH live subscription it is part of — see the file note. `null` on doubt. */
  public ownerOf(candidate: SecondProfileCandidate): SecondProfileOwner | null {
    // A contact is a person's: the sync never puts one on a second profile, so
    // a recorded profile that carries one is somebody's own (a name the sync
    // found taken and linked), and nothing of it is counted for the recorder.
    if (candidate.hasContact) return null;
    const linked = candidate.identity === null ? undefined : this.byIdentity.get(candidate.identity);
    if (linked !== undefined) return onlyLive(linked);

    const primary = readSecondProfileMarker(candidate.description);
    if (primary === null) return null;
    if (candidate.username !== expectedSecondProfileUsername(primary)) return null;
    return onlyLive(this.byPrimaryUsername.get(primary) ?? []);
  }
}

/** Every row with a second part, for a walk of the whole Remnawave list. */
export async function loadSecondProfileIndex(
  prisma: Pick<PrismaService, 'subscription'>,
): Promise<SecondProfileIndex> {
  const rows = await prisma.subscription.findMany({
    where: TWO_PART_ROWS,
    select: SECOND_PROFILE_OWNER_SELECT,
  });
  return new SecondProfileIndex(rows);
}

/** How many rows one profile's question reads: past two live ones it is `null` anyway. */
const SINGLE_PROFILE_ROWS = 20;

/**
 * The two questions about ONE profile — a webhook's, a profile an operator
 * names. `null`: not a second profile. Otherwise its owner, or `owner: null`
 * when it is one and cannot be given to a single live subscription.
 *
 * Costs no query for a profile that could not be one
 * ({@link couldBeSecondProfile}); `second_remnawave_id` has no index, and
 * this runs on every user webhook.
 */
export async function findSecondProfile(
  prisma: Pick<PrismaService, 'subscription'>,
  candidate: SecondProfileCandidate,
): Promise<{ readonly owner: SecondProfileOwner | null } | null> {
  if (!couldBeSecondProfile(candidate)) return null;
  const primary = readSecondProfileMarker(candidate.description);
  const arms: Prisma.SubscriptionWhereInput[] = [
    ...(candidate.identity === null ? [] : [{ secondRemnawaveId: candidate.identity }]),
    ...(primary === null ? [] : [{ remnawavePanelUsername: primary, ...TWO_PART_ROWS }]),
  ];
  if (arms.length === 0) return null;
  const rows = await prisma.subscription.findMany({
    where: { OR: arms },
    select: SECOND_PROFILE_OWNER_SELECT,
    take: SINGLE_PROFILE_ROWS,
  });
  const index = new SecondProfileIndex(rows);
  return index.isSecondProfile(candidate) ? { owner: index.ownerOf(candidate) } : null;
}

/** The one live row among `owners`, or `null` when there is none or more than one. */
function onlyLive(owners: readonly SecondProfileOwner[]): SecondProfileOwner | null {
  const live = owners.filter((owner) => owner.status !== SubscriptionStatus.DELETED);
  return live.length === 1 ? live[0] : null;
}

function push(map: Map<string, SecondProfileOwner[]>, key: string, owner: SecondProfileOwner): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [owner]);
  else list.push(owner);
}

/**
 * A row as an owner, or `null` for one with neither a second part nor a second
 * profile. Read field by field: the rows come from a `where` this file wrote,
 * but a row that does not have what the rule needs must drop out, not throw
 * inside a detector or an import.
 */
function toOwner(row: SecondProfileOwnerRow): SecondProfileOwner | null {
  if (typeof row.id !== 'string' || typeof row.userId !== 'string') return null;
  const part = readPlanSecondPart(row.secondPart);
  const secondRemnawaveId =
    typeof row.secondRemnawaveId === 'string' && row.secondRemnawaveId !== '' ? row.secondRemnawaveId : null;
  if (part === null && secondRemnawaveId === null) return null;
  return {
    subscriptionId: row.id,
    userId: row.userId,
    createdAt: row.createdAt,
    status: row.status,
    remnawaveId: typeof row.remnawaveId === 'string' ? row.remnawaveId : null,
    remnawavePanelId: typeof row.remnawavePanelId === 'number' ? row.remnawavePanelId : null,
    remnawavePanelUsername:
      typeof row.remnawavePanelUsername === 'string' && row.remnawavePanelUsername !== ''
        ? row.remnawavePanelUsername
        : null,
    secondRemnawaveId,
    partLabel: part?.serverLabel ?? null,
  };
}

/** A decimal id out of a string or a number; nothing else is an identity. */
function readIdentity(value: unknown): string | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return /^\d+$/.test(text) ? text : null;
}

function isContact(value: unknown): boolean {
  if (typeof value === 'number' || typeof value === 'bigint') return true;
  return typeof value === 'string' && value.trim() !== '';
}
