// RZX-generated route types, body SHA-256 7ad92f1cc9e795d6b68070ec2048580449bb87c1981fcdf857cfc0b180bf6d57
/* Generated SDK client */
const client = (function createClient90(bridge, methods, controls) {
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
})(sdk,[{"name":"read","read":true,"args":[["text","cursor"]]},{"name":"record","read":false,"args":[["text","revision"],["text","id"],["int"]]},{"name":"lookup","read":false,"args":[["external"]]}],null);
