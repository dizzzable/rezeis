import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BlockedIdentityKind } from '@prisma/client';

import {
  parseRemoteBlocklist,
  REMOTE_BLOCKLIST_MAX_ENTRIES,
} from '../src/modules/blocked-identities/services/remote-blocklist.client';

/**
 * The upstream list, as it arrives.
 *
 * The format is published, not negotiated, so the parser has to survive what
 * is actually there: a file that opens with a comment explaining its own
 * ordering, a CSV with a column header, reasons that contain a hash, the same
 * value twice, and a line that is neither.
 */
describe('parsing the remote blocklist', () => {
  it('reads a value and the reason after the hash', () => {
    const parsed = parseRemoteBlocklist('2593769 # Шаринг подписки');
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0]?.kind, BlockedIdentityKind.TELEGRAM_ID);
    assert.equal(parsed.entries[0]?.value, '2593769');
    assert.equal(parsed.entries[0]?.reason, 'Шаринг подписки');
  });

  it('skips the header comment the file opens with', () => {
    // The upstream file's first line is a comment explaining that Telegram ids
    // come first and e-mails after. Read as a value it would be a garbage
    // entry on a list of fifteen thousand.
    const parsed = parseRemoteBlocklist(
      '# СНАЧАЛА TELEGRAM ID ПО ВОЗРАСТАНИЮ, ЗАТЕМ EMAIL ПО АЛФАВИТУ\n2593769 # Шаринг',
    );
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0]?.value, '2593769');
  });

  it('skips the CSV column header', () => {
    const parsed = parseRemoteBlocklist('entry\n2593769\n13289882');
    assert.equal(parsed.entries.length, 2);
    assert.deepStrictEqual(
      parsed.entries.map((entry) => entry.value),
      ['2593769', '13289882'],
    );
    // The CSV carries no reason, and none is invented.
    assert.equal(parsed.entries[0]?.reason, null);
  });

  it('tells a Telegram id from an e-mail', () => {
    const parsed = parseRemoteBlocklist('2593769\nabuser@example.com');
    assert.equal(parsed.entries[0]?.kind, BlockedIdentityKind.TELEGRAM_ID);
    assert.equal(parsed.entries[1]?.kind, BlockedIdentityKind.EMAIL);
    assert.equal(parsed.entries[1]?.value, 'abuser@example.com');
  });

  it('refuses a value that is neither an id nor an e-mail', () => {
    // A username, a url, a log line: the blocklist stores identities a person
    // types at sign-up, and a value of another shape matches nobody.
    const parsed = parseRemoteBlocklist('@durov\nhttps://example.com/x');
    assert.equal(parsed.entries.length, 0);
    assert.deepStrictEqual(
      parsed.rejected.map((entry) => entry.reason),
      ['UNRECOGNISED', 'UNRECOGNISED'],
    );
  });

  it('keeps a reason that itself contains a hash', () => {
    const parsed = parseRemoteBlocklist('2593769 # составлены в группе по сливам # чат');
    assert.equal(parsed.entries[0]?.reason, 'составлены в группе по сливам # чат');
  });

  it('collapses a value the list names twice', () => {
    const parsed = parseRemoteBlocklist('2593769\n2593769 # a second reason');
    assert.equal(parsed.entries.length, 1);
  });

  it('refuses a list longer than the cap', () => {
    const lines = Array.from({ length: REMOTE_BLOCKLIST_MAX_ENTRIES + 1 }, (_, i) => String(i + 1));
    assert.throws(() => parseRemoteBlocklist(lines.join('\n')), /more than/);
  });
});
