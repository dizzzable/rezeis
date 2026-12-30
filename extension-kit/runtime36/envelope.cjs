'use strict'
// First-party native lane. The two pins are provisioned independently of the
// uploaded archive and of all declarative/WASM publisher keys.
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const prefix = Buffer.from('RZX/NATIVE/3.6\n')
const roles = ['api', 'bff', 'admin', 'cabinet']
const hash = data => crypto.createHash('sha256').update(data).digest('hex')
const limit = 2 * 1024 * 1024
const guard = ok => { if (!ok) throw new Error('NATIVE_PACKAGE_REJECTED') }
function unsigned(profile, files, abi) {
  const parts = roles.map(role => zlib.brotliCompressSync(Buffer.from(files[role]), {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
  }))
  const entries = parts.map((part,i) => [roles[i],part.length,hash(part),hash(files[roles[i]])])
  const header = Buffer.from(JSON.stringify({abi,profile,entries}))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(header.length)
  return {index:Buffer.concat([prefix,length,header]),parts}
}
function assemble({index,parts}, signatures) {
  return Buffer.concat([index,...signatures,...parts])
}
function validateIndex(index, trust) {
  guard(index.length > prefix.length + 132 && index.length <= 24576 && index.subarray(0,prefix.length).equals(prefix))
  const size = index.readUInt32BE(prefix.length)
  guard(size + prefix.length + 132 === index.length)
  const data = index.subarray(0,-128)
  const keys = [trust.publisher,trust.reviewer].map((pin,i) => {
    guard(typeof pin === 'string' && pin.length === 59)
    const key = crypto.createPublicKey({type:'spki',format:'der',key:Buffer.from(pin,'base64url')})
    guard(key.asymmetricKeyType === 'ed25519' && key.export({type:'spki',format:'der'}).toString('base64url') === pin)
    guard(crypto.verify(null,data,key,index.subarray(data.length+i*64,data.length+(i+1)*64)))
    return pin
  })
  guard(keys[0] !== keys[1])
  const raw = data.subarray(prefix.length+4)
  const value = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw))
  const {abi,profile,entries} = value
  guard(Buffer.from(JSON.stringify({abi,profile,entries})).equals(raw))
  guard(/^[0-9a-f]{64}$/.test(abi) && abi===trust.abi && profile.manifest.id===trust.id &&
    profile.manifest.publisher===trust.name && profile.manifest.apiVersion==='3.2' &&
    profile.manifest.type==='integration' && /^2\.(?:[3-9]|[1-9]\d{1,3})\.(?:0|[1-9]\d{0,3})$/.test(profile.manifest.version) &&
    JSON.stringify(profile.manifest.permissions)===JSON.stringify(trust.grants))
  guard(entries.length===4 && entries.every((x,i)=>Array.isArray(x) && x.length===4 && x[0]===roles[i] &&
    Number.isSafeInteger(x[1]) && x[1]>0 && x[1]<=limit && x.slice(2).every(h=>typeof h==='string' && /^[a-f0-9]{64}$/.test(h))))
  return value
}
function unpack(part, entry) {
  guard(part.length===entry[1] && hash(part)===entry[2])
  const code = zlib.brotliDecompressSync(part,{maxOutputLength:4*1024*1024})
  guard(hash(code)===entry[3] && code.length>0)
  return new TextDecoder('utf-8',{fatal:true}).decode(code)
}
function inspect(input, trust) {
  guard(Buffer.isBuffer(input) && input.length<=limit && input.length>prefix.length+132)
  const bytes = Buffer.from(input)
  const sha256 = hash(bytes)
  guard(!trust.revoked?.includes(sha256))
  let pos = prefix.length+132+bytes.readUInt32BE(prefix.length)
  const index = bytes.subarray(0,pos)
  const {profile,entries} = validateIndex(index,trust)
  const parts = entries.map((entry) => {
    const part = bytes.subarray(pos,pos+=entry[1])
    guard(part.length===entry[1] && hash(part)===entry[2])
    return part
  })
  guard(pos===bytes.length)
  return {profile,sha256,index,entries,read:role=>unpack(parts[roles.indexOf(role)],entries[roles.indexOf(role)]),
    leaf:role=>({index:index.toString('base64'),part:parts[roles.indexOf(role)].toString('base64')})}
}
function readLeaf({index,part},role,trust) {
  guard(typeof index==='string' && index.length<=32768 && typeof part==='string' && part.length<=limit*1.34)
  const {entries} = validateIndex(Buffer.from(index,'base64'),trust)
  return unpack(Buffer.from(part,'base64'),entries[roles.indexOf(role)])
}
module.exports = {hash,roles,prefix,limit,unsigned,assemble,inspect,readLeaf,validateIndex}
