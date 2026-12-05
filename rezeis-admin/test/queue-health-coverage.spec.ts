import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

import { HEALTH_PROBED_QUEUE_NAMES } from '../src/common/queue/queue-health.constants';

const SOURCE_ROOT = path.join(__dirname, '..', 'src');

describe('health probe queue coverage', () => {
  it('names every queue a @Processor consumes', () => {
    const processorFiles = sourceFiles(SOURCE_ROOT).filter((file) => file.endsWith('.processor.ts'));
    const identifiers = new Set<string>();
    for (const file of processorFiles) {
      const text = readFileSync(file, 'utf8');
      const match = /@Processor\(\s*([A-Z0-9_]+)/u.exec(text);
      assert.ok(match, `no @Processor(<CONST>) in ${file}`);
      identifiers.add(match[1]);
    }

    const known = new Set(HEALTH_PROBED_QUEUE_NAMES);
    const uncovered: string[] = [];
    for (const identifier of identifiers) {
      const value = queueNameValue(identifier);
      if (value === null) {
        uncovered.push(`${identifier} (constant not found)`);
        continue;
      }
      if (!known.has(value)) uncovered.push(`${identifier} = ${value}`);
    }

    assert.deepEqual(uncovered, [], 'a processor queue missing from HEALTH_PROBED_QUEUE_NAMES is invisible to /api/health');
  });
});

/** Resolve `export const IDENT = 'literal'` anywhere under `src`. */
function queueNameValue(identifier: string): string | null {
  const pattern = new RegExp(`export const ${identifier}\\s*=\\s*'([^']+)'`, 'u');
  for (const file of sourceFiles(SOURCE_ROOT)) {
    const match = pattern.exec(readFileSync(file, 'utf8'));
    if (match) return match[1];
  }
  return null;
}

function sourceFiles(directory: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) result.push(...sourceFiles(full));
    else result.push(full);
  }
  return result;
}
