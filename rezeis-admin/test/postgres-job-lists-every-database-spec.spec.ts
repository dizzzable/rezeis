import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { load } from 'js-yaml';

/**
 * EVERY SPEC THAT NEEDS A REAL DATABASE IS NAMED IN THE JOB THAT HAS ONE.
 *
 * A spec that reads `TEST_DATABASE_URL` swaps its suite for `describe.skip`
 * when the variable is absent. That is the right thing to do — the default
 * `npm test` run has no PostgreSQL — but it means such a file reports SUCCESS
 * in the ordinary run while asserting nothing, and it is the CI job
 * `postgres-concurrency-shard` that actually exercises it. That job takes an
 * EXPLICIT LIST of filenames.
 *
 * So a spec left off the list runs nowhere: skipped in `backend-tests`, never
 * invoked in `postgres-concurrency-shard`, green in both. The job's own comment says
 * exactly this and the list still drifted —
 * `subscription-device-limit-reduction.spec.ts` sat outside it, and the
 * property it proves (a database trigger's behaviour under a real engine, which
 * no unit test can reach) was unguarded from the day it was written.
 *
 * Handwritten lists do not stay in step with a directory. This is the step.
 */

const TEST_DIR = __dirname;
const WORKFLOW = readFileSync(join(TEST_DIR, '..', '..', '.github', 'workflows', 'ci.yml'), 'utf8');

// Parse the effective YAML. A filename in another job, a comment or a step
// that only prints the test list does not put that file on Node's command line.
interface Job {
  name: string;
  strategy?: { matrix: Record<string, unknown>; 'fail-fast'?: boolean };
  services?: { postgres?: { image: string } };
  env?: { TEST_DATABASE_URL?: string; DATABASE_URL?: string };
  steps: { run?: string }[];
  needs?: string;
  if?: string;
}

const { jobs } = load(WORKFLOW) as { jobs: Record<string, Job> };
const database = jobs['postgres-concurrency-shard'];
const commands = database.steps.map(({ run }) => run ?? '');
const testCommands = commands.filter((command) => command.startsWith('node --require ts-node/register/transpile-only --test '));

/**
 * Specs whose suite is swapped for `describe.skip` without a live database.
 *
 * The test is the READ — `process.env.TEST_DATABASE_URL` — not a mention of
 * the name, which would sweep up any spec that merely explains itself in a
 * comment and demand it be added to a job it has no use for. This file is
 * excluded by name for the same reason: it talks about the variable at length
 * and needs no database of its own.
 */
const SELF = 'postgres-job-lists-every-database-spec.spec.ts';

const NEEDS_DATABASE = readdirSync(TEST_DIR)
  .filter((name) => name.endsWith('.spec.ts') && name !== SELF)
  .filter((name) =>
    readFileSync(join(TEST_DIR, name), 'utf8').includes('process.env.TEST_DATABASE_URL'),
  );

describe('the CI job that has a PostgreSQL', () => {
  it('uses two independent databases with migrations and a PostgreSQL URL for each test process', () => {
    assert.deepEqual(database.strategy?.matrix, { shard: [1, 2] });
    assert.equal(database.strategy?.['fail-fast'], false);
    assert.equal(database.services?.postgres?.image, 'postgres:17-alpine');
    assert.ok(database.env?.TEST_DATABASE_URL);
    assert.equal(database.env.TEST_DATABASE_URL, database.env.DATABASE_URL);
    const migration = commands.indexOf('npx prisma migrate deploy');
    assert.ok(migration >= 0 && migration < commands.indexOf(testCommands[0]));
  });

  it('passes every database spec exactly once to the same serial runner for both shards', () => {
    assert.equal(testCommands.length, 1);
    const prefix = 'node --require ts-node/register/transpile-only --test --test-concurrency=1 ' +
      '--test-shard=${{ matrix.shard }}/${{ strategy.job-total }} ';
    assert.ok(testCommands[0].startsWith(prefix));
    const listed = testCommands[0].slice(prefix.length).trim().split(/\s+/);
    const expected = NEEDS_DATABASE.map((name) => 'test/' + name);
    assert.ok(expected.length >= 10, 'database spec detection unexpectedly found too few files');
    assert.deepEqual(listed.sort(), expected.sort(), 'missing, repeated, stale or unexpected database spec');
  });

  it('requires a successful matrix under the existing PostgreSQL concurrency check name', () => {
    const gate = jobs['postgres-concurrency'];
    assert.equal(gate.name, 'PostgreSQL concurrency');
    assert.equal(gate.needs, 'postgres-concurrency-shard');
    assert.equal(gate.if, 'always()');
    assert.equal(gate.steps[0].run, 'test "${{ needs.postgres-concurrency-shard.result }}" = success');
  });

  it('still recognises this very file as needing no database', () => {
    assert.ok(readdirSync(TEST_DIR).includes(SELF), 'the self-exclusion names a file that is gone');
  });
});
