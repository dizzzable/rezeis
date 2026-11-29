import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

/**
 * `20261123130000_second_part_add_ons` runs on live databases beside a panel
 * of the previous version, so it only adds — and the second part of every
 * subscription already issued must keep the limit its plan gave it.
 */
const migrationName = '20261123130000_second_part_add_ons';
const sql = readFileSync(join(process.cwd(), 'prisma', 'migrations', migrationName, 'migration.sql'), 'utf8');
const schema = readFileSync(join(process.cwd(), 'prisma', 'schema.prisma'), 'utf8');
const statements = sql
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n');

describe('second part add-ons migration', () => {
  it('adds every column only if it is missing, and drops or alters nothing', () => {
    const adds = statements.match(/ADD COLUMN[^;]*;/g) ?? [];
    assert.equal(adds.length, 5);
    for (const add of adds) assert.match(add, /ADD COLUMN IF NOT EXISTS/);
    assert.doesNotMatch(statements, /\bDROP\b|ALTER COLUMN|RENAME/);
  });

  it('gives every second part already issued the limit its plan issued, and only a whole positive one', () => {
    assert.match(statements, /SET "second_traffic_limit" = \("second_part"->>'trafficLimit'\)::integer/);
    assert.match(statements, /"second_traffic_limit" IS NULL/);
    assert.match(statements, /jsonb_typeof\("second_part"->'trafficLimit'\) = 'number'/);
    assert.match(statements, /\("second_part"->>'trafficLimit'\) ~ '\^\[1-9\]\[0-9\]\{0,8\}\$'/);
  });

  it('adds exactly the columns the schema maps', () => {
    for (const column of [
      'second_traffic_limit',
      'second_remnawave_profile_created_at',
      'active_second_traffic_contribution_bytes',
      'desired_second_traffic_limit_bytes',
    ]) {
      assert.ok(statements.includes(`ADD COLUMN IF NOT EXISTS "${column}"`), `the migration adds ${column}`);
      assert.ok(schema.includes(`@map("${column}")`), `the schema maps ${column}`);
    }
    assert.match(statements, /ALTER TABLE "subscription_traffic_resets" ADD COLUMN IF NOT EXISTS "part" TEXT;/);
    assert.ok(/part\s+String\?\s+@map\("part"\)/.test(schema), 'the schema maps subscription_traffic_resets.part');
    // A projection row written by the previous version has no second part's share.
    assert.match(statements, /"active_second_traffic_contribution_bytes" BIGINT NOT NULL DEFAULT 0/);
  });
});
