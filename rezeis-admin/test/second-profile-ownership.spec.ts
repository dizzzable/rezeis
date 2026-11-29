import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SubscriptionStatus } from '@prisma/client';

import {
  couldBeSecondProfile,
  expectedSecondProfileUsername,
  findSecondProfile,
  firstProfilePanelId,
  loadSecondProfileIndex,
  readSecondProfileMarker,
  SECOND_PROFILE_DESCRIPTION_PREFIX,
  SECOND_PROFILE_USERNAME_SUFFIX,
  secondProfileCandidateOf,
  SecondProfileIndex,
} from '../src/modules/profile-sync/second-profile-ownership.util';
import { readProfileOwnerMarker } from '../src/modules/profile-sync/panel-owner-marker';
import { assertPanelProfileOwnership } from '../src/modules/profile-sync/profile-sync.processor';
import {
  SecondProfileSyncService,
  secondProfileUsername,
} from '../src/modules/profile-sync/second-profile-sync.service';

/**
 * WHOSE A SECOND REMNAWAVE PROFILE IS (`second-profile-ownership.util.ts`).
 *
 * The rule is read by the importers, the comparison, the fraud detectors, the
 * contests and the webhook, and it answers two questions that fail in opposite
 * directions: "may this be a second profile" says yes on doubt (nothing is
 * imported, deleted or linked), "which subscription is it part of" says nobody
 * on doubt (nothing is counted for the wrong customer). These cases hold both.
 */

const PART = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 100,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
};

type Row = Record<string, unknown>;

function row(overrides: Row = {}): Row {
  return {
    id: 'sub-1',
    userId: 'user-1',
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    status: SubscriptionStatus.ACTIVE,
    remnawaveId: '41',
    remnawavePanelId: 41,
    remnawavePanelUsername: 'ivan',
    secondPart: PART,
    secondRemnawaveId: '77',
    ...overrides,
  };
}

function index(rows: readonly Row[]): SecondProfileIndex {
  return new SecondProfileIndex(rows as never);
}

/** The second profile as Remnawave's list carries it. */
const SECOND = { uuid: '77', panelId: 77, username: 'ivan-part2', description: 'Rezeis: вторая часть ivan', telegramId: null, email: null };

describe('the name and the description of a second profile', () => {
  it('are spelled exactly as the sync spells them', async () => {
    for (const primary of ['ivan', 'rz_johnny_sub', 'rz-johnny-sub-1', 'x'.repeat(40), 'a.b', 'ab']) {
      assert.equal(expectedSecondProfileUsername(primary), secondProfileUsername(primary), primary);
      assert.ok(expectedSecondProfileUsername(primary).endsWith(SECOND_PROFILE_USERNAME_SUFFIX));
    }

    // The description has no function of its own in the sync: read it off the
    // CREATE the sync sends.
    let description: unknown;
    const service = new SecondProfileSyncService(
      {
        subscription: {
          findUnique: async () => ({ ...row({ secondRemnawaveId: null }), expiresAt: null, deviceLimit: 3, externalSquad: null, planSnapshot: {}, secondConfigUrl: null, mergedLinkToken: null }),
          update: async () => ({}),
        },
      } as never,
      {
        createUser: async (body: Row) => {
          description = body['description'];
          return { kind: 'ok', data: { response: { id: 77, username: 'ivan-part2', subscriptionUrl: 'https://sub.example.com/77', status: 'ACTIVE' } } };
        },
      } as never,
    );
    await service.sync('sub-1');
    assert.equal(description, `${SECOND_PROFILE_DESCRIPTION_PREFIX}ivan`);
    assert.equal(readSecondProfileMarker(description), 'ivan');
  });

  it('the description is read off a whole line, and only the sync\'s own', () => {
    assert.equal(readSecondProfileMarker('Rezeis: вторая часть ivan'), 'ivan');
    assert.equal(readSecondProfileMarker('note from the operator\r\nRezeis: вторая часть ivan\r\n'), 'ivan');
    assert.equal(readSecondProfileMarker('name: Rezeis: вторая часть ivan'), null);
    assert.equal(readSecondProfileMarker('Rezeis: вторая часть '), null);
    assert.equal(readSecondProfileMarker('name: Ivan\nreiwa_id: user-1'), null);
    assert.equal(readSecondProfileMarker(null), null);
  });

  it('a profile under any other name costs no question', () => {
    assert.equal(couldBeSecondProfile(secondProfileCandidateOf({ id: 5, username: 'rz_ivan_sub' })), false);
    assert.equal(couldBeSecondProfile(secondProfileCandidateOf({ id: 5, username: 'ivan-part2' })), true);
    // A damaged payload that names nobody is not ruled out.
    assert.equal(couldBeSecondProfile(secondProfileCandidateOf({ id: 5 })), true);
    // Nor is one whose description says so, whatever it is called.
    assert.equal(
      couldBeSecondProfile(secondProfileCandidateOf({ id: 5, username: 'renamed', description: 'Rezeis: вторая часть ivan' })),
      true,
    );
  });
});

describe('the automatic links that go by the reiwa_id line', () => {
  // The panel-link walk and the duplicate merge link a profile only when its
  // description PROVES the row's customer (`assertPanelProfileOwnership`), and
  // the description the sync writes names a profile, not a customer. So
  // neither can hand a second profile to a subscription as its own: this pins
  // that the two spellings never start to overlap.
  it('refuse the description the sync writes: it proves no owner', () => {
    const description = `${SECOND_PROFILE_DESCRIPTION_PREFIX}ivan`;
    assert.equal(readProfileOwnerMarker(description), null);
    assert.throws(
      () => assertPanelProfileOwnership('ivan-part2', description, 'user-1'),
      /has no 'reiwa_id: <id>' line naming its owner/,
    );
    // Even a first profile literally named `reiwa_id: user-1` does not forge it.
    assert.throws(() =>
      assertPanelProfileOwnership('x-part2', `${SECOND_PROFILE_DESCRIPTION_PREFIX}reiwa_id: user-1`, 'user-1'),
    );
  });
});

describe('may this be a second profile', () => {
  it('yes when a row records its id — a DELETED row included', () => {
    assert.equal(index([row()]).isSecondProfile(secondProfileCandidateOf(SECOND)), true);
    assert.equal(
      index([row({ status: SubscriptionStatus.DELETED })]).isSecondProfile(
        secondProfileCandidateOf({ ...SECOND, description: null }),
      ),
      true,
    );
  });

  it('yes on the description alone: a profile whose link was never written is still not a customer', () => {
    assert.equal(index([]).isSecondProfile(secondProfileCandidateOf(SECOND)), true);
  });

  it('no for a customer\'s own profile, whatever it is called', () => {
    const own = { uuid: '41', panelId: 41, username: 'ivan', description: 'name: Ivan\nreiwa_id: user-1', telegramId: 4242 };
    assert.equal(index([row()]).isSecondProfile(secondProfileCandidateOf(own)), false);
    // A third subscription under a `-` separator is named `…-2`: never the
    // second profile's name (`-part2`), and never taken for one.
    const third = { uuid: '90', username: 'rz-ivan-sub-2', description: 'reiwa_id: user-1\nsubscription_id: sub-3', telegramId: 4242 };
    assert.equal(index([row()]).isSecondProfile(secondProfileCandidateOf(third)), false);
  });
});

describe('which subscription a second profile is part of', () => {
  it('the one live row that records its id', () => {
    const owner = index([row()]).ownerOf(secondProfileCandidateOf(SECOND));
    assert.equal(owner?.subscriptionId, 'sub-1');
    assert.equal(owner?.userId, 'user-1');
    assert.equal(owner?.partLabel, 'Обход');
    assert.equal(owner === null ? null : firstProfilePanelId(owner), 41);
  });

  it('nobody when two live rows record it, or only a DELETED one', () => {
    assert.equal(index([row(), row({ id: 'sub-2', userId: 'user-2' })]).ownerOf(secondProfileCandidateOf(SECOND)), null);
    assert.equal(
      index([row({ status: SubscriptionStatus.DELETED })]).ownerOf(secondProfileCandidateOf(SECOND)),
      null,
    );
  });

  it('nobody for a recorded profile that carries a contact: it is somebody\'s own', () => {
    // The sync links a profile it finds under the name it wanted. A customer's
    // own profile under that name has their Telegram id on it, and nothing of
    // it may be counted for the subscription that recorded it.
    const recorded = index([row()]);
    assert.equal(recorded.ownerOf(secondProfileCandidateOf({ ...SECOND, telegramId: 4242 })), null);
    assert.equal(recorded.ownerOf(secondProfileCandidateOf({ ...SECOND, email: 'ivan@example.com' })), null);
    // …while it is still not imported, linked or judged as a free profile.
    assert.equal(recorded.isSecondProfile(secondProfileCandidateOf({ ...SECOND, telegramId: 4242 })), true);
  });

  it('a row that records it wins over what its description says', () => {
    // Recorded by a DELETED row and described as another live row's: the
    // record is the sync's own word, so it is nobody's rather than re-homed.
    const rows = [row({ status: SubscriptionStatus.DELETED }), row({ id: 'sub-2', secondRemnawaveId: null })];
    assert.equal(index(rows).ownerOf(secondProfileCandidateOf(SECOND)), null);
  });

  it('by the description when no row records it: one live subscription of two parts under that first name', () => {
    const unlinked = [row({ secondRemnawaveId: null })];
    assert.equal(index(unlinked).ownerOf(secondProfileCandidateOf(SECOND))?.subscriptionId, 'sub-1');
    // …whose link records a profile that is gone: still that subscription's.
    assert.equal(index([row({ secondRemnawaveId: '12' })]).ownerOf(secondProfileCandidateOf(SECOND))?.subscriptionId, 'sub-1');
  });

  it('never by the description when anything is off', () => {
    const unlinked = [row({ secondRemnawaveId: null })];
    const of = (overrides: Row) => index(unlinked).ownerOf(secondProfileCandidateOf({ ...SECOND, ...overrides }));
    // A contact: a second profile has none, so this is somebody's own profile.
    assert.equal(of({ telegramId: 4242 }), null);
    assert.equal(of({ email: 'ivan@example.com' }), null);
    // Not the name the sync derives from the first profile.
    assert.equal(of({ username: 'ivan-3' }), null);
    assert.equal(of({ username: 'petr-part2' }), null);
    // No description, or one naming a first profile no subscription holds.
    assert.equal(of({ description: null }), null);
    assert.equal(of({ description: 'Rezeis: вторая часть petr', username: 'petr-part2' }), null);
    // Two live subscriptions of two parts under one first name.
    const two = [row({ secondRemnawaveId: null }), row({ id: 'sub-2', secondRemnawaveId: null })];
    assert.equal(index(two).ownerOf(secondProfileCandidateOf(SECOND)), null);
    // A subscription of one part under that name is not an owner.
    const onePart = [row({ secondRemnawaveId: null, secondPart: null })];
    assert.equal(index(onePart).ownerOf(secondProfileCandidateOf(SECOND)), null);
  });

  it('a row with neither a part nor a profile is not indexed, and junk does not throw', () => {
    const built = index([row({ secondPart: null, secondRemnawaveId: null }), { id: 5 }, {}]);
    assert.equal(built.size, 0);
    assert.equal(built.isSecondProfile(secondProfileCandidateOf({ uuid: '77', username: 'ivan-part2' })), false);
  });

  it('the first profile is named by the decimal link, else by the number kept beside a 2.x uuid', () => {
    const owner = (overrides: Row) => index([row(overrides)]).ownerOf(secondProfileCandidateOf(SECOND));
    const legacy = owner({ remnawaveId: '330f2b38-9c41-4f0e-8a51-000000000000', remnawavePanelId: 12 });
    assert.equal(legacy === null ? null : firstProfilePanelId(legacy), 12);
    const unlinked = owner({ remnawaveId: null, remnawavePanelId: null });
    assert.equal(unlinked === null ? 'no owner' : firstProfilePanelId(unlinked), null);
  });
});

describe('the questions asked of the database', () => {
  function prisma(rows: readonly Row[]) {
    const queries: Array<Record<string, unknown>> = [];
    return {
      queries,
      client: {
        subscription: {
          findMany: async (args: Record<string, unknown>) => {
            queries.push(args);
            return rows;
          },
        },
      } as never,
    };
  }

  it('a whole walk reads every row with a part or a second profile, once', async () => {
    const { client, queries } = prisma([row()]);
    const built = await loadSecondProfileIndex(client);
    assert.equal(built.size, 1);
    assert.equal(built.linksIdentity('77'), true);
    assert.equal(queries.length, 1);
    const where = queries[0]['where'] as { OR: Array<Record<string, unknown>> };
    assert.deepEqual(where.OR[0], { secondRemnawaveId: { not: null } });
    assert.ok('secondPart' in where.OR[1]);
  });

  it('one profile under an ordinary name is answered without a query', async () => {
    const { client, queries } = prisma([row()]);
    const answer = await findSecondProfile(client, secondProfileCandidateOf({ id: 77, username: 'rz_ivan_sub', telegramId: 4242 }));
    assert.equal(answer, null);
    assert.deepEqual(queries, []);
  });

  it('one profile that could be a second one is asked by its id, in one bounded query', async () => {
    const { client, queries } = prisma([row()]);
    const answer = await findSecondProfile(client, secondProfileCandidateOf({ id: 77, username: 'ivan-part2' }));
    assert.equal(answer?.owner?.subscriptionId, 'sub-1');
    assert.equal(queries.length, 1);
    assert.deepEqual((queries[0]['where'] as { OR: unknown[] }).OR, [{ secondRemnawaveId: '77' }]);
    assert.equal(typeof queries[0]['take'], 'number');
  });

  it('a customer\'s own profile that merely ends in the suffix is not one', async () => {
    const { client } = prisma([]);
    assert.equal(await findSecondProfile(client, secondProfileCandidateOf({ id: 90, username: 'rz-ivan-sub-2', telegramId: 4242 })), null);
  });

  it('a second profile nobody can be given to is still one', async () => {
    const { client } = prisma([row({ status: SubscriptionStatus.DELETED })]);
    assert.deepEqual(await findSecondProfile(client, secondProfileCandidateOf(SECOND)), { owner: null });
  });

  it('a payload with neither an id nor the description asks nothing', async () => {
    const { client, queries } = prisma([row()]);
    assert.equal(await findSecondProfile(client, secondProfileCandidateOf({ username: 'ivan-part2' })), null);
    assert.deepEqual(queries, []);
  });
});
