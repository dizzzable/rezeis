import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calendarSlots70 } from '../src/modules/extensions/jobs70';

test('SDK 7 slots respect spring gaps, repeated local hours, offset zones and TTL',()=>{
  const base = {id:'daily',time:'02:30',timeZone:'Europe/Berlin',days:[7],ttlMinutes:360};
  assert.deepEqual(calendarSlots70(base,new Date('2026-03-29T00:00Z'),new Date('2026-03-29T04:00Z')),[]);
  const repeat = calendarSlots70(base,new Date('2026-10-25T00:00Z'),new Date('2026-10-25T04:00Z'));
  assert.equal(repeat.length,1);
  assert.equal(repeat[0].at.toISOString(),'2026-10-25T00:30:00.000Z');
  const india = {...base,timeZone:'Asia/Kolkata',days:[1],time:'10:00',ttlMinutes:5};
  const slot = calendarSlots70(india,new Date('2026-12-27T00:00Z'),new Date('2026-12-28T04:34Z'));
  assert.equal(slot[0].at.toISOString(),'2026-12-28T04:30:00.000Z');
  assert.equal(calendarSlots70(india,new Date('2026-12-27T00:00Z'),new Date('2026-12-28T04:35Z')).length,0);
});
