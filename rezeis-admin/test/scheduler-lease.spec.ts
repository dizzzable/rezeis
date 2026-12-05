import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import {
  SCHEDULER_LEASE_KEY,
  WorkerHeartbeatService,
} from '../src/common/runtime/worker-heartbeat.service';
import {
  _resetProcessRoleCacheForTests,
  isSchedulerLeaseLost,
  shouldRunSchedules,
} from '../src/common/runtime/process-role.util';
import type { RawCacheService } from '../src/common/cache/raw-cache.service';

const savedRole = process.env.RUID_PROCESS_ROLE;

beforeEach(() => {
  process.env.RUID_PROCESS_ROLE = 'worker';
  _resetProcessRoleCacheForTests();
});

after(() => {
  if (savedRole === undefined) delete process.env.RUID_PROCESS_ROLE;
  else process.env.RUID_PROCESS_ROLE = savedRole;
  _resetProcessRoleCacheForTests();
});

describe('single-scheduler lease', () => {
  it('claims the lease when nobody holds it and keeps schedules on', async () => {
    const cache = new FakeCache();
    const service = createService(cache);

    await service.beat();

    assert.equal(isSchedulerLeaseLost(), false);
    assert.equal(shouldRunSchedules(), true);
    const payload = JSON.parse(cache.store.get(SCHEDULER_LEASE_KEY) ?? '{}') as { pid?: number };
    assert.equal(payload.pid, process.pid);
  });

  it('stops running schedules when another process holds the lease', async () => {
    const cache = new FakeCache();
    cache.store.set(SCHEDULER_LEASE_KEY, JSON.stringify({ pid: 999_999, at: Date.now() }));
    const service = createService(cache);

    await service.beat();

    assert.equal(isSchedulerLeaseLost(), true);
    assert.equal(
      shouldRunSchedules(),
      false,
      'two schedulers would double every dump, audit row and expiry pass',
    );
    // The other process's key is NOT overwritten.
    assert.equal(
      (JSON.parse(cache.store.get(SCHEDULER_LEASE_KEY) ?? '{}') as { pid?: number }).pid,
      999_999,
    );
  });

  it('takes over once the previous holder stops refreshing the lease', async () => {
    const cache = new FakeCache();
    cache.store.set(SCHEDULER_LEASE_KEY, JSON.stringify({ pid: 999_999, at: Date.now() }));
    const service = createService(cache);
    await service.beat();
    assert.equal(shouldRunSchedules(), false);

    // The lease expired (the other process died), so the key is gone.
    cache.store.delete(SCHEDULER_LEASE_KEY);
    await service.beat();

    assert.equal(isSchedulerLeaseLost(), false);
    assert.equal(shouldRunSchedules(), true);
  });

  it('leaves schedules running when the cache itself is unavailable', async () => {
    const cache = new FakeCache();
    cache.unavailable = true;
    const service = createService(cache);

    await service.beat();

    assert.equal(
      shouldRunSchedules(),
      true,
      'a worker that boots before Redis must not lose its schedules to a lease it could not attempt',
    );
  });

  it('releases the lease it owns on shutdown, but never somebody else’s', async () => {
    const cache = new FakeCache();
    const owner = createService(cache);
    await owner.beat();
    assert.equal(cache.store.has(SCHEDULER_LEASE_KEY), true);

    owner.onModuleDestroy();
    assert.equal(cache.store.has(SCHEDULER_LEASE_KEY), false);

    cache.store.set(SCHEDULER_LEASE_KEY, JSON.stringify({ pid: 999_999, at: Date.now() }));
    const second = createService(cache);
    await second.beat();
    second.onModuleDestroy();
    assert.equal(
      cache.store.has(SCHEDULER_LEASE_KEY),
      true,
      'a process that lost the lease deleted the winner’s key on shutdown',
    );
  });
});

/** In-memory stand-in for the two commands the lease uses. */
class FakeCache {
  public readonly store = new Map<string, string>();
  public unavailable = false;

  public async setIfAbsent(
    key: string,
    value: unknown,
  ): Promise<'set' | 'exists' | 'unavailable'> {
    if (this.unavailable) return 'unavailable';
    if (this.store.has(key)) return 'exists';
    this.store.set(key, JSON.stringify(value));
    return 'set';
  }

  public async get<T>(key: string): Promise<T | null> {
    const raw = this.store.get(key);
    return raw === undefined ? null : (JSON.parse(raw) as T);
  }

  public async set(key: string, value: unknown): Promise<void> {
    this.store.set(key, JSON.stringify(value));
  }

  public async del(key: string): Promise<void> {
    this.store.delete(key);
  }
}

function createService(cache: FakeCache): WorkerHeartbeatService {
  return new WorkerHeartbeatService(cache as unknown as RawCacheService);
}
