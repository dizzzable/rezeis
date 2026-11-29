import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readConnection } from '../src/modules/connect-signal/controllers/internal-subscription-connection.controller';

/**
 * The guided walk's live read: "is this profile online right now".
 *
 * `unknown` must stay distinct from every answer that says something about
 * the profile — the walk shows the customer a manual «Всё работает» on it, and
 * reading an outage as "not connected" would keep a working VPN waiting.
 */
const NOW = new Date('2026-10-16T12:00:00.000Z');
const IDENTITY = { remnawaveId: 'uuid-1', panelId: null, panelUsername: null };

function panel(answer: unknown) {
  return { getPanelUserUsage: () => Promise.resolve(answer as never) };
}

describe('readConnection', () => {
  it('passes Remnawave’s instants through, stamped with this panel’s clock', async () => {
    const view = await readConnection(
      panel({
        userTraffic: {
          usedTrafficBytes: 10,
          lifetimeUsedTrafficBytes: 10,
          onlineAt: '2026-10-16T11:59:40.000Z',
          firstConnectedAt: '2026-01-01T00:00:00.000Z',
        },
      }),
      IDENTITY,
      NOW,
    );
    assert.deepEqual(view, {
      state: 'known',
      onlineAt: '2026-10-16T11:59:40.000Z',
      firstConnectedAt: '2026-01-01T00:00:00.000Z',
      checkedAt: NOW.toISOString(),
    });
  });

  it('says a never-connected profile is known and offline, not unknown', async () => {
    const view = await readConnection(
      panel({ userTraffic: { usedTrafficBytes: 0, lifetimeUsedTrafficBytes: 0, onlineAt: null, firstConnectedAt: null } }),
      IDENTITY,
      NOW,
    );
    assert.equal(view.state, 'known');
    assert.equal(view.onlineAt, null);
  });

  it('answers unknown for an outage, a block it could not read, and a subscription without a profile', async () => {
    assert.equal((await readConnection(panel(null), IDENTITY, NOW)).state, 'unknown');
    assert.equal((await readConnection(panel({ userTraffic: null }), IDENTITY, NOW)).state, 'unknown');
    let asked = false;
    const view = await readConnection(
      { getPanelUserUsage: () => { asked = true; return Promise.resolve(null); } },
      null,
      NOW,
    );
    assert.equal(view.state, 'unknown');
    assert.equal(asked, false, 'no profile, no request');
  });
});

describe('readConnection for a subscription of two parts', () => {
  // The merged link puts both parts in one app: the server the customer picked
  // may be the second part's, and then only the second profile comes online.
  const block = (onlineAt: string | null, firstConnectedAt: string | null) => ({
    userTraffic: { usedTrafficBytes: 1, lifetimeUsedTrafficBytes: 1, onlineAt, firstConnectedAt },
  });
  /** A panel that answers per profile: the first is `uuid-1`, the second `777`. */
  function panelOf(first: unknown, second: unknown) {
    const asked: string[] = [];
    return {
      asked,
      getPanelUserUsage: (ref: unknown) => {
        const id = (ref as { remnawaveId: string }).remnawaveId;
        asked.push(id);
        return Promise.resolve((id === '777' ? second : first) as never);
      },
    };
  }

  it('is online when only the second profile is: the later onlineAt, the earlier first connection', async () => {
    const panel = panelOf(
      block(null, '2026-03-01T00:00:00.000Z'),
      block('2026-10-16T11:59:50.000Z', '2026-02-01T00:00:00.000Z'),
    );

    const view = await readConnection(panel, IDENTITY, NOW, '777');

    assert.deepEqual(panel.asked.sort(), ['777', 'uuid-1']);
    assert.deepEqual(view, {
      state: 'known',
      onlineAt: '2026-10-16T11:59:50.000Z',
      firstConnectedAt: '2026-02-01T00:00:00.000Z',
      checkedAt: NOW.toISOString(),
    });
  });

  it('takes the later of two onlineAt', async () => {
    const view = await readConnection(
      panelOf(block('2026-10-16T11:59:55.000Z', null), block('2026-10-16T11:00:00.000Z', null)),
      IDENTITY,
      NOW,
      '777',
    );
    assert.equal(view.onlineAt, '2026-10-16T11:59:55.000Z');
  });

  it('is known and offline only when BOTH profiles answered and neither is online', async () => {
    const both = await readConnection(panelOf(block(null, null), block(null, null)), IDENTITY, NOW, '777');
    assert.equal(both.state, 'known');
    assert.equal(both.onlineAt, null);

    // One profile that could not be read may be the one the customer is on.
    assert.equal((await readConnection(panelOf(block(null, null), null), IDENTITY, NOW, '777')).state, 'unknown');
    assert.equal((await readConnection(panelOf(null, block(null, null)), IDENTITY, NOW, '777')).state, 'unknown');
  });

  it('a connection one profile reports is a fact, whatever the other read came to', async () => {
    const view = await readConnection(panelOf(null, block('2026-10-16T11:59:50.000Z', null)), IDENTITY, NOW, '777');
    assert.equal(view.state, 'known');
    assert.equal(view.onlineAt, '2026-10-16T11:59:50.000Z');
  });

  it('a subscription of one part makes one read and answers as it always did', async () => {
    const panel = panelOf(block('2026-10-16T11:59:40.000Z', '2026-01-01T00:00:00.000Z'), null);

    const view = await readConnection(panel, IDENTITY, NOW, null);

    assert.deepEqual(panel.asked, ['uuid-1']);
    assert.equal(view.onlineAt, '2026-10-16T11:59:40.000Z');
  });
});
