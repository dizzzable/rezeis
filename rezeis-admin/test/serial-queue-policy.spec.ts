import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

import { SerialQueuePolicyService } from '../src/common/queue/serial-queue-policy.service';

/**
 * A7 — the serial-queue policy the codebase declared and never applied.
 *
 * `bullmq-global-concurrency.ts` contained the only `setGlobalConcurrency` call
 * in the repository and nothing imported it; `worker-concurrency.ts` exported a
 * constant nothing read. The processors that must never run twice at once
 * (`backup`, `imports`) declared `concurrency: 1`, which is serial per WORKER —
 * a second replica could still start a second dump or a second bulk import
 * against the same tables. The policy now runs at boot, in Redis.
 */
describe('SerialQueuePolicyService', () => {
  it('applies global concurrency 1 to the backup and import queues', async () => {
    const calls: Array<{ queue: string; concurrency: number }> = [];
    const service = new SerialQueuePolicyService(
      fakeQueue('backup', calls),
      fakeQueue('imports', calls),
    );

    await service.onModuleInit();

    assert.deepEqual(calls, [
      { queue: 'backup', concurrency: 1 },
      { queue: 'imports', concurrency: 1 },
    ]);
  });

  it('keeps applying the policy to the next queue when one Redis call fails', async () => {
    const calls: Array<{ queue: string; concurrency: number }> = [];
    const broken = {
      name: 'backup',
      setGlobalConcurrency: async (): Promise<number> => {
        throw new Error('Redis is unreachable');
      },
    };
    const service = new SerialQueuePolicyService(broken as never, fakeQueue('imports', calls));

    // A Redis that cannot answer must not stop the container from booting.
    await service.onModuleInit();

    assert.deepEqual(calls, [{ queue: 'imports', concurrency: 1 }]);
  });

  it('is registered, or the policy would never run', () => {
    const moduleSource = readFileSync(
      path.join(__dirname, '..', 'src', 'common', 'queue', 'queue.module.ts'),
      'utf8',
    );
    assert.match(moduleSource, /SerialQueuePolicyService/u);
    assert.match(moduleSource, /providers:\s*\[[^\]]*SerialQueuePolicyService/u);
  });
});

type PolicyQueue = ConstructorParameters<typeof SerialQueuePolicyService>[0];

function fakeQueue(
  name: string,
  calls: Array<{ queue: string; concurrency: number }>,
): PolicyQueue {
  // The service only ever calls `setGlobalConcurrency`; the rest of BullMQ's
  // `Queue` is not touched here, so the stub is cast rather than built.
  return {
    name,
    setGlobalConcurrency: async (concurrency: number) => {
      calls.push({ queue: name, concurrency });
      return concurrency;
    },
  } as unknown as PolicyQueue;
}
