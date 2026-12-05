import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

const COMPOSE = path.join(__dirname, '..', 'docker-compose.yml');

describe('production compose stop grace period', () => {
  it('gives both panel services 60s to finish an in-flight pg_dump/psql', () => {
    const text = readFileSync(COMPOSE, 'utf8');

    for (const service of ['rezeis', 'rezeis-worker']) {
      const block = serviceBlock(text, service);
      assert.match(
        block,
        /^\s{4}stop_grace_period:\s*60s\s*$/mu,
        `${service} has no stop_grace_period: 60s — Docker's 10 s default reaches SIGKILL ` +
          'in the middle of a dump',
      );
    }
  });
});

/** The YAML lines of one top-level service, by its two-space key. */
function serviceBlock(text: string, service: string): string {
  const lines = text.split(/\r?\n/u);
  const header = new RegExp(`^ {2}${service}:\\s*$`, 'u');
  const start = lines.findIndex((line) => header.test(line));
  assert.notEqual(start, -1, `service ${service} not found`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/u.test(lines[index] ?? '')) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}
