/**
 * `parseMode: MARKDOWN` was a promise the bot did not keep (completeness
 * `cabinet-bot` B2).
 *
 * reiwa's `dynamic-screen.ts` read only `parseMode === 'html'`; every other
 * value — markdown included — went through the entity renderer as plain text.
 * The panel's editor never offered Markdown (`PARSE_MODES` is HTML/PLAIN), yet
 * the storage enum, the DTO and the payload type all still carried it.
 *
 * The value is gone from the Prisma enum (migration recreated the type), the
 * payload type, the editor type and reiwa's screen type. This spec pins the
 * three places a re-introduction would start from, and that the migration
 * rewrites existing MARKDOWN rows to PLAIN before dropping the value — a cast
 * that met a MARKDOWN row would fail.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const REPO = join(__dirname, '..');
const SCHEMA = join(REPO, 'prisma', 'schema.prisma');
const MIGRATION = join(
  REPO,
  'prisma',
  'migrations',
  '20261206010000_bot_flow_parse_mode_plain',
  'migration.sql',
);
const REIWA_SCREEN_TYPES = join(
  REPO,
  '..',
  '..',
  'reiwa',
  'src',
  'infrastructure',
  'bot-config',
  'types.ts',
);

describe('BotFlowParseMode — the bot renders HTML and plain text only', () => {
  it('holds HTML and PLAIN in the Prisma enum, and no MARKDOWN', () => {
    const source = readFileSync(SCHEMA, 'utf8');
    const block = /enum BotFlowParseMode \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
    const values = block
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('//'));
    assert.deepEqual(values, ['HTML', 'PLAIN']);
  });

  it('rewrites stored MARKDOWN rows to PLAIN before it recreates the type', () => {
    assert.equal(existsSync(MIGRATION), true, 'the enum-drop migration is missing');
    const sql = readFileSync(MIGRATION, 'utf8');
    const rewrite = sql.indexOf(`SET "parse_mode" = 'PLAIN' WHERE "parse_mode" = 'MARKDOWN'`);
    const recreate = sql.indexOf('CREATE TYPE "BotFlowParseMode"');
    assert.notEqual(rewrite, -1, 'no row rewrite: the cast would fail on a MARKDOWN row');
    assert.notEqual(recreate, -1, 'the enum is not recreated');
    assert.ok(rewrite < recreate, 'rows must be rewritten before the type is recreated');
  });

  it(
    'no longer offers markdown as a screen text mode in reiwa’s screen type',
    { skip: !existsSync(REIWA_SCREEN_TYPES) },
    () => {
      const source = readFileSync(REIWA_SCREEN_TYPES, 'utf8');
      assert.equal(source.includes(`parseMode: 'html' | 'plain'`), true);
      assert.equal(source.includes(`parseMode: 'html' | 'markdown' | 'plain'`), false);
    },
  );
});
