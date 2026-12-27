import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ModuleRef } from '@nestjs/core';
import { UserRealtimeService } from '../src/modules/realtime/services/user-realtime.service';
import type { UserRealtimeEventInterface } from '../src/modules/realtime/interfaces/user-realtime-event.interface';

test('only registered streams of the ticket owner receive an empty support invalidation', () => {
  const service = new UserRealtimeService({ get: () => ({ broadcast() {} }) } as unknown as ModuleRef);
  const seen: UserRealtimeEventInterface[] = [];
  const other: UserRealtimeEventInterface[] = [];
  service.subscribe({ userId: 'owner', telegramId: null, handler: () => { throw Error('gone'); } });
  const close = service.subscribe({ userId: 'owner', telegramId: null, handler: event => seen.push(event) });
  service.subscribe({ userId: 'unrelated', telegramId: '777', handler: event => other.push(event) });
  service.supportChanged(null);
  service.supportChanged('owner');
  close();
  service.supportChanged('owner');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].type, 'support.changed');
  assert.deepEqual(seen[0].metadata, {});
  assert.equal(seen[0].message, '');
  assert.deepEqual(other, []);
});
