import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { validateEnvironment } from '../src/common/config/env.schema';
import {
  _resetProcessRoleCacheForTests,
  assertValidProcessRole,
  getProcessRole,
  processorWorkerRoleOptions,
  shouldRunProcessors,
} from '../src/common/runtime/process-role.util';

const savedRole = process.env.RUID_PROCESS_ROLE;

beforeEach(() => {
  delete process.env.RUID_PROCESS_ROLE;
  _resetProcessRoleCacheForTests();
});

afterEach(() => {
  if (savedRole === undefined) delete process.env.RUID_PROCESS_ROLE;
  else process.env.RUID_PROCESS_ROLE = savedRole;
  _resetProcessRoleCacheForTests();
});

describe('assertValidProcessRole', () => {
  it('accepts the documented roles and an unset value', () => {
    for (const role of [undefined, '', '  ', 'api', 'worker', 'all', ' API ']) {
      assert.doesNotThrow(() => assertValidProcessRole(role));
    }
  });

  it('refuses a misspelt role instead of silently falling back to all', () => {
    assert.throws(() => assertValidProcessRole('wroker'), /Unknown RUID_PROCESS_ROLE "wroker"/u);
  });
});

describe('processor role gate', () => {
  it('keeps the API container from consuming jobs', () => {
    process.env.RUID_PROCESS_ROLE = 'api';
    _resetProcessRoleCacheForTests();

    assert.equal(getProcessRole(), 'api');
    assert.equal(shouldRunProcessors(), false);
    assert.deepEqual(processorWorkerRoleOptions(), { autorun: false });
  });

  it('consumes in the worker and single-container roles', () => {
    for (const role of ['worker', 'all'] as const) {
      process.env.RUID_PROCESS_ROLE = role;
      _resetProcessRoleCacheForTests();
      assert.equal(shouldRunProcessors(), true, role);
      assert.deepEqual(processorWorkerRoleOptions(), { autorun: true }, role);
    }
  });
});

describe('RUID_PROCESS_ROLE environment validation', () => {
  it('accepts the three roles', () => {
    for (const role of ['api', 'worker', 'all'] as const) {
      const env = validateEnvironment({ ...requiredEnv(), RUID_PROCESS_ROLE: role });
      assert.equal(env.RUID_PROCESS_ROLE, role);
    }
  });

  it('rejects a typo at boot instead of running everything in both containers', () => {
    assert.throws(() =>
      validateEnvironment({ ...requiredEnv(), RUID_PROCESS_ROLE: 'wroker' }),
    );
  });
});

/**
 * The decorator options are the only per-processor switch BullMQ offers, and a
 * new `@Processor` that forgets them reintroduces the second consumer this
 * change removed. Scanned from source because decorator metadata needs a boot.
 */
describe('every BullMQ processor carries the role gate', () => {
  it('has processorWorkerRoleOptions() in each @Processor decorator', () => {
    const root = path.join(__dirname, '..', 'src');
    const files = sourceFiles(root).filter((file) => file.endsWith('.processor.ts'));
    assert.ok(files.length >= 16, `expected 16 processors, found ${files.length}`);
    const missing = files.filter((file) => {
      const text = readFileSync(file, 'utf8');
      return !text.includes('@Processor(') || !text.includes('processorWorkerRoleOptions()');
    });
    assert.deepEqual(missing, [], 'a processor without the role gate runs jobs in the API container');
  });
});

function sourceFiles(directory: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) result.push(...sourceFiles(full));
    else result.push(full);
  }
  return result;
}

function requiredEnv(): Record<string, string> {
  return {
    DATABASE_PASSWORD: 'database-password',
    REZEIS_CRYPT_KEY: 'crypt-key-that-is-long-enough-for-the-schema!!',
  };
}
