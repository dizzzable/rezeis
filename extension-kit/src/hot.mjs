// Offline hot package authoring. No guest JavaScript, filesystem APIs or WASI.
import { sign } from 'node:crypto';
import { compile, evaluate } from './compute.mjs';

export function buildHot(meta, source, privateKey) {
  if (privateKey.asymmetricKeyType !== 'ed25519' || meta.sdk !== '3.1') throw new Error('SDK 3.1 requires Ed25519');
  const keys = ['sdk','publisher','extensionId','version','slots','operations','title','message','compute'];
  const unique = (values, names) => Array.isArray(values) && new Set(values).size === values.length &&
    values.every(value => names.includes(value));
  if (Object.keys(meta).length !== keys.length || keys.some(k => !Object.hasOwn(meta,k)) ||
      !unique(meta.slots,['admin.dashboard','cabinet.profile']) || !meta.slots.length ||
      !unique(meta.operations,['premium.status','native.summary']) ||
      (meta.operations.length && !meta.slots.includes('admin.dashboard')) ||
      Object.keys(meta.compute).sort().join() !== 'action,inputs,outputs') throw new Error('Unsupported hot manifest');
  const wasm = compile(source);
  if (evaluate({ wasm, validateOnly:true }) !== true) throw new Error('Unsupported compute ABI');
  const manifest = { ...meta, compute: { ...meta.compute, wasm } };
  const signed = Buffer.from('RZX/HOT/3.1\n' + JSON.stringify(manifest));
  if (signed.length + 64 > 18432) throw new Error('Hot file exceeds 18 KiB');
  return Buffer.concat([signed, sign(null, signed, privateKey)]);
}
