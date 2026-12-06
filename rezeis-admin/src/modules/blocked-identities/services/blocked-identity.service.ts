import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { BlockedIdentity, BlockedIdentityKind, Prisma } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  normaliseBlockedIdentity,
  telegramIdToBlockedValue,
} from '../utils/normalise-identity.util';

/**
 * The `source` that marks a row as owned by the REMOTE blocklist.
 *
 * A fourth source beside `manual`, `automation` and `cascade` — and it
 * carries the one meaning the remote sync itself depends on: WHO OWNS THIS ROW.
 *
 * The sync may create rows under this source and may remove ONLY rows under
 * it. A row an operator typed (`manual`) and a row a ban captured
 * (`cascade`) are somebody else's decision, and the upstream list dropping an
 * entry — an appeal that succeeded — must not quietly unblock a person this
 * panel's own operator banned.
 *
 * It is also what makes an operator's own paste WIN. `addMany` promotes a
 * row to `manual` when a person lists a value that is already here, so a
 * value the remote list carries can be taken over by hand — and the sync,
 * which only manages `remote` rows, then leaves that row alone for good.
 */
export const REMOTE_BLOCKLIST_SOURCE = 'remote';

/** How many rows one page of the blocklist holds. */
const LIST_DEFAULT_PAGE_SIZE = 50;
/** The ceiling on a page size, so a caller cannot ask for the whole table. */
const LIST_MAX_PAGE_SIZE = 500;
/**
 * How many values one "which of these are already listed" query may carry.
 *
 * The remote list alone brings fifteen thousand values, and a single `IN`
 * with fifteen thousand entries is a statement the database has to plan like
 * any other. A thousand at a time keeps each query small enough to stay
 * cheap and to fail without taking the whole reconciliation down with it.
 */
const OCCUPIED_QUERY_CHUNK = 1_000;

/**
 * What one reconciliation did, or WOULD have done.
 *
 * `applied: false` is a dry run: the counts are real, the table is not
 * touched. `skipped` counts values the remote list carries that this panel
 * already refuses under a source of its own — an operator's paste or a
 * captured ban — which is not an error and not a duplication: the value is
 * refused either way, and it must survive the next upstream removal.
 */
export interface RemoteBlocklistReconcileResult {
  readonly added: number;
  readonly removed: number;
  readonly unchanged: number;
  readonly skipped: number;
  /** Values the remote list carried that are not an identity at all. */
  readonly rejected: ReadonlyArray<{ readonly value: string; readonly reason: string }>;
  /** Rows whose reason upstream changed. */
  readonly reasonUpdates: number;
  readonly applied: boolean;
}

/**
 * Source of truth for the identity blocklist.
 *
 * ── Why this exists next to `users.is_blocked` ────────────────────────────
 *
 * That flag lives on a row, so it can only refuse somebody who has already
 * registered, and it is undone by registering again with a fresh Telegram
 * account. This table is keyed on the identity, so an entry can precede the
 * account and survive it.
 *
 * ── Why there is no cache, unlike `BlockedIpService` ──────────────────────
 *
 * The IP list is read by a guard on every request, so it pays for a 30-second
 * in-process cache. This one is read at registration, login and linking — a
 * handful of times per person, ever. A cache there would buy nothing and cost
 * the thing that matters most on a blocklist: an operator who adds an entry
 * expects it to bite on the next attempt, not within half a minute.
 *
 * ── Expiry is filtered, never deleted ────────────────────────────────────
 *
 * `expiresAt` in the past reads as "not blocked", but the row stays. A ban that
 * erases its own record leaves an operator unable to answer "was this person
 * ever blocked, and why" — which is the question that actually gets asked.
 */
@Injectable()
export class BlockedIdentityService {
  private readonly logger = new Logger(BlockedIdentityService.name);

  public constructor(private readonly prismaService: PrismaService) {}

  // ── Read API ───────────────────────────────────────────────────────────

  /**
   * The live entry for an identity, or `null`.
   *
   * Takes the RAW value and normalises it here, so no caller can look up a
   * spelling the writer never stored. Every enforcement point goes through
   * this.
   */
  public async find(
    kind: BlockedIdentityKind,
    rawValue: string,
  ): Promise<BlockedIdentity | null> {
    const normalised = normaliseBlockedIdentity(kind, rawValue);
    if (!normalised.ok) return null;
    const entry = await this.prismaService.blockedIdentity.findUnique({
      where: { kind_value: { kind, value: normalised.value } },
    });
    if (entry === null) return null;
    return isLive(entry) ? entry : null;
  }

  /**
   * The first live entry among several identities — the shape every caller
   * actually needs, because a person arrives with a Telegram id AND possibly an
   * e-mail and a login, and any one of them being listed is a refusal.
   *
   * Entries with a `null`/empty value are skipped rather than treated as a
   * match: an anonymous web sign-up has no Telegram id, and looking one up
   * would be asking "is the empty identity blocked".
   */
  public async findFirstMatch(
    candidates: ReadonlyArray<{
      readonly kind: BlockedIdentityKind;
      readonly value: string | null | undefined;
    }>,
  ): Promise<BlockedIdentity | null> {
    const lookups: Prisma.BlockedIdentityWhereInput[] = [];
    for (const candidate of candidates) {
      if (typeof candidate.value !== 'string') continue;
      const normalised = normaliseBlockedIdentity(candidate.kind, candidate.value);
      if (!normalised.ok) continue;
      lookups.push({ kind: candidate.kind, value: normalised.value });
    }
    if (lookups.length === 0) return null;

    const now = new Date();
    return this.prismaService.blockedIdentity.findFirst({
      where: {
        OR: lookups,
        // Expired entries are invisible to enforcement but stay in the table.
        AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Convenience for the commonest question: is this Telegram id refused? */
  public async findByTelegramId(
    telegramId: bigint | number | null | undefined,
  ): Promise<BlockedIdentity | null> {
    const value = telegramIdToBlockedValue(telegramId);
    if (value === null) return null;
    return this.find(BlockedIdentityKind.TELEGRAM_ID, value);
  }

  /**
   * A PAGE of the blocklist, and how many rows there are in total.
   *
   * PAGINATED, because the remote list alone puts fifteen thousand rows on
   * this table. The old `take: 500` answered the operator's question ("what
   * is on the list?") with the five hundred rows that happened to be newest —
   * a list that looked short and was not, and a screen where the operator
   * could not reach the entry they were looking for.
   *
   * The count is a separate query rather than a window function so the
   * answer stays exact on a table this size.
   */
  public async list(input: {
    readonly kind?: BlockedIdentityKind;
    readonly search?: string;
    /** Restrict to one owner — `manual`, `cascade`, `remote`, … */
    readonly source?: string;
    readonly page?: number;
    readonly pageSize?: number;
  } = {}): Promise<{ readonly items: readonly BlockedIdentity[]; readonly total: number }> {
    const search = (input.search ?? '').trim();
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const pageSize = Math.min(
      LIST_MAX_PAGE_SIZE,
      Math.max(1, Math.floor(input.pageSize ?? LIST_DEFAULT_PAGE_SIZE)),
    );
    const where: Prisma.BlockedIdentityWhereInput = {
      ...(input.kind === undefined ? {} : { kind: input.kind }),
      ...(input.source === undefined ? {} : { source: input.source }),
      ...(search.length === 0
        ? {}
        : {
            OR: [
              { value: { contains: search, mode: 'insensitive' } },
              { reason: { contains: search, mode: 'insensitive' } },
            ],
          }),
    };
    const items = await this.prismaService.blockedIdentity.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const total = await this.prismaService.blockedIdentity.count({ where });
    return { items, total };
  }

  /**
   * Reconciles the table against a remote list of identities.
   *
   * ── What it changes, and what it refuses to ──────────────────────────────
   *
   * Three kinds of row, and the difference between them is the whole point:
   *
   *   `remote`   — this sync's own rows. It creates them, it removes them,
   *                 and it removes them ONLY when the upstream list no
   *                 longer names them (an appeal that succeeded upstream).
   *   `manual`   — a person typed it. The sync never removes it, and never
   *                 rewrites its terms: an operator's decision is not
   *                 upstream's to undo.
   *   `cascade`  — a ban captured it. The same: the ban is this panel's own
   *                 decision, and lifting it is the operator's business.
   *
   * A value the remote list carries that this panel already refuses under one
   * of its own sources is counted as `skipped` and left alone. It is NOT
   * inserted a second time — the unique index on `(kind, value)` would
   * refuse it anyway — and it is NOT adopted: adopting it would make the sync
   * the owner of somebody else's row, and the next upstream removal would
   * then delete it.
   *
   * ── Why it is a set difference and not a loop of writes ──────────────────
   *
   * `addMany` inserts one row per value, and fifteen thousand values are
   * fifteen thousand statements. This reads what the panel already holds and
   * writes only the DIFFERENCE: one read of the `remote` rows, one
   * `createMany` for the new ones, one `deleteMany` for the ones upstream
   * dropped, and a handful of updates for the reasons that changed.
   *
   * `dryRun` computes exactly the same difference and writes none of it.
   */
  public async reconcileRemoteSet(input: {
    readonly entries: ReadonlyArray<{
      readonly kind: BlockedIdentityKind;
      readonly value: string;
      readonly reason?: string | null;
    }>;
    readonly dryRun?: boolean;
  }): Promise<RemoteBlocklistReconcileResult> {
    const normalised: Array<{
      kind: BlockedIdentityKind;
      value: string;
      reason: string | null;
    }> = [];
    const rejected: Array<{ value: string; reason: string }> = [];
    const seen = new Set<string>();
    for (const entry of input.entries) {
      const result = normaliseBlockedIdentity(entry.kind, entry.value);
      if (!result.ok) {
        rejected.push({ value: entry.value, reason: result.reason });
        continue;
      }
      const key = remoteKey(entry.kind, result.value);
      // A remote list may name the same value twice; the second occurrence is
      // the first one, not a second identity.
      if (seen.has(key)) continue;
      seen.add(key);
      normalised.push({ kind: entry.kind, value: result.value, reason: entry.reason ?? null });
    }

    const remoteRows = await this.prismaService.blockedIdentity.findMany({
      where: { source: REMOTE_BLOCKLIST_SOURCE },
      select: { id: true, kind: true, value: true, reason: true },
    });
    const remoteByKey = new Map<string, { id: string; reason: string | null }>();
    for (const row of remoteRows) {
      remoteByKey.set(remoteKey(row.kind, row.value), { id: row.id, reason: row.reason });
    }

    const occupied = await this.findOccupiedKeys(normalised);

    const toAdd: Array<{
      kind: BlockedIdentityKind;
      value: string;
      reason: string | null;
    }> = [];
    const reasonUpdates: Array<{ id: string; reason: string | null }> = [];
    let unchanged = 0;
    let skipped = 0;
    for (const entry of normalised) {
      const key = remoteKey(entry.kind, entry.value);
      const owned = remoteByKey.get(key);
      if (owned !== undefined) {
        unchanged += 1;
        // The upstream reason is the operator's only explanation of WHY this
        // person is refused, and upstream is the one that knows it. It changes
        // when the upstream list is corrected, and the row must follow.
        if (owned.reason !== entry.reason) {
          reasonUpdates.push({ id: owned.id, reason: entry.reason });
        }
        continue;
      }
      if (occupied.has(key)) {
        skipped += 1;
        continue;
      }
      toAdd.push(entry);
    }

    const incomingKeys = new Set(normalised.map((entry) => remoteKey(entry.kind, entry.value)));
    const toRemove = remoteRows.filter(
      (row) => !incomingKeys.has(remoteKey(row.kind, row.value)),
    );

    if (input.dryRun === true) {
      return {
        added: toAdd.length,
        removed: toRemove.length,
        unchanged,
        skipped,
        rejected,
        reasonUpdates: reasonUpdates.length,
        applied: false,
      };
    }

    if (toAdd.length > 0) {
      await this.prismaService.blockedIdentity.createMany({
        data: toAdd.map((entry) => ({
          kind: entry.kind,
          value: entry.value,
          reason: entry.reason,
          source: REMOTE_BLOCKLIST_SOURCE,
          // The sync is not a person: there is no admin behind it, and no
          // account the row came from. Both stay empty on purpose — the
          // cascade release finds rows by `originUserId`, and a remote row
          // must never be caught by an unblock of somebody else's account.
          createdById: null,
          originUserId: null,
          // The upstream list has no expiry: an entry there is a decision
          // about a person, and it ends when upstream ends it.
          expiresAt: null,
        })),
        // A concurrent write may have taken one of these values between the
        // read above and this insert. The unique index is the authority on
        // what is listed, and skipping the duplicate is what keeps the sync
        // from failing over a race it did not cause.
        skipDuplicates: true,
      });
    }

    for (const update of reasonUpdates) {
      await this.prismaService.blockedIdentity.update({
        where: { id: update.id },
        data: { reason: update.reason },
      });
    }

    if (toRemove.length > 0) {
      await this.prismaService.blockedIdentity.deleteMany({
        where: { id: { in: toRemove.map((row) => row.id) } },
      });
    }

    return {
      added: toAdd.length,
      removed: toRemove.length,
      unchanged,
      skipped,
      rejected,
      reasonUpdates: reasonUpdates.length,
      applied: true,
    };
  }

  /**
   * The incoming values this panel ALREADY refuses under a source of its own.
   *
   * Everything except `remote` — an operator's paste, a captured ban — so
   * that the reconciliation can leave those rows alone instead of trying to
   * insert a second row for a value the unique index already holds.
   *
   * Read in chunks, because the remote list brings fifteen thousand values
   * and one `IN` list that long is a statement nobody wants to plan.
   */
  private async findOccupiedKeys(
    entries: ReadonlyArray<{ kind: BlockedIdentityKind; value: string }>,
  ): Promise<Set<string>> {
    const byKind = new Map<BlockedIdentityKind, string[]>();
    for (const entry of entries) {
      const values = byKind.get(entry.kind) ?? [];
      values.push(entry.value);
      byKind.set(entry.kind, values);
    }
    const occupied = new Set<string>();
    for (const [kind, values] of byKind) {
      for (let offset = 0; offset < values.length; offset += OCCUPIED_QUERY_CHUNK) {
        const chunk = values.slice(offset, offset + OCCUPIED_QUERY_CHUNK);
        const rows = await this.prismaService.blockedIdentity.findMany({
          where: {
            kind,
            value: { in: chunk },
            source: { not: REMOTE_BLOCKLIST_SOURCE },
          },
          select: { kind: true, value: true },
        });
        for (const row of rows) {
          occupied.add(remoteKey(row.kind, row.value));
        }
      }
    }
    return occupied;
  }

  // ── Write API ──────────────────────────────────────────────────────────

  /**
   * Adds one or many identities in a single call.
   *
   * BULK IS THE DEFAULT SHAPE, not a convenience wrapper: the operator need
   * this exists for is "here is a list of ids to keep out", and a per-row
   * endpoint turns that into N requests with N chances to stop halfway.
   *
   * Rows are reported individually — added / promoted / already present /
   * rejected — because a paste of two hundred lines with three typos in it must
   * not fail as a unit. Refusing the whole list would teach operators to paste
   * smaller lists, not to fix the typos.
   *
   * ── `manual` and `cascade` are not two labels for one row ─────────────────
   *
   * They are two different powers. The guest support gate REFUSES on `manual`
   * and only MARKS on `cascade`, so a collision between them is not "already
   * there" — it is the caller asking for something the existing row does not do.
   *
   * That made the single most important call in the feature a no-op. An
   * operator silencing the device of somebody they had already blocked hit the
   * cascade rows the block itself had written, got them counted as duplicates,
   * and was told `silenced: 2` while both rows kept `source: 'cascade'` and the
   * device went on opening conversations for ever. Worse, unblocking that user
   * later deletes cascade rows, so the silence would have evaporated a second
   * time.
   *
   * So a `manual` write PROMOTES the row it collided with. The reverse never
   * happens: a cascade write leaves an existing row alone, because a ban must
   * not silently downgrade a decision a person made. An already-`manual` row is
   * also left alone — re-pasting a list that overlaps the previous one is
   * ordinary, and rewriting `reason`/`expiresAt` from it would quietly turn a
   * thirty-day entry somebody chose into a permanent one.
   */
  public async addMany(input: {
    readonly kind: BlockedIdentityKind;
    readonly values: readonly string[];
    readonly reason?: string | null;
    readonly expiresAt?: Date | null;
    readonly source?: string;
    readonly createdById?: string | null;
    /** For cascade rows: the user whose block produced them. */
    readonly originUserId?: string | null;
  }): Promise<{
    readonly added: readonly BlockedIdentity[];
    /** Existing `cascade` rows this manual write raised to `manual`. */
    readonly promoted: readonly BlockedIdentity[];
    readonly duplicates: readonly string[];
    readonly rejected: ReadonlyArray<{ readonly value: string; readonly reason: string }>;
  }> {
    const added: BlockedIdentity[] = [];
    const promoted: BlockedIdentity[] = [];
    const duplicates: string[] = [];
    const rejected: Array<{ value: string; reason: string }> = [];
    // Within one paste the same id can appear twice; the second occurrence is a
    // duplicate of the first, not of anything in the database.
    const seen = new Set<string>();

    for (const raw of input.values) {
      const normalised = normaliseBlockedIdentity(input.kind, raw);
      if (!normalised.ok) {
        rejected.push({ value: raw, reason: normalised.reason });
        continue;
      }
      if (seen.has(normalised.value)) {
        duplicates.push(normalised.value);
        continue;
      }
      seen.add(normalised.value);

      try {
        const entry = await this.prismaService.blockedIdentity.create({
          data: {
            kind: input.kind,
            value: normalised.value,
            reason: input.reason ?? null,
            source: input.source ?? 'manual',
            createdById: input.createdById ?? null,
            originUserId: input.originUserId ?? null,
            expiresAt: input.expiresAt ?? null,
          },
        });
        added.push(entry);
      } catch (err: unknown) {
        // P2002 is the unique index doing its job — the identity is already
        // listed. Reported as a duplicate rather than an error: re-pasting a
        // list that overlaps the previous one is normal operator behaviour and
        // must not look like a failure.
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          // …but only when the row that is already there does what the caller
          // asked for. See the note on this method: a `manual` write landing on
          // a `cascade` row is the operator's silence colliding with the ban's
          // own mark, and calling that a duplicate left the device unsilenced.
          if ((input.source ?? 'manual') === 'manual') {
            const existing = await this.prismaService.blockedIdentity.findUnique({
              where: { kind_value: { kind: input.kind, value: normalised.value } },
              select: { id: true, source: true },
            });
            if (existing !== null && existing.source !== 'manual') {
              const entry = await this.prismaService.blockedIdentity.update({
                where: { id: existing.id },
                data: {
                  source: 'manual',
                  reason: input.reason ?? null,
                  createdById: input.createdById ?? null,
                  expiresAt: input.expiresAt ?? null,
                  // Cleared on purpose. `releaseCascadeForUser` finds rows by
                  // this column, and a promoted row must survive the unblock of
                  // the account that first produced it — the operator listed it
                  // by hand afterwards, and that decision is not undone by
                  // lifting the ban it happened to start from.
                  originUserId: null,
                },
              });
              promoted.push(entry);
              continue;
            }
          }
          duplicates.push(normalised.value);
          continue;
        }
        throw err;
      }
    }

    if (added.length > 0 || promoted.length > 0) {
      this.logger.log(
        `Blocklist: added ${added.length}, promoted ${promoted.length} ${input.kind} entries ` +
          `(source=${input.source ?? 'manual'})`,
      );
    }
    return { added, promoted, duplicates, rejected };
  }

  public async remove(id: string): Promise<void> {
    const existing = await this.prismaService.blockedIdentity.findUnique({ where: { id } });
    if (existing === null) throw new NotFoundException('Blocklist entry not found');
    await this.prismaService.blockedIdentity.delete({ where: { id } });
  }

  /**
   * Captures the identities of an existing user onto the blocklist.
   *
   * This is what makes blocking an account outlast the account. Called when an
   * operator blocks a user; `source: 'cascade'` plus `originUserId` keeps those
   * entries distinguishable from ones an operator typed, so removing a ban can
   * find exactly what that ban created and nothing else.
   *
   * ── Why device ids are captured here but never gate a sign-up ───────────
   *
   * A Telegram id, an e-mail and a login are things a person types at
   * registration, so listing them refuses the next attempt at the door. A
   * hardware id is not: it appears only once a VPN client connects, long after
   * the account exists. It is captured anyway because it is the one identifier
   * a ban evader carries across a new Telegram account and a new mailbox — the
   * enforcement for it necessarily runs after the fact.
   */
  public async captureFromUser(input: {
    readonly userId: string;
    readonly telegramId: bigint | null;
    readonly email: string | null;
    readonly webLogin: string | null;
    /** Hardware ids read from the VPN panel. Empty when it was unreachable. */
    readonly hwids?: readonly string[];
    /**
     * Device fingerprints the cabinet observed for this account.
     *
     * Copied here because `device_observations` cascade-deletes with the
     * user, and deleting a banned account is frequently the next thing an
     * operator does. Without this copy the ban would forget the machine at
     * the exact moment the account it belonged to went away.
     */
    readonly deviceFingerprints?: readonly string[];
    readonly reason?: string | null;
    readonly createdById?: string | null;
  }): Promise<{ readonly identities: number; readonly devices: number }> {
    const jobs: Array<{ kind: BlockedIdentityKind; values: string[] }> = [];
    const telegram = telegramIdToBlockedValue(input.telegramId);
    if (telegram !== null) {
      jobs.push({ kind: BlockedIdentityKind.TELEGRAM_ID, values: [telegram] });
    }
    if (typeof input.email === 'string' && input.email.trim().length > 0) {
      jobs.push({ kind: BlockedIdentityKind.EMAIL, values: [input.email] });
    }
    if (typeof input.webLogin === 'string' && input.webLogin.trim().length > 0) {
      jobs.push({ kind: BlockedIdentityKind.WEB_LOGIN, values: [input.webLogin] });
    }
    const hwids = (input.hwids ?? []).filter((value) => value.trim().length > 0);
    if (hwids.length > 0) {
      jobs.push({ kind: BlockedIdentityKind.DEVICE_HWID, values: [...hwids] });
    }
    const fingerprints = (input.deviceFingerprints ?? []).filter(
      (value) => value.trim().length > 0,
    );
    if (fingerprints.length > 0) {
      jobs.push({ kind: BlockedIdentityKind.DEVICE_FP, values: [...fingerprints] });
    }

    let identities = 0;
    let devices = 0;
    for (const job of jobs) {
      const result = await this.addMany({
        kind: job.kind,
        values: job.values,
        reason: input.reason ?? null,
        source: 'cascade',
        createdById: input.createdById ?? null,
        originUserId: input.userId,
      });
      if (
        job.kind === BlockedIdentityKind.DEVICE_HWID ||
        job.kind === BlockedIdentityKind.DEVICE_FP
      ) {
        devices += result.added.length;
      } else {
        identities += result.added.length;
      }
    }
    return { identities, devices };
  }

  /**
   * Drops the `cascade` entries created when this user was blocked.
   *
   * Unblocking has to undo the cascade or an unblocked person stays locked out
   * by the entries their own ban created — a bug that would look exactly like
   * "unblock does nothing". Manually typed entries are left alone on purpose:
   * an operator who listed this id by hand meant it, and a later unblock of one
   * account is not consent to drop that.
   *
   * TWO WAYS OF FINDING THE SAME ROWS, and both are load-bearing. `originUserId`
   * is exact and is the only way a captured DEVICE id can be found at all — it
   * is not derivable from the account. The value lookups additionally catch a
   * cascade row written before that column carried anything, and cost one more
   * OR arm in a query that runs once per unblock.
   */
  public async releaseCascadeForUser(input: {
    readonly userId: string;
    readonly telegramId: bigint | null;
    readonly email: string | null;
    readonly webLogin: string | null;
  }): Promise<number> {
    const lookups: Prisma.BlockedIdentityWhereInput[] = [{ originUserId: input.userId }];
    const telegram = telegramIdToBlockedValue(input.telegramId);
    if (telegram !== null) {
      lookups.push({ kind: BlockedIdentityKind.TELEGRAM_ID, value: telegram });
    }
    for (const [kind, raw] of [
      [BlockedIdentityKind.EMAIL, input.email],
      [BlockedIdentityKind.WEB_LOGIN, input.webLogin],
    ] as const) {
      if (typeof raw !== 'string' || raw.trim().length === 0) continue;
      const normalised = normaliseBlockedIdentity(kind, raw);
      if (normalised.ok) lookups.push({ kind, value: normalised.value });
    }

    const { count } = await this.prismaService.blockedIdentity.deleteMany({
      where: { source: 'cascade', OR: lookups },
    });
    return count;
  }
}

/** An entry with no expiry, or one whose expiry has not passed yet. */
function isLive(entry: BlockedIdentity): boolean {
  return entry.expiresAt === null || entry.expiresAt.getTime() > Date.now();
}

/**
 * The key two identities share.
 *
 * `(kind, value)` is what the unique index is built on, so it is what "the
 * same identity" means here too — a Telegram id `111` and an e-mail
 * `111@x.com` are two different people as far as the table is concerned.
 */
function remoteKey(kind: BlockedIdentityKind, value: string): string {
  return `${kind}:${value}`;
}

/** Thrown by enforcement points so the refusal reads the same everywhere. */
export class IdentityBlockedException extends BadRequestException {
  public constructor() {
    super('IDENTITY_BLOCKED');
  }
}
