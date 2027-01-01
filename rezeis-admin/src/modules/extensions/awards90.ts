import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { active35, day, locked35, object35, paused35, principal35, type Active35, type Tx35 } from './game35-shared';
import { facts35, withinBudget } from './game35-ledger';
import { Economy35Service } from './economy35.service';
import { eligible35, needsSub35 } from './policy35';
import { schemaId35 } from './runtime40';
import { seasonWindow37 } from './studio37';
import { linkPrize37, lockPrizeSources37, prizeToken37, top37, tournament35 } from './tournament37';
import { recovery } from './extension-operations';

const base = { requestId:z.uuid(), generation:z.int().positive(), season:z.int().nonnegative(),
  revision:z.uuid().nullable(), confirm:z.literal(true) };
export const awardCommand90 = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action:z.literal('configure'), stock:z.int().min(1).max(10),
    budget:z.int().min(1).max(3650), threshold:z.int().min(1).max(90_000_000_000) }),
  z.strictObject({ ...base, action:z.enum(['recalculate','close','automatic']) }),
  z.strictObject({ ...base, action:z.enum(['reserve','release','issue','compensate','settle']), place:z.int().min(1).max(10) }),
]);
export type AwardCommand90 = z.infer<typeof awardCommand90>;
const ranking90 = z.array(z.strictObject({player:z.string(),score:z.int().positive(),joined:z.int()})).max(10);
type Ranking = z.infer<typeof ranking90>;
type Policy = { mode:'automatic'|'managed'|'closed'; revision:string; stock:number; budget:number; threshold:number; ranking:unknown };
type Slot = {refundReview:boolean;place:number; player:string; joined:Date; days:number; points:number; entry:string|null;
  state:'held'|'issued'|'manual'|'reversed'|'settled' };
const economy = new Economy35Service();
export function rejectAward90(): never { throw new ConflictException('EXTENSION_PRIZE_CHANGED'); }

export async function competition90(tx:Tx35, id:string, key:string, generation:number) {
  const game = await active35(tx,id,key);
  const league = tournament35(game);
  if (!league || game.row.generation !== generation || recovery()) rejectAward90();
  const prizes = league.prizes.map(n=>game.spec.rewards[n-1]);
  if (prizes.some(p=>p?.kind !== 'promocode.issue')) rejectAward90();
  await locked35(tx,game);
  const now = new Date();
  const period = seasonWindow37(league,+now);
  const first = seasonWindow37(league,+game.since).index;
  return {game,prizes,now,period,first,league};
}
type Competition = Awaited<ReturnType<typeof competition90>>;

async function seasonData(tx:Tx35,game:Active35,season:number) {
  const {id,generation}=game.row;
  const [policy] = await tx.$queryRaw<Policy[]>`
    SELECT mode, revision,stock,budget,threshold::float8 AS threshold,ranking FROM extension_seasons90
      WHERE installation_id=${id} AND generation=${generation} AND season=${season}`;
  const slots = policy ? await tx.$queryRaw<Slot[]>`
    SELECT place,player_id AS player,joined_at AS joined,days,points::float8 AS points,entry_id AS entry,state,
      EXISTS(SELECT 1 FROM extension_game_entries g WHERE g.id=r.entry_id AND g.status='manual') AS "refundReview"
      FROM extension_prizes90 r WHERE installation_id=${id} AND generation=${generation}
        AND season=${season} ORDER BY place` : [];
  return {policy,slots,ranking:ranking90.parse(policy?.ranking ?? [])};
}
async function calculate(tx:Tx35,game:Active35,season:number) {
  const rows = await top37(tx,game,season,undefined,true);
  const members = await tx.extensionPlayer.findMany({where:{installationId:game.row.id,generation:game.row.generation,
    id:{in:rows.map(r=>r.player)}},select:{id:true,joinedAt:true}});
  return ranking90.parse(rows.map(r=>({...r,joined:members.find(m=>m.id===r.player)?.joinedAt.getTime()})));
}

export async function awardView90(tx:Tx35,comp:Competition) {
  const {game,prizes,period,first,league} = comp;
  const {id,generation} = game.row;
  const recent = await tx.$queryRaw<{season:number}[]>`
    SELECT DISTINCT season FROM extension_prizes90 WHERE installation_id=${id} AND generation=${generation}
      AND entry_id IS NOT NULL AND season<${period.index-1} ORDER BY season DESC LIMIT 32`;
  const indexes = [...new Set([period.index-1,Math.max(0,period.index),...recent.map(r=>r.season)])]
    .filter(n=>n>=0 && n>=first);
  const seasons=[];
  for(const season of indexes) {
    const {policy,slots,ranking}=await seasonData(tx,game,season);
    const start = seasonWindow37(league,0).start + season * league.days * day;
    const claimable = season===period.index-1 && period.start>+game.since;
    const claimed = !policy || policy.mode==='automatic' ? !!await tx.extensionGameEntry.findFirst({
      where:{installationId:id,generation,token:{startsWith:'studio:prize:'+generation+':'+season+':'}},select:{id:true},
    }) : false;
    seasons.push({season,start:new Date(start),end:new Date(start+league.days*day),
      claimable,prior:season<period.index-1,claimed,
      mode:policy?.mode ?? 'automatic',revision:policy?.revision ?? null,
      stock:policy?.stock ?? prizes.length,budget:policy?.budget ?? prizes.reduce((s,p)=>s+p.amount,0),
      threshold:policy?.threshold ?? 1,
      places:prizes.map((p,i)=>{
        const slot = slots.find(s=>s.place===i+1);
        return { place:i+1, days:p.amount, points:slot?.points ?? ranking[i]?.score ?? null,
          state:slot?.state ?? 'free',refundReview:slot?.refundReview??false };
      })});
  }
  const history=await tx.$queryRaw<{season:number;action:string;place:number|null;outcome:string;at:Date}[]>`
    SELECT season,action,place,outcome,at FROM extension_award_ops90
      WHERE installation_id=${id} AND generation=${generation} ORDER BY at DESC LIMIT 20`;
  return {generation,seasons,history};
}

async function compensate(tx:Tx35,game:Active35,slot:Slot,settle:boolean) {
  if(!slot.entry || slot.state !== (settle?'manual':'issued')) rejectAward90();
  const entry=await tx.extensionGameEntry.findFirstOrThrow({where:{id:slot.entry,playerId:slot.player,
    installationId:game.row.id,generation:game.row.generation,kind:'promocode.issue'}});
  if(entry.status!=='applied') rejectAward90(); // Existing refund review handles payment-driven cases.
  const owner=await tx.extensionPlayer.findFirst({where:{id:slot.player,installationId:game.row.id},select:{userId:true}});
  if(!owner || principal35(game.row.id,owner.userId)!==entry.principal) rejectAward90();
  const state=settle?'settled':(await economy.reverse(tx,{
    userId:owner.userId,referenceKey:entry.id+':reward',receipt:object35(entry.snapshot).rewardReceipt,
  })).manual?'manual':'reversed';
  if(state==='reversed') await tx.extensionGameEntry.update({where:{id:entry.id},data:{status:'reversed'}});
  else await tx.$executeRaw`UPDATE extension_prizes90 SET state=${state} WHERE entry_id=${slot.entry}`;
  return state;
}

async function issueOrReserve(tx:Tx35,comp:Competition,policy:Policy,slots:Slot[],ranking:Ranking,
  season:number,place:number,issue:boolean) {
  const {game,now,prizes,league}=comp;
  const {id,generation}=game.row;
  const slot = slots.find(s=>s.place===place);
  const winner=ranking[place-1];
  const prize=prizes[place-1];
  if (!winner || !prize || winner.score<policy.threshold ||
      (issue ? !slot || slot.state!=='held' || slot.player!==winner.player || slot.points!==winner.score ||
        +slot.joined!==winner.joined || slot.days!==prize.amount : !!slot)) rejectAward90();
  if (!issue && (slots.length>=policy.stock || slots.reduce((sum,row)=>sum+row.days,prize.amount)>policy.budget)) rejectAward90();
  const player=await tx.extensionPlayer.findFirstOrThrow({where:{id:winner.player,installationId:id,
    generation,schemaId:schemaId35(game.spec),joinedAt:new Date(winner.joined)}});
  const {userId,subscriptionId}=player;
  await tx.$queryRaw`SELECT id FROM users WHERE id=${userId} FOR UPDATE`;
  if(subscriptionId) await tx.$queryRaw`SELECT id FROM subscriptions WHERE id=${subscriptionId} AND user_id=${userId} FOR UPDATE`;
  const facts=await facts35(tx,game,userId,subscriptionId,now);
  if(!facts || eligible35(game.spec,game.policy,facts,0) || needsSub35(game.spec,game.policy) && !facts.active) rejectAward90();
  // The first issuance freezes the places. Recheck this player's actual
  // results and current membership, without promoting a runner-up if an
  // earlier winner has left or lost their eligibility since settlement.
  if(slots.some(s=>s.entry)) {
    const [fresh]=await top37(tx,game,season,player,true);
    if(fresh?.score!==winner.score) rejectAward90();
  } else {
    const fresh=(await calculate(tx,game,season))[place-1];
    if(!fresh || fresh.player!==winner.player || fresh.score!==winner.score || fresh.joined!==winner.joined) rejectAward90();
  }
  const principal=principal35(id,userId);
  if(!await withinBudget(tx,game,principal,now,prize.kind,prize.amount,issue?{season,place}:undefined)) rejectAward90();
  if(!issue) {
    await tx.$executeRaw`INSERT INTO extension_prizes90
      (installation_id,generation,season,place,player_id,joined_at,points,days,state)
      VALUES(${id},${generation},${season},${place},${player.id},${player.joinedAt},${winner.score},${prize.amount},'held')`;
    return 'held';
  }
  const sources=game.policy.paidOnly && facts.paymentId ? await lockPrizeSources37(tx,game,player,{
    season,rank:place,winners:ranking,reward:league.prizes[place-1],
  },facts.paymentId,true) : undefined;
  if (sources===null || game.policy.paidOnly && !sources) rejectAward90();
  const entry=randomUUID();
  const result=await economy.apply(tx,{userId,subscriptionId,operation:prize.kind,amount:prize.amount,
    referenceKey:entry+':reward',allowedPlanIds:game.policy.planIds,tournament:{place,season}});
  if(!result.promoCode) rejectAward90();
  if(sources) await linkPrize37(tx,entry,sources.map(s=>s.entry));
  const sequence=player.sequence+1;
  await tx.extensionGameEntry.create({data:{
    id:entry,installationId:id,generation,principal,playerId:player.id,sequence,
    token:prizeToken37(game,season,place),event:'move',status:'applied',cost:0,
    sourceId:facts.paymentId,kind:prize.kind,amount:prize.amount,createdAt:now,
    snapshot:{ studio:{type:'prize',rank:place,season},winners:ranking.map(r=>({player:r.player,score:r.score})),
      ...(sources && {studioSources:sources.map(s=>s.payment)}),before:player.values,after:player.values,
      rewardIndex:league.prizes[place-1],rewardReceipt:result.receipt },
  }});
  await tx.extensionPlayer.update({where:{id:player.id},data:{sequence}});
  const updated=await tx.$executeRaw`UPDATE extension_prizes90 SET entry_id=${entry},state='issued'
    WHERE installation_id=${id} AND generation=${generation} AND season=${season} AND place=${place} AND state='held'`;
  if(updated!==1) rejectAward90();
  return 'issued';
}

export async function awardOperation90(tx:Tx35,comp:Competition,cmd:AwardCommand90) {
  const {game,prizes,period,first,league}=comp;
  const {id,generation}=game.row;
  const {season,action}=cmd;
  if(season<first || season>Math.max(0,period.index) || generation!==cmd.generation) rejectAward90();
  const {policy,slots,ranking}=await seasonData(tx,game,season);
  if((policy?.revision ?? null)!==cmd.revision) rejectAward90();
  const revision=randomUUID();
  const issued=slots.some(s=>s.entry);
  const previous=season===period.index-1 && period.start>+game.since;
  const compensation=action==='compensate'||action==='settle';
  if(!compensation && !previous && season!==Math.max(0,period.index)) rejectAward90();
  if(action==='configure') {
    const budget=game.policy.budgets.find(b=>b.kind==='promocode.issue');
    if(!budget || cmd.stock>prizes.length || cmd.budget>budget.totalMonth || slots.length || policy?.mode==='closed' ||
      await tx.extensionGameEntry.count({where:{installationId:id,generation,
        token:{startsWith:'studio:prize:'+generation+':'+season+':'}}})) rejectAward90();
    const end=new Date(seasonWindow37(league,0).start+(season+2)*league.days*day);
    await tx.$executeRaw`INSERT INTO extension_seasons90(installation_id,generation,season,revision,mode,stock,budget,threshold,ends_at)
      VALUES(${id},${generation},${season},${revision},'managed',${cmd.stock},${cmd.budget},${cmd.threshold},${end})
      ON CONFLICT(installation_id,generation,season) DO UPDATE SET revision=excluded.revision,mode='managed',
        stock=excluded.stock,budget=excluded.budget,threshold=excluded.threshold,ranking='[]'::jsonb`;
    return 'managed';
  }
  if(!policy || policy.mode==='automatic' || policy.mode==='closed' && !compensation) rejectAward90();
  let outcome:string=action;
  if(compensation && 'place' in cmd) {
    const slot=slots.find(s=>s.place===cmd.place);
    if(!slot) rejectAward90();
    outcome=await compensate(tx,game,slot,action==='settle');
  } else if(action==='close'||action==='automatic'||action==='recalculate') {
    if((action==='automatic' || action==='recalculate') && issued) rejectAward90();
    if(action==='recalculate' && !previous) rejectAward90();
    const newRanking=action==='recalculate'?await calculate(tx,game,season):[];
    await tx.$executeRaw`DELETE FROM extension_prizes90 WHERE installation_id=${id} AND generation=${generation}
      AND season=${season} AND state='held'`;
    const mode=action==='automatic'?'automatic':action==='close'?'closed':'managed';
    await tx.$executeRaw`UPDATE extension_seasons90 SET mode=${mode},ranking=${JSON.stringify(newRanking)}::jsonb
      WHERE installation_id=${id} AND generation=${generation} AND season=${season}`;
    outcome=mode;
  } else if(action==='release') {
    const removed=await tx.$executeRaw`DELETE FROM extension_prizes90 WHERE installation_id=${id} AND generation=${generation}
      AND season=${season} AND place=${cmd.place} AND state='held'`;
    if(removed!==1) rejectAward90();
    outcome='released';
  } else if((action==='reserve'||action==='issue') && previous) {
    const settings=await tx.settings.findUnique({where:{id:1},select:{accessMode:true}});
    if(await paused35(tx,id) || settings?.accessMode==='RESTRICTED' || settings?.accessMode==='PURCHASE_BLOCKED') rejectAward90();
    outcome=await issueOrReserve(tx,comp,policy,slots,ranking,season,cmd.place,action==='issue');
  } else rejectAward90();
  await tx.$executeRaw`UPDATE extension_seasons90 SET revision=${revision} WHERE installation_id=${id}
    AND generation=${generation} AND season=${season}`;
  return outcome;
}
