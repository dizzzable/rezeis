import { isRead50, routeBindings80 } from './platform-spec50.ts';
import { Package33Error } from './package33.ts';

export const marker90='/* @rzx-client */';

// Serialized into the isolated SDK worker. It intentionally closes over no
// Node state. The author gets early errors, the host still authorizes each call.
export function createClient90(bridge, methods, controls) {
  const fail=reason=>{ throw new RangeError(reason); };
  const clean=value=>typeof value==='string' && value.length<=256 && !/[\u0000\ud800-\udfff]/u.test(value);
  const number=value=>Number.isSafeInteger(value) && value>=-2147483648 && value<=2147483647;
  const id=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value);
  const validators={
    int:number, bool:value=>typeof value==='boolean', text:clean,
    scalar:value=>clean(value)||number(value)||typeof value==='boolean',
    id, cursor:value=>value===''||id(value),
    revision:value=>typeof value==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value),
    external:value=>clean(value)&&!/\p{Cc}/u.test(value),
  };
  const contract=new Map(methods.map(m=>[m.name,m]));
  function validate(route,args=[]) {
    const m=contract.get(route);
    if(!m) fail('SDK_ROUTE');
    if(!Array.isArray(args)||args.length!==m.args.length) fail('SDK_ARITY');
    m.args.forEach((types,i)=>{
      if(!types.every(type=>validators[type](args[i]))) fail('SDK_ARGUMENT_'+i);
    });
    return m;
  }
  async function api(route,args=[]) {
    validate(route,args);
    return bridge.api(route,args);
  }
  function watch(route,args,fn,interval=15000) {
    if(!validate(route,args).read || typeof fn!=='function') fail('SDK_WATCH');
    if(!Number.isInteger(interval) || interval<8000 || interval>60000) fail('SDK_INTERVAL');
    return bridge.watch(route,args,fn,interval);
  }
  const client={api,watch,routes:Object.freeze(Object.fromEntries(methods.map(m=>[m.name,(...args)=>api(m.name,args)])))};
  if(controls) client.move=(move,args=[])=>{
    if(!number(move)||move<1||move>controls.moves||!Array.isArray(args)||args.length!==controls.inputs.length||
       !controls.inputs.every(({min,max},i)=>number(args[i])&&args[i]>=min&&args[i]<=max)) fail('SDK_MOVE');
    return bridge.move(move,args);
  };
  return Object.freeze(client);
}

export function clientMethods90(platform) {
  const tables = new Map(platform.storage.tables.map(t=>[t.name,t]));
  const methods=[];
  for(const route of platform.routes) {
    if(route.trigger!=='api')continue;
    const {args:types, conflict}=routeBindings80(route,tables);
    if(conflict!==null) throw new Package33Error('runtime/main.js','RUNTIME');
    const args=Array.from({length:types.length},(_,i)=>[types[i]?.type??'scalar']);
    const bound=(value,type)=>{
      if(value&&typeof value==='object'&&'arg' in value&&!args[value.arg].includes(type)) args[value.arg].push(type);
    };
    for(const op of route.operations){
      if('id' in op)bound(op.id,'id');
      if(op.op==='expect')bound(op.revision,'revision');
      if(op.op==='page')bound(op.after,'cursor');
      for(const [key,value] of Object.entries(op.where??op.values??{})){
        if(key==='id'||tables.get(op.table).columns.find(c=>c.name===key)?.references)bound(value,'id');
      }
    }
    methods.push({ name:route.name,read:isRead50(route),args });
  }
  for(const method of platform.fullstack?.integrations??[]) {
    if(platform.fullstack.forms?.some(f=>f.route===method.route))continue;
    methods.push({name:method.route,read:false,args:method.fields.map(()=>['external'])});
  }
  return methods;
}

export function client90(business) {
  const methods=clientMethods90(business.platform);
  const controls=business.app ? null : {moves:business.moves.length,inputs:business.runtime.inputs};
  const source=createClient90.toString().replaceAll('\r\n','\n');
  return '/* Generated SDK client */\nconst client = ('+source+')(sdk,'+JSON.stringify(methods)+','+
    JSON.stringify(controls)+');\n';
}
