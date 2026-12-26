// Capability-only profile. Host adapters must separately validate the exact catalog and identity.
import { sign, verify } from 'node:crypto';
const prefix = Buffer.from('RZX/PROFILE/3.2\n');
export function buildProfile(manifest, ui, key) {
  if (key.asymmetricKeyType !== 'ed25519' || manifest.apiVersion !== '3.2' ||
      manifest.type !== 'integration' || ui.component !== 'integration' ||
      Object.keys(ui).sort().join() !== 'catalog,component,defaults,slots' || ui.slots.length !== 0 ||
      !Array.isArray(manifest.permissions) || !manifest.permissions.length ||
      !manifest.permissions.every(p => /^host\.[a-z0-9.-]+$/.test(p)) ||
      new Set(manifest.permissions).size !== manifest.permissions.length) throw new Error('Invalid adapter profile');
  const bytes = Buffer.concat([prefix,Buffer.from(JSON.stringify({manifest,ui}))]);
  if (bytes.length + 64 > 18432) throw new Error('Profile too large');
  return Buffer.concat([bytes,sign(null,bytes,key)]);
}
export function readProfile(archive, key) {
  if (key.asymmetricKeyType !== 'ed25519' || !Buffer.isBuffer(archive) || archive.length > 18432 ||
      !archive.subarray(0,prefix.length).equals(prefix) || archive.length <= 64+prefix.length ||
      !verify(null,archive.subarray(0,-64),key,archive.subarray(-64))) throw new Error('Untrusted profile');
  const bytes = archive.subarray(prefix.length,-64);
  const profile = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if (!Buffer.from(JSON.stringify(profile)).equals(bytes)) throw new Error('Invalid profile');
  return profile;
}
