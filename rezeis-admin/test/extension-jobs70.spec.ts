import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliveryLanes70 } from '../src/modules/extensions/jobs70.service';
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

test('SDK 7 skips a 30-minute DST gap and handles partial hours and the international date line',()=>{
  const base={ id:'run',days:[1,2,3,4,5,6,7],ttlMinutes:1440 };
  const events=(timeZone:string,time:string,now:string)=>{
    const end=new Date(now);
    return calendarSlots70({...base,timeZone,time},new Date(+end-2*86400000),end)
      .map(row=>row.at.toISOString());
  };
  assert.deepEqual(events('Australia/Lord_Howe','02:15','2026-10-04T09:00Z'),[]);
  assert.deepEqual(events('Australia/Lord_Howe','01:45','2026-04-05T09:00Z'),['2026-04-04T14:45:00.000Z']);
  assert.deepEqual(events('Asia/Kathmandu','00:01','2026-12-31T18:16Z'),['2026-12-31T18:16:00.000Z']);
  assert.deepEqual(events('Pacific/Kiritimati','02:00','2026-12-31T12:01Z'),['2026-12-31T12:00:00.000Z']);
});

test('delivery concurrency is bounded across tenants and never overlaps for one service',async()=>{
  const rows=Array.from({length:32},(_,n)=>({installationId:'service-'+(n%4),id:'event-'+n}));
  const active=new Set<string>();
  const seen=new Set<string>();
  let peak=0;
  await deliveryLanes70(rows,()=>true,async job=>{
    assert.equal(active.has(job.installationId),false);
    active.add(job.installationId);
    peak=Math.max(peak,active.size);
    await new Promise<void>(resolve=>setImmediate(resolve));
    seen.add(job.id);
    active.delete(job.installationId);
  });
  assert.equal(peak,3);
  assert.equal(seen.size,rows.length);
  let count=0;
  await deliveryLanes70(rows,()=>count<1,async()=>{ count++; });
  assert.equal(count,1);
});
