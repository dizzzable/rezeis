// Native SDK v3: offline build only. No imports from the payload, no hooks or subprocesses.
import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync, existsSync, lstatSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';

export const digest = data => createHash('sha256').update(data).digest('hex');
const max = 1024 * 1024;
const prefix = Buffer.from('RZX/SOURCE/3.0\n');
const json = v => Buffer.from(JSON.stringify(v));
const text = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
function requireThat(value, message) { if (!value) throw new Error(message); }
function inside(root, file) {
  requireThat(typeof file === 'string' && /^[a-zA-Z0-9._/-]+$/.test(file) &&
    file.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.') &&
      !/^(?:con|nul|aux|prn|com\d|lpt\d)(?:\.|$)/i.test(part)), 'Unsafe path');
  const target = resolve(root, file);
  requireThat(target.startsWith(resolve(root) + sep), 'Outside root');
  return target;
}
function source(root, file) {
  const name = inside(root, file);
  requireThat(realpathSync(name) === name && lstatSync(name).isFile(), 'Expected regular local file');
  return text(name);
}
function sorted(values) { return [...values].sort().join('\n'); }
function schema(abi, payload) {
  const { manifest: m, modules, slots } = payload;
  requireThat(abi.sdk === '3.0' && payload.contract === digest(json(abi)) &&
    m?.apiVersion === '3.0' && m.manifestVersion === 1 && m.type === 'integration' &&
    /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,5}$/.test(m.id) &&
    /^[a-z][a-z0-9-]{0,47}$/.test(m.publisher) && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(m.version) &&
    Array.isArray(m.permissions) && m.permissions.length > 0 && m.permissions.length <= 12 &&
    m.permissions.every(p => typeof p === 'string' && /^host\.[a-z0-9.-]+$/.test(p)) &&
    new Set(m.permissions).size === m.permissions.length, 'Invalid native manifest or ABI');
  requireThat(sorted(Object.keys(modules)) === sorted(abi.modules) &&
    sorted(Object.keys(slots)) === sorted(Object.keys(abi.slots)), 'Missing/extra component');
  for (const f of [...abi.modules,...Object.keys(abi.slots)]) {
    requireThat(/^(?:rezeis\/rezeis-admin|reiwa)\/(?:web\/)?(?:src|test)\/.+\.tsx?$/.test(f), 'Not a source port');
    inside(process.cwd(), f);
    if (abi.modules.includes(f)) requireThat(typeof modules[f] === 'string' && modules[f].length, 'Missing module');
    else requireThat(Array.isArray(slots[f]) && slots[f].length === abi.slots[f].changes.length &&
      slots[f].every(s => typeof s === 'string'), 'Bad port');
  }
}

// Publisher-side helper. The trust record is distributed independently after review.
export function buildNative(abi, folder, manifest, ui, key) {
  requireThat(key.asymmetricKeyType === 'ed25519', 'Ed25519 required');
  const payload = { contract: digest(json(abi)), manifest, ui, modules: {}, slots: {} };
  for (const f of abi.modules) payload.modules[f] = source(folder, 'modules/' + f);
  for (const f of Object.keys(abi.slots)) {
    const parts = JSON.parse(source(folder, 'slots/' + f + '.json'));
    payload.slots[f] = parts.map(lines => lines.join('\n'));
  }
  schema(abi, payload);
  const bytes = json(payload);
  requireThat(bytes.length <= 6 * max, 'Source too large');
  const signed = Buffer.concat([prefix, gzipSync(bytes, { level: 9 })]);
  const archive = Buffer.concat([signed, sign(null, signed, key)]);
  requireThat(archive.length <= max, 'Archive too large');
  return archive;
}

export function inspectNative(archive, abi, approval) {
  requireThat(process.env.NODE_ENV === 'test' && approval?.testOnly === true, 'Test kit only');
  requireThat(Buffer.isBuffer(archive) && archive.length > prefix.length + 64 && archive.length <= max &&
    archive.subarray(0,prefix.length).equals(prefix) && digest(archive) === approval.sha256, 'Unapproved build');
  const key = createPublicKey(approval.publicKey);
  const signed = archive.subarray(0,-64);
  requireThat(key.asymmetricKeyType === 'ed25519' && verify(null, signed, key, archive.subarray(-64)), 'Bad signature');
  const bytes = gunzipSync(signed.subarray(prefix.length), { maxOutputLength: 6 * max });
  const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  requireThat(json(payload).equals(bytes), 'Noncanonical source');
  schema(abi, payload);
  const m = payload.manifest;
  requireThat(m.id === approval.id && m.version === approval.version && m.publisher === approval.publisher &&
    JSON.stringify(m.permissions) === JSON.stringify(approval.permissions), 'Unapproved identity or grants');
  return payload;
}

// The build operator can review a complete dependency refresh independently
// of the signed source archive. Only manifests already listed by the ABI and
// their matching lock files can be replaced. No schema or port substitutions.
export function checkHostInputs(root, abi, review) {
  const inputs = { ...abi.inputs };
  if (review !== undefined) {
    const expected = Object.keys(inputs)
      .filter(f => /^(?:rezeis\/rezeis-admin|reiwa)\/(?:web\/)?package\.json$/.test(f))
      .flatMap(f => [f, f.replace(/package\.json$/, 'package-lock.json')]);
    requireThat(review?.abi === digest(json(abi)) && expected.length > 0 &&
      review.files && sorted(Object.keys(review.files)) === sorted(expected) &&
      expected.every(f => Object.hasOwn(review.files, f) && /^[a-f0-9]{64}$/.test(review.files[f])),
      'Invalid dependency review');
    for (const f of expected) inputs[f] = review.files[f];
  }
  for (const [file, hash] of Object.entries(inputs)) {
    requireThat(digest(source(root, file)) === hash, 'Incompatible host: ' + file);
  }
}

// The approved, out-of-band host map owns every path and line range. An archive
// cannot add paths, set offsets, select tools, run scripts or modify the checkout.
export function compileNative(root, archive, abi, approval, history = [], dependencies) {
  const { modules, slots, manifest, ui } = inspectNative(archive, abi, approval);
  checkHostInputs(root, abi, dependencies);
  const output = new Map();
  for (const [file, port] of Object.entries(abi.slots)) {
    const original = source(root, file);
    requireThat(digest(original) === port.base, 'Incompatible port: ' + file);
    const lines = original.split('\n');
    let offset = 0, code = '';
    for (const [i, [start, count]] of port.changes.entries()) {
      requireThat(Number.isSafeInteger(start) && Number.isSafeInteger(count) &&
        start >= offset && count >= 0 && start + count <= lines.length, 'Invalid host contract');
      if (start > offset) code += lines.slice(offset, start).join('\n') + '\n';
      code += slots[file][i];
      offset = start + count;
    }
    output.set(file, code + lines.slice(offset).join('\n'));
  }
  for (const file of abi.modules) {
    requireThat(!output.has(file) && !existsSync(inside(root, file)), 'Module collision: ' + file);
    output.set(file, modules[file]);
  }
  const receipt = 'rezeis/rezeis-admin/src/modules/extensions/approved-bundle.ts';
  requireThat(!output.has(receipt) && !existsSync(inside(root, receipt)), 'Receipt collision');
  // Encode as data, never interpolate archive strings as JavaScript.
  const data = { manifest, ui, sha256: approval.sha256, size: archive.length };
  requireThat(history.length <= 1, 'Only one explicitly reviewed predecessor');
  const previous = history.map(item => {
    const old = inspectNative(item.archive, abi, item.approval);
    requireThat(old.manifest.publisher === manifest.publisher && old.manifest.id === manifest.id &&
      old.manifest.version !== manifest.version &&
      JSON.stringify(old.manifest.permissions) === JSON.stringify(manifest.permissions), 'Incompatible predecessor');
    return { manifest:old.manifest, ui:old.ui, sha256:item.approval.sha256, size:item.archive.length };
  });
  output.set(receipt, 'export const approvedBundle = ' + JSON.stringify(data) + ';\n' +
    'export const approvedBundles = [approvedBundle, ...' + JSON.stringify(previous) + '];\n');
  return output;
}

// Never write through an existing directory, junction or user-supplied link.
// Callers build and test in a disposable tree and only promote a complete build.
export function stageNative(root, target, files, archive, abi, approval, history = [], dependencies) {
  const output = compileNative(root, archive, abi, approval, history, dependencies);
  const dest = resolve(target);
  requireThat(realpathSync(resolve(dest,'..')) === resolve(dest,'..'), 'Unsafe parent');
  mkdirSync(dest);
  const emit = (file, bytes) => {
    const path = inside(dest,file);
    mkdirSync(resolve(path,'..'), { recursive:true });
    writeFileSync(path, bytes, { flag:'wx' });
  };
  for (const file of files) {
    if (output.has(file)) continue;
    requireThat(/^(?:rezeis|reiwa)\//.test(file) && !/(^|\/)(?:node_modules|dist|backup_[^/]*)(\/|$)/i.test(file) &&
      /\.(?:ts|tsx|js|mjs|cjs|css|scss|json|html|svg|png|jpg|webp|woff2?|ttf|ico|webmanifest|txt|md|prisma|toml|wasm|avif|gif|mp3|wav|webm|mp4|ogg|eot|otf|xml|ya?ml)$/.test(file),
    'Unsupported build input: ' + file);
    const src = inside(root, file);
    requireThat(realpathSync(src) === src && lstatSync(src).isFile(), 'Unsafe build input');
    emit(file, readFileSync(src));
  }
  for (const [file, code] of output) emit(file, code);
}
