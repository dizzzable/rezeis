import {test} from 'node:test'
import {generateKeyPairSync,sign} from 'node:crypto'
import assert from 'node:assert/strict'
import sdk from '../runtime36/envelope.cjs'
import realm from '../runtime36/realm.cjs'
const keys=[generateKeyPairSync('ed25519'),generateKeyPairSync('ed25519')]
const [publisher,reviewer]=keys.map(k=>k.publicKey.export({type:'spki',format:'der'}).toString('base64url'))
const abi=sdk.hash('test abi')
const trust={abi,publisher,reviewer,name:'fixture',id:'org.example.native',grants:['host.example']}
const pack=(version='2.3.0',permissions=trust.grants)=>{
 const index={manifest:{publisher:trust.name,id:trust.id,version,permissions,apiVersion:'3.2',type:'integration'}}
 const input=sdk.unsigned(index,Object.fromEntries(sdk.roles.map(r=>[r,r+version])),abi)
 return sdk.assemble(input,keys.map(k=>sign(null,input.index,k.privateKey)))
}
test('requires both independent approvals and the exact platform, identity and grants',()=>{
 const bytes=pack(),pkg=sdk.inspect(bytes,trust)
 assert.equal(pkg.sha256,sdk.hash(bytes))
 for(const fields of [{reviewer:publisher},{publisher:reviewer},{abi:sdk.hash('another')},{id:'foreign'},{name:'another'},{revoked:[pkg.sha256]}])
  assert.throws(()=>sdk.inspect(bytes,{...trust,...fields}))
 assert.throws(()=>sdk.inspect(pack('2.3.1',['host.additional']),trust))
 assert.throws(()=>sdk.inspect(pack('2.2.0'),trust))
})
test('rejects altered lengths, signatures, metadata, trailing bytes, truncation and swapped sections',()=>{
 const bytes=pack(),pkg=sdk.inspect(bytes,trust)
 for(const i of [1,sdk.prefix.length,23,pkg.index.length-90,pkg.index.length-5,bytes.length-1]){
  const altered=Buffer.from(bytes)
  altered[i]^=1
  assert.throws(()=>sdk.inspect(altered,trust))
 }
 assert.throws(()=>sdk.inspect(Buffer.concat([bytes,Buffer.from('x')]),trust))
 assert.throws(()=>sdk.inspect(bytes.subarray(0,-1),trust))
 const other=sdk.inspect(pack('2.3.1'),trust)
 for(const role of sdk.roles){
  const leaf=pkg.leaf(role)
  assert.equal(sdk.readLeaf(leaf,role,trust),role+'2.3.0')
  assert.throws(()=>sdk.readLeaf({...leaf,part:other.leaf(role).part},role,trust))
  assert.throws(()=>sdk.readLeaf(leaf,role==='api'?'admin':'api',trust))
 }
})
test('native namespaces have separate globals and no ambient require or process credentials',()=>{
 const unit=()=>realm('()=>()=>[globalThis.serial=(globalThis.serial||0)+1, typeof require, Object.keys(process.env).length]',{})
 const a=unit(),b=unit()
 assert.deepEqual([...a()],[1,'undefined',0])
 assert.equal(a()[0],2)
 assert.equal(b()[0],1)
})
