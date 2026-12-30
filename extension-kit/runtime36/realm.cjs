'use strict'
const {Script,createContext}=require('node:vm')
// A namespace for reviewed first-party modules, NOT a sandbox for third parties.
// No require, module loader, disk paths, persistent global imports or dynamic code.
module.exports=function instantiate(source,ports,environment={}) {
  const scope=createContext({
    Buffer,URL,URLSearchParams,Headers,Request,Response,AbortController,AbortSignal,
    TextEncoder,TextDecoder,fetch,crypto:globalThis.crypto,structuredClone,
    setTimeout,clearTimeout,setInterval,clearInterval,queueMicrotask,
    process:Object.freeze({env:environment}),
    // Keep host DTOs, exceptions, schema checks and dates in a common realm.
    Object,Error,TypeError,Date,Map,Set,Uint8Array,ArrayBuffer,Promise,JSON,
    Reflect, __ports:Object.freeze({...ports})
  },{codeGeneration:{strings:false,wasm:false}})
  const unit=new Script('('+source+')(__ports)',{filename:'approved-native.cjs'}).runInContext(scope,{timeout:500})
  delete scope.__ports
  if(typeof unit!=='function')throw new Error('NATIVE_FACTORY')
  return unit
}
