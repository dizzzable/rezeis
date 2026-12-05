/**
 * `access_mode.purchase_blocked` was seeded, shipped in reiwa's packs, and
 * sent by nobody.
 *
 * Purchases are refused by the panel's `AccessModeGuard` on the purchase
 * route; the bot has no purchase flow that could meet the refusal, so the text
 * was an orphan an operator could edit and never see. Removed from the seed and
 * from both packs (completeness `cabinet-bot` A2). This spec keeps it removed:
 * a re-added seed would put the row back in every install on the next boot, and
 * a re-added pack key would put back the translation of a text nobody sends.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { DEFAULT_TEXT_KEYS } from '../src/modules/bot-config/services/internal-bot-config.service';

const ORPHAN_KEY = 'access_mode.purchase_blocked';
/** The sibling checkout, as the bot-flow parity specs read it. */
const REIWA_ROOT = join(__dirname, '..', '..', '..', 'reiwa');
const REIWA_PACKS = ['ru.pack.ts', 'en.pack.ts'].map((name) =>
  join(REIWA_ROOT, 'src', 'infrastructure', 'i18n', 'packs', name),
);
const hasSibling = existsSync(REIWA_ROOT);

describe('orphan bot text access_mode.purchase_blocked', () => {
  it('is not in the seeded default texts', () => {
    assert.equal(DEFAULT_TEXT_KEYS.has(ORPHAN_KEY), false);
    // The neighbouring texts it was seeded beside are still there — this is
    // about the one key, not about a seed that failed to load.
    assert.equal(DEFAULT_TEXT_KEYS.has('access_mode.restricted'), true);
    assert.equal(DEFAULT_TEXT_KEYS.has('access_mode.reg_blocked_new'), true);
  });

  it('is not in reiwa’s language packs', { skip: !hasSibling }, () => {
    for (const pack of REIWA_PACKS) {
      assert.equal(existsSync(pack), true, `moved in reiwa: ${pack}`);
      const source = readFileSync(pack, 'utf8');
      assert.equal(source.includes(ORPHAN_KEY), false, `${pack} still carries ${ORPHAN_KEY}`);
    }
  });
});
