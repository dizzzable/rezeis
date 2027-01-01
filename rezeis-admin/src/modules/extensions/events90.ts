import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { ExtensionJobPolicy } from '@prisma/client';
import { ConflictException } from '@nestjs/common';
import { z } from 'zod';
import type { Tx35 } from './game35-shared';
import { targets70 } from './jobs70';

export function conflict90():never { throw new ConflictException('EXTENSION_EVENT_CHANGED'); }
export const group90 = z.strictObject({
  generation:z.int().positive(), revision:z.uuid(), decision:z.uuid().nullable(), confirm:z.literal(true),
  receipts:z.boolean(), group:z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).nullable(),
  parallel:z.int().min(1).max(2), rate:z.int().min(1).max(30),
});
export const receipt90=z.strictObject({id:z.uuid(),timestamp:z.int().positive(),outcome:z.enum(['received','absent']),
  signature:z.string().regex(/^[a-f0-9]{64}$/)});
export type Decision90={ decision:string; group:string|null; parallel:number; rate:number; receipts:boolean };
export const domain90=(url:string)=>createHash('sha256').update(new URL(url).hostname).digest();

export async function currentGroup90(tx:Tx35,policy:ExtensionJobPolicy) {
  const [decision]=await tx.$queryRaw<Decision90[]>`
    SELECT decision,group_name AS "group",parallel,rate,receipts FROM extension_event_policy90
      WHERE installation_id=${policy.installationId} AND generation=${policy.generation} AND revision=${policy.revision}`;
  return decision ?? null;
}

export async function saveGroup90(tx:Tx35,policy:ExtensionJobPolicy,key:string,decision:string,input:z.infer<typeof group90>) {
  const {revision,installationId,generation}=policy;
  const previous=await currentGroup90(tx,policy);
  if(generation!==input.generation || revision!==input.revision || input.decision!==(previous?.decision??null)) conflict90();
  const targets=targets70(policy,key);
  if(!targets.length || !policy.destinations) conflict90();
  const domains=[...new Set(targets.map(t=>new URL(t.url).hostname))].sort();
  for (const host of domains) {
    const digest=domain90('https://'+host);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'delivery80:'+digest.toString('hex')},0))`;
    const [existing]=await tx.$queryRaw<{group:string}[]>`
      SELECT p.group_name AS "group" FROM extension_event_domains90 d
      JOIN extension_event_policy90 p ON p.revision=d.revision
      WHERE d.domain=${digest} AND p.revision<>${revision} AND p.group_name IS NOT NULL LIMIT 1`;
    if(input.group && existing && existing.group!==input.group) conflict90();
  }
  if(input.group) {
    const [bad]=await tx.$queryRaw<{n:number}[]>`
      SELECT 1 AS n FROM extension_event_policy90 WHERE group_name=${input.group} AND revision<>${revision}
        AND (parallel<>${input.parallel} OR rate<>${input.rate}) LIMIT 1`;
    if(bad) conflict90();
  }
  const {group,receipts}=input;
  if(previous?.receipts && !receipts) {
    // Serialize the opt-out with the dispatch marker. Check in a *new*
    // statement after waiting, so a marker committed during the wait is visible.
    await tx.$executeRaw`SELECT revision FROM extension_event_policy90 WHERE revision=${revision} FOR UPDATE`;
    if(await tx.extensionJob.count({
      where:{revision,reason:{in:['unknown','awaiting-receipt']},expiresAt:{gt:new Date()}},
    })) conflict90();
  }
  const parallel=group?input.parallel:2;
  const rate=group?input.rate:30;
  await tx.$executeRaw`INSERT INTO extension_event_policy90(installation_id,generation,revision,decision,group_name,parallel,rate,receipts)
    VALUES(${installationId},${generation},${revision},${decision},${group},${parallel},${rate},${receipts})
    ON CONFLICT(installation_id) DO UPDATE SET decision=excluded.decision,group_name=excluded.group_name,
      parallel=excluded.parallel,rate=excluded.rate,receipts=excluded.receipts`;
  await tx.$executeRaw`DELETE FROM extension_event_domains90 WHERE revision=${revision}`;
  if(group) for(const host of domains) {
    await tx.$executeRaw`INSERT INTO extension_event_domains90(revision,domain) VALUES(${revision},${domain90('https://'+host)})`;
  }
}

// The normal per-host cap is always checked independently. A group may
// tighten it but cannot increase it. Count admissions before a recent regroup.
export async function groupAdmission90(tx:Tx35,digest:Buffer) {
  const [team]=await tx.$queryRaw<{name:string;parallel:number;rate:number}[]>`
    SELECT p.group_name AS name,p.parallel,p.rate FROM extension_event_domains90 d
    JOIN extension_event_policy90 p ON p.revision=d.revision
    WHERE d.domain=${digest} AND p.group_name IS NOT NULL LIMIT 1`;
  if(!team) return {allowed:true,name:null};
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'event90:'+team.name},0))`;
  const stats=await usage90(tx,team.name);
  return {allowed:stats.total<team.rate && stats.active<team.parallel,name:team.name};
}

async function usage90(tx:Tx35,name:string) {
  const [stats]=await tx.$queryRaw<{total:number;active:number}[]>`
    SELECT count(*)::int AS total,
      count(*) FILTER(WHERE released_at IS NULL AND busy_until>statement_timestamp())::int AS active
    FROM extension_delivery_slots80 s WHERE acquired_at>statement_timestamp()-interval '1 minute'
      AND (approved_group=${name} OR EXISTS(SELECT 1 FROM extension_event_domains90 d
        JOIN extension_event_policy90 p ON p.revision=d.revision
        WHERE p.group_name=${name} AND d.domain=s.domain))`;
  return stats;
}

export async function eventHealth90(tx:Tx35,policy:ExtensionJobPolicy) {
  const decision=await currentGroup90(tx,policy);
  const {installationId:id,generation,revision}=policy;
  const [totals]=await tx.$queryRaw<{oldest:number|null;late:number;unknown:number;failures:number}[]>`
    SELECT floor(extract(epoch FROM statement_timestamp()-min(at) FILTER(WHERE state='queued')))::int AS oldest,
      count(*) FILTER(WHERE state='queued' AND at<statement_timestamp()-interval '1 hour')::int AS late,
      count(*) FILTER(WHERE reason IN ('awaiting-receipt','unknown'))::int AS unknown,
      count(*) FILTER(WHERE state IN ('failed','expired'))::int AS failures
    FROM extension_jobs WHERE installation_id=${id} AND generation=${generation} AND revision=${revision}
      AND (at>statement_timestamp()-interval '24 hours' OR state='queued')`;
  const [health]=await tx.$queryRaw<{primary:boolean;backup:boolean;trace:boolean;missing:number;unverified:number}[]>`
    WITH active AS (SELECT tgname FROM pg_trigger WHERE tgenabled IN ('O','A')
      AND tgrelid IN ('public.transactions'::regclass,'public.subscriptions'::regclass,
        'public.support_ticket_messages'::regclass,'public.extension_jobs'::regclass))
    SELECT (SELECT count(*)=3 FROM active WHERE tgname IN
      ('sdk70_transaction_event','sdk70_plan_event','sdk70_support_event')) AS primary,
      (SELECT count(*)=3 FROM active WHERE tgname IN
      ('sdk80_transaction_source','sdk80_plan_source','sdk80_support_source')) AS backup,
      EXISTS(SELECT 1 FROM active WHERE tgname='sdk90_event_trace') AS trace,
      (SELECT count(*)::int FROM extension_sources80 WHERE installation_id=${id} AND revision=${revision}
        AND state IN ('missing','recovered') AND at>statement_timestamp()-interval '24 hours') AS missing,
      (SELECT count(*)::int FROM extension_jobs j WHERE j.installation_id=${id} AND revision=${revision}
        AND j.event<>'calendar' AND j.at>statement_timestamp()-interval '24 hours'
        AND NOT EXISTS(SELECT FROM extension_sources80 s WHERE s.id=j.id)) AS unverified`;
  const [members]=await tx.$queryRaw<{hosts:number}[]>`
    SELECT count(DISTINCT d.domain)::int AS hosts FROM extension_event_domains90 d
      JOIN extension_event_policy90 p ON d.revision=p.revision WHERE p.group_name=${decision?.group??null}`;
  const usage=decision?.group?await usage90(tx,decision.group):null;
  // No hostnames, event ids, customer data or per-peer breakdown outside
  // the current installation. Only the aggregate of this approved group.
  return {decision,hosts:members.hosts,totals,health,usage};
}

export async function trace90(tx:Tx35,policy:ExtensionJobPolicy,id:string) {
  const {installationId,generation,revision}=policy;
  const entry=await tx.extensionJob.findFirst({where:{id,installationId,generation,revision},
    select:{state:true,attempts:true,reason:true,at:true,expiresAt:true,event:true,reverses:true,reversal:true}});
  const [source]=await tx.$queryRaw<{state:string;at:Date;event:string}[]>`
    SELECT state,at,event FROM extension_sources80 WHERE id=${id} AND installation_id=${installationId}
      AND generation=${generation} AND revision=${revision}`;
  if(!entry && !source) conflict90();
  const history=await tx.$queryRaw<{phase:string;attempt:number;at:Date;reason:string|null}[]>`
    SELECT phase,attempt,at,reason FROM extension_event_trace90
    WHERE event_id=${id} AND installation_id=${installationId} AND generation=${generation}
    ORDER BY seq LIMIT 48`;
  return {event:entry?.event??source.event,entry,source:source??null,history};
}

export function verifyReceipt90(receipt:z.infer<typeof receipt90>, secret:string, since:Date, now:Date) {
  const {id,timestamp,outcome,signature}=receipt;
  if(timestamp*1000 <= +since || timestamp*1000>+now || timestamp*1000<+now-120000) return false;
  const expected=createHmac('sha256',secret).update('rezeis/receipt/1.'+timestamp+'.'+id+'.'+outcome).digest();
  return timingSafeEqual(expected,Buffer.from(signature,'hex'));
}
