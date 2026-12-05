import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

const COMPOSE = path.join(__dirname, '..', 'docker-compose.yml');

/**
 * C1 — the panel's own healthcheck asked the wrong question.
 *
 * `/api/health` answers 200 while `degraded` (queues or disk down) and 503 only
 * on a dead database/Redis, so a container with an unreachable Redis reported
 * healthy to Docker and to `depends_on`. The cabinet has used `/ready` for the
 * same purpose all along (`reiwa/docker-compose.yml`), and this panel already
 * serves `/api/health/ready` — nothing pointed Docker at it.
 *
 * D1 — the rollback tag.
 *
 * The image tag was `:latest` in two services, so rolling back meant editing
 * the compose file in two places and hoping both were edited, and the README
 * advised pinning a version that the file itself did not allow setting. One
 * variable now covers both services and the runbook lives in the README.
 */
describe('production compose: readiness probe and rollback tag', () => {
  it('asks /api/health/ready for the panel container', () => {
    const text = readFileSync(COMPOSE, 'utf8');
    const block = serviceBlock(text, 'rezeis');
    const testLine = block
      .split(/\r?\n/u)
      .find((line) => /^\s+test:\s*\[/u.test(line));
    assert.ok(testLine, 'the panel healthcheck has no test line');
    assert.match(testLine, /\/api\/health\/ready/u);
    assert.doesNotMatch(testLine, /\/api\/health(?:["'\s]|$)/u, 'the probe still hits /api/health');
  });

  it('lets the operator pin one tag for both panel containers', () => {
    const text = readFileSync(COMPOSE, 'utf8');
    for (const service of ['rezeis', 'rezeis-worker']) {
      const block = serviceBlock(text, service);
      const imageLine = block
        .split(/\r?\n/u)
        .find((line) => /^\s+image:/u.test(line));
      assert.ok(imageLine, `${service} has no image line`);
      assert.match(
        imageLine,
        /ghcr\.io\/dizzzable\/rezeis:\$\{REZEIS_IMAGE_TAG:-latest\}/u,
        `${service} cannot be rolled back without editing the file`,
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
