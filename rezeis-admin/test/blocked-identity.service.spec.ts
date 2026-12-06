import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BlockedIdentityKind, Prisma } from '@prisma/client';

import { BlockedIdentityService } from '../src/modules/blocked-identities/services/blocked-identity.service';
import { normaliseBlockedIdentity } from '../src/modules/blocked-identities/utils/normalise-identity.util';

/**
 * The identity blocklist.
 *
 * A blocklist has one failure mode that matters and it is silent: the entry is
 * there, the operator can see it in the table, and it matches nothing. Every
 * case below is a way that happens.
 *
 * The normalisation half is where most of them live, because the unique index
 * is `(kind, value)` — so what "the same person" means is decided entirely by
 * that function, and a writer and a reader that disagree by one space produce a
 * list that quietly does nothing.
 */

/**
 * Does a row satisfy a `where` clause?
 *
 * Only the shapes this service actually issues: an equality, `in`, `not`,
 * `contains`, `gt`, and the `AND` / `OR` arms. The fake has to be
 * HONEST about the filters, or a test that asserts "the sync left the manual
 * rows alone" would pass against a fake that ignored the very clause the
 * assertion is about.
 */
function matches(row: Record<string, unknown>, where: unknown): boolean {
  if (where === undefined || where === null) return true;
  const clauses = where as Record<string, unknown>;
  for (const [field, condition] of Object.entries(clauses)) {
    if (field === 'AND') {
      const arms = condition as Record<string, unknown>[];
      if (!arms.every((arm) => matches(row, arm))) return false;
      continue;
    }
    if (field === 'OR') {
      const arms = condition as Record<string, unknown>[];
      if (!arms.some((arm) => matches(row, arm))) return false;
      continue;
    }
    const value = row[field];
    if (condition !== null && typeof condition === 'object' && !Array.isArray(condition)) {
      const op = condition as Record<string, unknown>;
      if ('in' in op) {
        const list = op['in'];
        if (!Array.isArray(list) || !list.includes(value)) return false;
        continue;
      }
      if ('not' in op) {
        if (value === op['not']) return false;
        continue;
      }
      if ('contains' in op) {
        const needle = String(op['contains']).toLowerCase();
        const haystack = String(value ?? '').toLowerCase();
        if (!haystack.includes(needle)) return false;
        continue;
      }
      if ('gt' in op) {
        if (!(value instanceof Date)) return false;
        if (value.getTime() <= (op['gt'] as Date).getTime()) return false;
        continue;
      }
    }
    if (value !== condition) return false;
  }
  return true;
}

function fakePrisma(rows: Array<Record<string, unknown>> = []) {
  const store = [...rows];
  const calls: unknown[] = [];
  return {
    calls,
    store,
    blockedIdentity: {
      findUnique: async ({ where }: { where: { kind_value: { kind: string; value: string } } }) => {
        calls.push(['findUnique', where]);
        return (
          store.find(
            (r) => r.kind === where.kind_value.kind && r.value === where.kind_value.value,
          ) ?? null
        );
      },
      findFirst: async (args: { where?: Record<string, unknown> }) => {
        calls.push(['findFirst', args]);
        return store.find((r) => matches(r, args.where)) ?? null;
      },
      findMany: async (args: {
        where?: Record<string, unknown>;
        skip?: number;
        take?: number;
      }) => {
        calls.push(['findMany', args]);
        const found = store.filter((r) => matches(r, args.where));
        const skip = args.skip ?? 0;
        const take = args.take ?? found.length;
        return found.slice(skip, skip + take);
      },
      count: async (args: { where?: Record<string, unknown> }) => {
        calls.push(['count', args]);
        return store.filter((r) => matches(r, args.where)).length;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (store.some((r) => r.kind === data.kind && r.value === data.value)) {
          throw new Prisma.PrismaClientKnownRequestError('duplicate', {
            code: 'P2002',
            clientVersion: 'test',
          });
        }
        const row = { id: `row-${store.length + 1}`, expiresAt: null, ...data };
        store.push(row);
        return row;
      },
      createMany: async ({
        data,
        skipDuplicates,
      }: {
        data: Array<Record<string, unknown>>;
        skipDuplicates?: boolean;
      }) => {
        calls.push(['createMany', data.length]);
        let count = 0;
        for (const row of data) {
          if (store.some((r) => r.kind === row.kind && r.value === row.value)) {
            if (skipDuplicates === true) continue;
            throw new Prisma.PrismaClientKnownRequestError('duplicate', {
              code: 'P2002',
              clientVersion: 'test',
            });
          }
          store.push({ id: `row-${store.length + 1}`, expiresAt: null, ...row });
          count += 1;
        }
        return { count };
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        calls.push(['update', where, data]);
        const row = store.find((r) => r.id === where.id);
        if (row === undefined) throw new Error(`no row ${where.id}`);
        Object.assign(row, data);
        return row;
      },
      delete: async ({ where }: { where: { id: string } }) => {
        calls.push(['delete', where]);
        return null;
      },
      deleteMany: async (args: { where: Record<string, unknown> }) => {
        calls.push(['deleteMany', args.where]);
        const doomed = store.filter((r) => matches(r, args.where));
        for (const row of doomed) {
          const index = store.indexOf(row);
          if (index >= 0) store.splice(index, 1);
        }
        return { count: doomed.length };
      },
    },
  };
}

function buildService(rows: Array<Record<string, unknown>> = []) {
  const prisma = fakePrisma(rows);
  return { service: new BlockedIdentityService(prisma as never), prisma };
}

describe('blocklist value normalisation', () => {
  it('reduces a Telegram id to digits, whatever shape it was pasted in', () => {
    // Operators paste ids the way their client shows them. All of these name
    // one person, and storing them as four rows would mean three of the four
    // match nothing.
    for (const raw of ['123456789', ' 123456789 ', 'id123456789', 'tg://user?id=123456789']) {
      assert.deepStrictEqual(
        normaliseBlockedIdentity(BlockedIdentityKind.TELEGRAM_ID, raw),
        { ok: true, value: '123456789' },
        raw,
      );
    }
  });

  it('strips leading zeros so one id cannot be two entries', () => {
    assert.deepStrictEqual(
      normaliseBlockedIdentity(BlockedIdentityKind.TELEGRAM_ID, '000123'),
      { ok: true, value: '123' },
    );
  });

  it('refuses a Telegram id with no digits rather than storing an empty value', () => {
    // The failure this prevents: `""` stored under a kind whose whole job is to
    // match a numeric id, silently matching the next caller who also has none.
    assert.deepStrictEqual(
      normaliseBlockedIdentity(BlockedIdentityKind.TELEGRAM_ID, '@durov'),
      { ok: false, reason: 'NOT_NUMERIC' },
    );
  });

  it('lower-cases e-mails and logins', () => {
    // `User@Example.com` walking past an entry for `user@example.com` is the
    // canonical way a blocklist looks right and does nothing.
    assert.deepStrictEqual(
      normaliseBlockedIdentity(BlockedIdentityKind.EMAIL, '  User@Example.COM '),
      { ok: true, value: 'user@example.com' },
    );
    assert.deepStrictEqual(
      normaliseBlockedIdentity(BlockedIdentityKind.WEB_LOGIN, ' AbUser '),
      { ok: true, value: 'abuser' },
    );
  });

  it('refuses something that is not an address at all', () => {
    assert.deepStrictEqual(
      normaliseBlockedIdentity(BlockedIdentityKind.EMAIL, 'not an email'),
      { ok: false, reason: 'NOT_AN_EMAIL' },
    );
  });

  it('refuses an empty value and an absurdly long one', () => {
    assert.deepStrictEqual(normaliseBlockedIdentity(BlockedIdentityKind.WEB_LOGIN, '   '), {
      ok: false,
      reason: 'EMPTY',
    });
    assert.deepStrictEqual(
      normaliseBlockedIdentity(BlockedIdentityKind.WEB_LOGIN, 'x'.repeat(255)),
      { ok: false, reason: 'TOO_LONG' },
    );
  });
});

describe('adding to the blocklist', () => {
  it('reports each row separately instead of failing the paste', async () => {
    // Two hundred lines with three typos must add the other hundred and
    // ninety-seven. Refusing the whole list teaches operators to paste smaller
    // lists, not to fix typos.
    const { service } = buildService();
    const result = await service.addMany({
      kind: BlockedIdentityKind.TELEGRAM_ID,
      values: ['111', '@durov', '222', '111'],
    });

    assert.equal(result.added.length, 2);
    assert.deepStrictEqual(
      result.added.map((r) => r.value),
      ['111', '222'],
    );
    // The repeat inside one paste is a duplicate of the first occurrence, not
    // an error.
    assert.deepStrictEqual(result.duplicates, ['111']);
    assert.deepStrictEqual(result.rejected, [{ value: '@durov', reason: 'NOT_NUMERIC' }]);
  });

  it('treats an identity already listed as a duplicate, not a failure', async () => {
    // Re-pasting a list that overlaps last week's is normal operator
    // behaviour. Surfacing the unique-index violation as an error would make
    // the safe action look broken.
    const { service } = buildService([
      {
        id: 'row-1',
        kind: BlockedIdentityKind.TELEGRAM_ID,
        value: '111',
        // Named explicitly because the column is `@default("manual")` — a
        // stored row always carries one, and a fixture that omits it is a row
        // the database cannot produce. Left off, this reads as a cascade row
        // and the paste promotes it instead of passing over it.
        source: 'manual',
        expiresAt: null,
      },
    ]);
    const result = await service.addMany({
      kind: BlockedIdentityKind.TELEGRAM_ID,
      values: ['111'],
    });

    assert.deepStrictEqual(result.added, []);
    assert.deepStrictEqual(result.duplicates, ['111']);
  });

  it('promotes a cascade row when an operator lists the same value by hand', async () => {
    // ── The defect that made the silence button a guaranteed no-op ──────────
    //
    // `manual` and `cascade` are not two labels for one row: the guest support
    // gate REFUSES on `manual` and only MARKS on `cascade`. So the single most
    // likely press of that button — silencing the device of somebody the
    // operator had already blocked — collided with the cascade rows the block
    // itself had written, was counted as a duplicate, and left both rows
    // marking instead of refusing. The operator was told `silenced: 2` and the
    // device went on opening conversations for ever.
    const { service } = buildService([
      {
        id: 'row-1',
        kind: BlockedIdentityKind.DEVICE_FP,
        value: 'abc123device',
        source: 'cascade',
        originUserId: 'u-1',
        expiresAt: null,
      },
    ]);

    const result = await service.addMany({
      kind: BlockedIdentityKind.DEVICE_FP,
      values: ['abc123device'],
      source: 'manual',
      createdById: 'admin-1',
      reason: 'Guest support abuse',
    });

    assert.deepStrictEqual(result.added, []);
    assert.deepStrictEqual(result.duplicates, [], 'still reported as a mere duplicate');
    assert.equal(result.promoted.length, 1);
    assert.equal(result.promoted[0]?.source, 'manual');
    assert.equal(result.promoted[0]?.createdById, 'admin-1');
    // Cleared so that unblocking the account this row came from cannot delete
    // it: `releaseCascadeForUser` finds cascade rows by `originUserId`, and an
    // operator's explicit silence must outlive the ban it started from.
    assert.equal(result.promoted[0]?.originUserId, null);
  });

  it('never lets a cascade write downgrade a row an operator listed', async () => {
    // The other direction, and it must not happen: a ban must not quietly undo
    // a decision a person made. A later block touching the same device leaves
    // the manual row exactly as it is.
    const { service } = buildService([
      {
        id: 'row-1',
        kind: BlockedIdentityKind.DEVICE_FP,
        value: 'abc123device',
        source: 'manual',
        expiresAt: null,
      },
    ]);

    const result = await service.addMany({
      kind: BlockedIdentityKind.DEVICE_FP,
      values: ['abc123device'],
      source: 'cascade',
      originUserId: 'u-2',
    });

    assert.deepStrictEqual(result.promoted, []);
    assert.deepStrictEqual(result.duplicates, ['abc123device']);
  });

  it('leaves an already-manual row alone rather than rewriting its terms', async () => {
    // Re-pasting an overlapping list is ordinary. Rewriting `reason` and
    // `expiresAt` from the new paste would silently turn a thirty-day entry
    // somebody chose into a permanent one.
    const expires = new Date('2026-12-01T00:00:00.000Z');
    const { service } = buildService([
      {
        id: 'row-1',
        kind: BlockedIdentityKind.EMAIL,
        value: 'abuser@example.com',
        source: 'manual',
        reason: 'spam wave',
        expiresAt: expires,
      },
    ]);

    const result = await service.addMany({
      kind: BlockedIdentityKind.EMAIL,
      values: ['abuser@example.com'],
      source: 'manual',
      reason: 'bulk re-paste',
    });

    assert.deepStrictEqual(result.promoted, []);
    assert.deepStrictEqual(result.duplicates, ['abuser@example.com']);
  });

  it('stores the normalised value, not what was typed', async () => {
    const { service, prisma } = buildService();
    await service.addMany({
      kind: BlockedIdentityKind.EMAIL,
      values: ['  Abuser@Example.COM '],
    });
    assert.equal(prisma.store[0]?.value, 'abuser@example.com');
  });
});

describe('reading the blocklist', () => {
  it('matches a raw value against the stored normalised one', async () => {
    // The reader normalises too. If only the writer did, an entry added as
    // `user@example.com` would never match a sign-up as `User@Example.com` —
    // the exact case the normalisation exists for.
    const { service } = buildService([
      { id: 'row-1', kind: BlockedIdentityKind.EMAIL, value: 'abuser@example.com', expiresAt: null },
    ]);
    const found = await service.find(BlockedIdentityKind.EMAIL, ' AbUser@Example.com ');
    assert.equal(found?.id, 'row-1');
  });

  it('treats an expired entry as absent without deleting it', async () => {
    // A ban that erases its own record leaves an operator unable to answer
    // "was this person ever blocked, and why".
    const expired = {
      id: 'row-1',
      kind: BlockedIdentityKind.TELEGRAM_ID,
      value: '111',
      expiresAt: new Date(Date.now() - 1_000),
    };
    const { service, prisma } = buildService([expired]);

    assert.equal(await service.find(BlockedIdentityKind.TELEGRAM_ID, '111'), null);
    // Still on the list — the row was not removed by reading it.
    assert.equal(prisma.store.length, 1);
    assert.equal((await service.list()).items.length, 1);
  });

  it('honours an expiry still in the future', async () => {
    const { service } = buildService([
      {
        id: 'row-1',
        kind: BlockedIdentityKind.TELEGRAM_ID,
        value: '111',
        expiresAt: new Date(Date.now() + 60_000),
      },
    ]);
    assert.equal((await service.find(BlockedIdentityKind.TELEGRAM_ID, '111'))?.id, 'row-1');
  });

  it('never asks whether the empty identity is blocked', async () => {
    // A web sign-up has no Telegram id and an anonymous one has no e-mail.
    // Looking those up would be asking whether `""` is on the list — which,
    // with a permissive normaliser, is how everyone gets blocked at once.
    const { service, prisma } = buildService();
    const match = await service.findFirstMatch([
      { kind: BlockedIdentityKind.TELEGRAM_ID, value: null },
      { kind: BlockedIdentityKind.EMAIL, value: undefined },
      { kind: BlockedIdentityKind.WEB_LOGIN, value: '   ' },
    ]);

    assert.equal(match, null);
    assert.deepStrictEqual(prisma.calls, [], 'must not reach the database');
  });

  it('filters expiry inside the multi-identity lookup too', async () => {
    // The single-identity read filters in JavaScript; this one has to do it in
    // the query, and a missed filter there would enforce expired bans.
    const { service, prisma } = buildService([
      { id: 'row-1', kind: BlockedIdentityKind.TELEGRAM_ID, value: '111', expiresAt: null },
    ]);
    await service.findFirstMatch([
      { kind: BlockedIdentityKind.TELEGRAM_ID, value: '111' },
    ]);

    const [, args] = prisma.calls[0] as [string, { where: { AND: unknown[] } }];
    assert.deepStrictEqual(args.where.AND, [
      { OR: [{ expiresAt: null }, { expiresAt: { gt: (args.where.AND[0] as { OR: { expiresAt: { gt: Date } }[] }).OR[1].expiresAt.gt } }] },
    ]);
  });
});

describe('cascading a user block onto their identities', () => {
  it('captures every identity the account carries', async () => {
    // This is what makes blocking outlast the account: without it, the same
    // person signs up again and the ban is gone.
    const { service, prisma } = buildService();
    const captured = await service.captureFromUser({
      userId: 'user-1',
      telegramId: 123n,
      email: 'Abuser@Example.com',
      webLogin: 'AbUser',
      reason: 'spam',
    });

    assert.equal(captured.identities, 3);
    assert.equal(captured.devices, 0);
    assert.deepStrictEqual(
      prisma.store.map((r) => [r.kind, r.value, r.source]),
      [
        [BlockedIdentityKind.TELEGRAM_ID, '123', 'cascade'],
        [BlockedIdentityKind.EMAIL, 'abuser@example.com', 'cascade'],
        [BlockedIdentityKind.WEB_LOGIN, 'abuser', 'cascade'],
      ],
    );
  });

  it('skips the identities the account does not have', async () => {
    const { service, prisma } = buildService();
    const captured = await service.captureFromUser({
      userId: 'user-1',
      telegramId: null,
      email: null,
      webLogin: 'only-login',
    });
    assert.equal(captured.identities, 1);
    assert.equal(prisma.store.length, 1);
  });

  it('releases only what the cascade created, never a hand-typed entry', async () => {
    // Unblocking has to undo its own cascade or the person stays locked out by
    // the entries their ban created — a bug that looks exactly like "unblock
    // does nothing". But an operator who listed this id by hand meant it, and
    // unblocking one account is not consent to drop that.
    const { service, prisma } = buildService();
    await service.releaseCascadeForUser({
      userId: 'user-1',
      telegramId: 123n,
      email: null,
      webLogin: null,
    });

    const [, where] = prisma.calls[0] as [string, Record<string, unknown>];
    assert.equal(where.source, 'cascade');
    // Two arms, and the ORDER is the claim: `originUserId` first because it is
    // the only arm that can find a captured DEVICE id — that value is not
    // derivable from the account, so an unblock that relied on the value
    // lookups alone would leave a person banned by a device entry their own
    // ban created, with the VPN panel unreachable and no way to notice.
    assert.deepStrictEqual(where.OR, [
      { originUserId: 'user-1' },
      { kind: BlockedIdentityKind.TELEGRAM_ID, value: '123' },
    ]);
  });
});

describe('reconciling against a remote list', () => {
  it('adds what the remote list carries and keeps what it still carries', async () => {
    const { service, prisma } = buildService([
      { id: 'row-1', kind: BlockedIdentityKind.TELEGRAM_ID, value: '111', source: 'remote', reason: 'old', expiresAt: null },
    ]);
    const result = await service.reconcileRemoteSet({
      entries: [
        { kind: BlockedIdentityKind.TELEGRAM_ID, value: '111', reason: 'still bad' },
        { kind: BlockedIdentityKind.TELEGRAM_ID, value: '444', reason: 'new' },
      ],
    });

    assert.equal(result.added, 1);
    assert.equal(result.unchanged, 1);
    assert.equal(result.removed, 0);
    assert.equal(result.applied, true);
    const added = prisma.store.find((r) => r.value === '444');
    assert.equal(added?.source, 'remote');
    assert.equal(added?.reason, 'new');
    // The row the sync owns carries no admin and no origin account: it must
    // not be caught by the unblock of somebody else's account.
    assert.equal(added?.createdById, null);
    assert.equal(added?.originUserId, null);
    assert.equal(added?.expiresAt, null);
  });

  it('removes only the rows the sync itself owns', async () => {
    // The upstream list dropping an entry is an appeal that succeeded THERE.
    // It says nothing about a ban this panel's own operator made, and nothing
    // about a row somebody typed by hand.
    const { service, prisma } = buildService([
      { id: 'row-1', kind: BlockedIdentityKind.TELEGRAM_ID, value: '111', source: 'remote', expiresAt: null },
      { id: 'row-2', kind: BlockedIdentityKind.TELEGRAM_ID, value: '222', source: 'manual', expiresAt: null },
      { id: 'row-3', kind: BlockedIdentityKind.TELEGRAM_ID, value: '333', source: 'cascade', expiresAt: null },
    ]);
    const result = await service.reconcileRemoteSet({ entries: [] });

    assert.equal(result.removed, 1);
    assert.equal(result.added, 0);
    assert.deepStrictEqual(
      prisma.store.map((r) => r.value).sort(),
      ['222', '333'],
      "the operator's row and the ban's row must both survive",
    );
  });

  it('leaves a value this panel already refuses under its own source alone', async () => {
    // The unique index would refuse the insert anyway — but the sync must not
    // even TRY, because adopting somebody else's row would make the sync its
    // owner and the next upstream removal would then delete it.
    const { service, prisma } = buildService([
      {
        id: 'row-1',
        kind: BlockedIdentityKind.TELEGRAM_ID,
        value: '111',
        source: 'manual',
        reason: null,
        expiresAt: null,
      },
    ]);
    const result = await service.reconcileRemoteSet({
      entries: [{ kind: BlockedIdentityKind.TELEGRAM_ID, value: '111', reason: 'upstream' }],
    });

    assert.equal(result.added, 0);
    assert.equal(result.skipped, 1);
    assert.equal(result.unchanged, 0);
    assert.equal(prisma.store.length, 1);
    // The operator's row keeps its own terms — the upstream reason did not
    // overwrite it.
    assert.equal(prisma.store[0]?.source, 'manual');
    assert.equal(prisma.store[0]?.reason, null);
  });

  it('writes nothing in a dry run', async () => {
    const { service, prisma } = buildService([
      { id: 'row-1', kind: BlockedIdentityKind.TELEGRAM_ID, value: '111', source: 'remote', expiresAt: null },
    ]);
    const result = await service.reconcileRemoteSet({
      entries: [{ kind: BlockedIdentityKind.TELEGRAM_ID, value: '444' }],
      dryRun: true,
    });

    assert.equal(result.applied, false);
    assert.equal(result.added, 1);
    assert.equal(result.removed, 1);
    assert.equal(prisma.store.length, 1, 'the table must be untouched');
  });

  it('follows the reason upstream corrected', async () => {
    const { service, prisma } = buildService([
      { id: 'row-1', kind: BlockedIdentityKind.TELEGRAM_ID, value: '111', source: 'remote', reason: 'wrong reason', expiresAt: null },
    ]);
    const result = await service.reconcileRemoteSet({
      entries: [{ kind: BlockedIdentityKind.TELEGRAM_ID, value: '111', reason: 'right reason' }],
    });

    assert.equal(result.reasonUpdates, 1);
    assert.equal(result.unchanged, 1);
    assert.equal(prisma.store[0]?.reason, 'right reason');
  });

  it('refuses a value that is not an identity at all', async () => {
    const { service } = buildService();
    const result = await service.reconcileRemoteSet({
      entries: [{ kind: BlockedIdentityKind.TELEGRAM_ID, value: 'not-a-number' }],
    });

    assert.deepStrictEqual(result.rejected, [{ value: 'not-a-number', reason: 'NOT_NUMERIC' }]);
    assert.equal(result.added, 0);
  });
});