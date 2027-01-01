// Canonical SDK 3.3/3.4/3.5/3.7/4.0/5.0/6.0/7.0/8.0/9.0 archive reader. Run scripts/sync-package33.mjs after editing.
// Shared by the offline CLI and Nest. No extraction, path resolution or package code.
import { brotliDecompressSync, crc32, inflateSync } from 'node:zlib';

const MiB = 1024 * 1024;
export const limits33 = { fix: 256 * 1024, theme: 10 * MiB, page: 20 * MiB, game: 50 * MiB, module: 50 * MiB } as const;
export const MAX_PACKAGE33 = limits33.module;
export const MAX_FILES33 = 256;
export const MAX_JSON33 = MiB;
export const MAX_JSON60 = 2 * MiB;
export const MAX_MODULE34 = 10 * MiB;
export const MAX_MODULES34 = 16;
export type Module34 = { path: string; offset: number; bytes: Buffer };
export type Kind33 = keyof typeof limits33 | 'app';
// Reuse the operator's module upload ceiling. The smaller SDK JSON budget
// remains a separate bound, and an app cannot include any WASM binaries.
export function limitOf33(kind: Kind33) { return limits33[kind === 'app' ? 'module' : kind]; }
export type Asset33 = {
  path: string;
  mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'font/woff2';
  offset: number;
  bytes: Buffer;
};
type JsonObject = Record<string, unknown>;
export type Package33 = {
  manifest: JsonObject;
  ui: JsonObject;
  kind: Kind33;
  files: number;
  unpackedBytes: number;
  entries: { path: string; bytes: number }[];
  assets: Asset33[];
  modules: Module34[];
};

export class Package33Error extends Error {
  path: string;
  reason: string;
  constructor(path: string, reason: string) {
    super(reason);
    this.path = path;
    this.reason = reason;
  }
}
function fail(path: string, reason: string): never {
  throw new Package33Error(path, reason);
}
function object(v: unknown): v is JsonObject {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
export function packageKind33(manifest: JsonObject): Kind33 {
  const kind = manifest.kind;
  if (kind === 'app' && (manifest.apiVersion === '7.0' || manifest.apiVersion === '8.0' || manifest.apiVersion === '9.0')) return 'app';
  if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(limits33, kind)) fail('manifest.json/kind', 'KIND');
  return kind as Kind33;
}

// BEGIN browser contract
// A static gallery cannot opt into a game/module budget by changing one
// manifest field or adding a hidden page. Follow only the UI's page graph.
export function interactive33(app: unknown): boolean {
  if (!app || typeof app !== 'object' || !('pages' in app) || !Array.isArray(app.pages)) return false;
  const reachable = new Set([0]);
  for (const index of reachable) {
    const page: unknown = app.pages[index];
    if (!page || typeof page !== 'object' || !('items' in page) || !Array.isArray(page.items)) continue;
    for (const item of page.items) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'select' || item.type === 'range') return true;
      if (item.type !== 'button') continue;
      if (Array.isArray(item.run) && item.run.length) return true;
      if (typeof item.page === 'number' && item.page >= 0 && item.page < 16) reachable.add(item.page);
    }
  }
  return false;
}
// END browser contract

function checkKind(kind: Kind33, type: unknown, ui: JsonObject) {
  if (type === 'hotfix' && kind === 'fix') return;
  if (type === 'module' && (kind === 'module' || (kind === 'game' && ui.component === 'flow'))) return;
  if (type === 'declarative') {
    if (kind === 'theme' && (ui.auth || ui.studio)) return;
    if (!ui.auth && !ui.skin) {
      if (kind === 'page') return;
      if (kind === 'game' && object(ui.tab) && ui.tab.questions) return;
      if ((kind === 'game' || kind === 'module') && object(ui.studio) &&
          (interactive33(ui.studio.admin) || interactive33(ui.studio.cabinet))) return;
    }
  }
  fail('manifest.json/kind', 'KIND');
}

const assetName = /^assets\/(?:[A-Za-z0-9][A-Za-z0-9_-]{0,47}\/){0,3}[A-Za-z0-9][A-Za-z0-9_-]{0,47}\.(png|jpe?g|webp|woff2)$/;
const partName = /^(pages|components)\/(?:[A-Za-z0-9][A-Za-z0-9_-]{0,47}\/){0,3}[A-Za-z0-9][A-Za-z0-9_-]{0,47}\.json$/;
const moduleName = /^modules\/[A-Za-z0-9][A-Za-z0-9_-]{0,47}\.wasm$/;
export function entryLimit33(path: string, compute34 = false, fullstack = false) {
  if (path === 'manifest.json') return 8192;
  if (path === 'ui.json') return fullstack ? MAX_JSON60 : MAX_JSON33;
  if (path.length > 180 || /\/(?:aux|con|prn|nul|com\d|lpt\d)[./]/i.test(path)) fail('package', 'PATH');
  if (compute34 && moduleName.test(path)) return MAX_MODULE34;
  if (partName.test(path)) return MAX_JSON33;
  if (!assetName.test(path)) fail('package', 'PATH');
  return path.endsWith('.woff2') ? MiB : 8 * MiB;
}

// JSON.parse accepts duplicate members. Canonical archives must round-trip exactly.
// For pretty-printed authoring sources, scan object keys including escaped spellings.
export function json33(bytes: Buffer, path: string, source = false, fullstack = false): unknown {
  if (bytes.length > entryLimit33(path, false, fullstack)) fail(path, 'SIZE');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    if (!source && !Buffer.from(JSON.stringify(value)).equals(bytes)) fail(path, 'JSON');
    if (source) {
      const keys: Set<string>[] = [];
      for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
        const part = match[0];
        if (part === '{') keys.push(new Set());
        if (part === '}') keys.pop();
        if (match[1]) {
          const key = JSON.parse(part.slice(0, -match[1].length));
          const set = keys[keys.length - 1];
          if (set.has(key)) fail(path, 'JSON');
          set.add(key);
        }
      }
    }
    return value;
  } catch {
    fail(path, 'JSON');
  }
}

function expand(parts: Map<string, unknown>, assets: Asset33[], fullstack: boolean): JsonObject {
  const budget = fullstack ? MAX_JSON60 : 512 * 1024;
  const active = new Set<string>();
  const used = new Set<string>();
  const images = new Map(assets.map(a => [a.path, a.mime]));
  let nodes = 0;
  let references = 0;
  let text = 0;
  function visit(value: unknown, path: string, depth: number): unknown {
    if (++nodes > 65536 || depth > 32 || text > budget) fail(path, 'SIZE');
    if (Array.isArray(value)) return value.map(item => visit(item, path, depth + 1));
    if (!object(value)) {
      if (typeof value === 'string') text += Buffer.byteLength(value);
      return value;
    }
    if (Object.prototype.hasOwnProperty.call(value, '$ref')) {
      const ref = value.$ref;
      if (Object.keys(value).length !== 1 || typeof ref !== 'string' || !partName.test(ref) ||
          !parts.has(ref) || active.has(ref) || ++references > 2048) fail(path, 'REFERENCE');
      active.add(ref);
      used.add(ref);
      const result = visit(parts.get(ref), ref, depth + 1);
      active.delete(ref);
      return result;
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      text += Buffer.byteLength(key);
      const result = visit(item, path, depth + 1);
      if (['asset', 'iconAsset', 'backgroundAsset', 'fontAsset', 'bannerAsset'].includes(key)) {
        if (typeof result !== 'string' || !images.has(result) ||
            (key === 'fontAsset') !== (images.get(result) === 'font/woff2')) fail(path, 'ASSET');
        used.add(result);
      }
      return [key, result];
    }));
  }
  const ui = visit(parts.get('ui.json'), 'ui.json', 0);
  if (!object(ui)) fail('ui.json', 'JSON');
  if (Buffer.byteLength(JSON.stringify(ui)) > budget) fail('ui.json', 'SIZE');
  for (const path of [...parts.keys(), ...images.keys()]) {
    if (path !== 'ui.json' && !used.has(path)) fail(path, 'REFERENCE');
  }
  return ui;
}

// Identical to fflate ZIP STORE, no flags, DOS midnight 2000-01-01. Comparing
// both headers against one canonical form also excludes file attributes, data
// descriptors, extra records, aliases and trailing content. No archive re-copy.
const header = Buffer.from('504b030414000000000000002128', 'hex');
const directory = Buffer.from('504b01021400', 'hex');
const reserved = Buffer.alloc(12);
const endRecord = Buffer.from('504b050600000000', 'hex');

export function parsePackage33(archive: Buffer): Package33 | null {
  if (archive.length > MAX_PACKAGE33) fail('package', 'SIZE');
  if (archive.length < 43 || !archive.subarray(0, 14).equals(header) ||
      archive.toString('latin1', 30, 43) !== 'manifest.json') return null;
  const length = archive.readUInt32LE(18);
  if (length > 8192 || 43 + length > archive.length) return null;
  const manifest = json33(archive.subarray(43, 43 + length), 'manifest.json');
  if (!object(manifest) || (manifest.apiVersion !== '3.3' && manifest.apiVersion !== '3.4' && manifest.apiVersion !== '3.5' && manifest.apiVersion !== '3.7' && manifest.apiVersion !== '4.0' && manifest.apiVersion !== '5.0' && manifest.apiVersion !== '6.0' && manifest.apiVersion !== '7.0' && manifest.apiVersion !== '8.0' && manifest.apiVersion !== '9.0')) return null;
  const sdk70 = manifest.apiVersion === '7.0' || manifest.apiVersion === '8.0' || manifest.apiVersion === '9.0';
  const app = sdk70 && manifest.kind === 'app';
  const fullstack = sdk70 || manifest.apiVersion === '6.0';
  const game = fullstack || manifest.apiVersion === '3.5' || manifest.apiVersion === '3.7' || manifest.apiVersion === '5.0' ||
    (manifest.apiVersion === '4.0' && manifest.type !== 'declarative');
  const compute34 = !app && (game || manifest.apiVersion === '3.4');
  const kind = packageKind33(manifest);
  if (compute34 && (kind !== (game ? 'game' : 'module') || manifest.type !== 'module')) fail('manifest.json/kind', 'KIND');
  if (app && manifest.type !== 'module') fail('manifest.json/type', 'KIND');
  if (archive.length > limitOf33(kind)) fail('package', 'SIZE');

  const end = archive.length - 22;
  if (!archive.subarray(end, end + 8).equals(endRecord) ||
      archive.readUInt16LE(end + 20) !== 0) fail('package', 'PACKAGE');
  const files = archive.readUInt16LE(end + 8);
  const start = archive.readUInt32LE(end + 16);
  if (files > MAX_FILES33) fail('package', 'SIZE');
  if (files < 2 || files !== archive.readUInt16LE(end + 10) ||
      start + archive.readUInt32LE(end + 12) !== end) fail('package', 'PACKAGE');

  let cursor = 0, central = start, unpackedBytes = 0, jsonSize = 0;
  const assets: Asset33[] = [];
  const binaries = new Map<string, Module34>();
  const entries: Package33['entries'] = [];
  const paths = new Set<string>();
  const parts = new Map<string, unknown>();
  for (let i = 0; i < files; i++) {
    if (cursor + 30 > start || central + 46 > end ||
        !archive.subarray(cursor, cursor + 14).equals(header) ||
        archive.readUInt16LE(cursor + 28) !== 0) fail('package', 'PACKAGE');
    const size = archive.readUInt32LE(cursor + 18);
    const nameSize = archive.readUInt16LE(cursor + 26);
    const offset = cursor + 30 + nameSize;
    if (nameSize > 180 || offset + size > start || central + 46 + nameSize > end ||
        archive.readUInt32LE(cursor + 22) !== size ||
        !archive.subarray(central, central + 6).equals(directory) ||
        !archive.subarray(central + 6, central + 30).equals(archive.subarray(cursor + 4, cursor + 28)) ||
        !archive.subarray(central + 30, central + 42).equals(reserved) ||
        archive.readUInt32LE(central + 42) !== cursor ||
        !archive.subarray(central + 46, central + 46 + nameSize).equals(archive.subarray(cursor + 30, offset))) {
      fail('package', 'PACKAGE');
    }
    const path = archive.toString('latin1', cursor + 30, offset);
    if ((i === 0 && path !== 'manifest.json') || (i === 1 && path !== 'ui.json') ||
        (i > 2 && entries[i - 1].path >= path) || paths.has(path.toLowerCase())) fail('package', 'PATH');
    paths.add(path.toLowerCase());
    if (size > entryLimit33(path, compute34, fullstack) || !size) fail(path, 'SIZE');
    const bytes = archive.subarray(offset, offset + size);
    if (crc32(bytes) !== archive.readUInt32LE(cursor + 14)) fail(path, 'PACKAGE');
    entries.push({ path, bytes: size });
    if (path.endsWith('.wasm')) {
      if (binaries.size >= MAX_MODULES34) fail(path, 'SIZE');
      binaries.set(path, { path, offset, bytes });
    } else if (path.endsWith('.json')) {
      jsonSize += size;
      if (jsonSize > (fullstack ? MAX_JSON60 : MAX_JSON33)) fail(path, 'SIZE');
      if (i !== 0) parts.set(path, json33(bytes, path, false, fullstack));
    } else {
      const mime = path.endsWith('.woff2') ? 'font/woff2' : path.endsWith('.png') ? 'image/png'
        : path.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
      assets.push({ path, mime, bytes, offset });
    }
    cursor = offset + size;
    central += 46 + nameSize;
    unpackedBytes += size;
  }
  if (cursor !== start || central !== end) fail('package', 'PACKAGE');
  const ui = expand(parts, assets, fullstack);
  if (game) {
    if (!object(ui.business)) fail('ui.json/business', 'KIND');
    if ((manifest.apiVersion === '9.0') !== (ui.business.sdk90 === true) || sdk70 !== (ui.business.sdk70 === true) || app !== (ui.business.app === true) ||
        (app && (ui.component !== 'app' || 'compute' in ui || assets.length || files !== 2))) {
      fail('ui.json/business/app', 'KIND');
    }
    const platform = ui.business.platform;
    if (object(platform) && object(platform.fullstack) && 'forms' in platform.fullstack &&
        (!app || (manifest.apiVersion !== '8.0' && manifest.apiVersion !== '9.0'))) fail('ui.json/business/platform/fullstack/forms','KIND');
    if (fullstack !== (object(ui.business.platform) && Object.prototype.hasOwnProperty.call(ui.business.platform, 'fullstack'))) {
      fail('ui.json/business/platform/fullstack', 'KIND');
    }
    if ((fullstack || manifest.apiVersion === '5.0') !== Object.prototype.hasOwnProperty.call(ui.business, 'platform')) {
      fail('ui.json/business/platform', 'KIND');
    }
    if ((fullstack || manifest.apiVersion === '4.0' || manifest.apiVersion === '5.0') !== Object.prototype.hasOwnProperty.call(ui.business, 'runtime')) {
      fail('ui.json/business/runtime', 'KIND');
    }
    if ((manifest.apiVersion === '3.7') !== Object.prototype.hasOwnProperty.call(ui.business, 'studio')) fail('ui.json/business/studio', 'KIND');
  } else {
    if (manifest.apiVersion === '4.0' && (kind !== 'page' || ui.component !== 'notice' ||
        !object(ui.studio) || 'compute' in ui || 'skin' in ui || 'auth' in ui)) fail('ui.json/studio', 'KIND');
    if ('business' in ui) fail('ui.json/business', 'KIND');
    checkKind(kind, manifest.type, ui);
  }
  const modules: Module34[] = [];
  if (compute34) {
    // The UI declares execution order. Each binary must be consumed exactly once.
    // Binary bytes never enter the expanded JSON, the asset map or its public routes.
    if (ui.component !== 'compute' || !object(ui.compute) || 'wasm' in ui.compute ||
        !Array.isArray(ui.compute.modules) || !binaries.size || binaries.size !== ui.compute.modules.length ||
        assets.length) fail('ui.json/compute/modules', 'REFERENCE');
    for (const path of ui.compute.modules) {
      const binary = typeof path === 'string' && binaries.get(path);
      if (!binary) fail('ui.json/compute/modules', 'REFERENCE');
      modules.push(binary);
      binaries.delete(binary.path);
    }
  } else if (object(ui.compute) && 'modules' in ui.compute) {
    fail('ui.json/compute/modules', 'KIND');
  }
  checkAssets(assets);
  return { manifest, ui, kind, files, unpackedBytes, entries, assets, modules };
}

// Validate containers before any image reaches a renderer. Bound the total
// pixel count, not just compressed file sizes. No animation, SVG or metadata.
function checkAssets(assets: Asset33[]) {
  let pixels = 0, fonts = 0;
  function dimensions(width: number, height: number) {
    pixels += width * height;
    return width > 0 && height > 0 && width <= 4096 && height <= 4096 && pixels <= 32 * MiB;
  }
  for (const { path, mime, bytes } of assets) {
    try {
      if (mime === 'font/woff2' ? ++fonts <= 4 && woff2(bytes)
        : mime === 'image/png' ? png(bytes, dimensions)
        : mime === 'image/jpeg' ? jpeg(bytes, dimensions)
        : webp(bytes, dimensions)) continue;
    } catch {
      // Invalid or truncated file, bad zlib/Brotli stream or output limit.
    }
    fail(path, 'ASSET');
  }
}
type Dimensions = (width: number, height: number) => boolean;
function png(b: Buffer, dimensions: Dimensions) {
  if (b.toString('hex', 0, 8) !== '89504e470d0a1a0a') return false;
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  if (!dimensions(w, h) || b[24] !== 8 || ![2, 6].includes(b[25]) || b.readUIntBE(26, 3)) return false;
  const parts: Buffer[] = [];
  for (let at = 8; at + 12 <= b.length;) {
    const n = b.readUInt32BE(at);
    const end = at + 8 + n;
    if (end + 4 > b.length || crc32(b.subarray(at + 4, end)) !== b.readUInt32BE(end)) return false;
    const type = b.toString('latin1', at + 4, at + 8);
    if (at === 8) {
      if (type !== 'IHDR' || n !== 13) return false;
    } else if (type === 'IDAT' && parts.length < 2048) {
      parts.push(b.subarray(at + 8, end));
    } else {
      if (type !== 'IEND' || n || end + 4 !== b.length || !parts.length) return false;
      const stride = 1 + w * (b[25] === 2 ? 3 : 4);
      const size = stride * h;
      const data = Buffer.concat(parts);
      const { buffer, engine } = inflateSync(data, { info: true, maxOutputLength: size }) as unknown as ZlibResult;
      if (engine.bytesWritten !== data.length || buffer.length !== size) return false;
      for (let row = 0; row < size; row += stride) if (buffer[row] > 4) return false;
      return true;
    }
    at = end + 4;
  }
  return false;
}

// Single baseline scan. Only optional APP0 JFIF without thumbnail.
function jpeg(b: Buffer, dimensions: Dimensions) {
  if (b.readUInt16BE() !== 0xffd8) return false;
  let components = 0, quant = false, huffman = false;
  for (let at = 2, count = 0; at + 4 < b.length && ++count < 64;) {
    if (b[at] !== 0xff) return false;
    const marker = b[at + 1], n = b.readUInt16BE(at + 2);
    const end = at + n + 2;
    if (n < 2 || end > b.length) return false;
    if (marker === 0xe0 && at === 2) {
      if (n !== 16 || b.toString('latin1', 6, 11) !== 'JFIF\0' || b.readUInt16BE(end - 2)) return false;
    } else if (marker === 0xc0 && !components) {
      components = b[at + 9];
      if ((components !== 1 && components !== 3) || b[at + 4] !== 8 || n !== 8 + components * 3 ||
          !dimensions(b.readUInt16BE(at + 7), b.readUInt16BE(at + 5))) return false;
    } else if (marker === 0xdb && n >= 67) quant = true;
    else if (marker === 0xc4 && n >= 20) huffman = true;
    else if (marker === 0xda) {
      if (!quant || !huffman || !components || components !== b[at + 4] || n !== 6 + 2 * components ||
          b.readUIntBE(end - 3, 3) !== 0x003f00) return false;
      for (let i = end; i < b.length; i++) {
        if (b[i] !== 0xff) continue;
        const code = b[++i];
        if (!code || (code >= 0xd0 && code <= 0xd7)) continue;
        return code === 0xd9 && i > end + 1 && i === b.length - 1;
      }
      return false;
    } else if (marker !== 0xdd || n !== 4) return false;
    at = end;
  }
  return false;
}

// One VP8/VP8L frame, no extended RIFF chunks.
function webp(b: Buffer, dimensions: Dimensions) {
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.readUInt32LE(4) !== b.length - 8 ||
      b.toString('latin1', 8, 12) !== 'WEBP') return false;
  const n = b.readUInt32LE(16);
  if (n + 20 + (n & 1) !== b.length || ((n & 1) && b[b.length - 1])) return false;
  const type = b.toString('latin1', 12, 16);
  if (type === 'VP8L' && n > 5 && b[20] === 0x2f && !(b[24] & 0xe0)) {
    const shape = b.readUInt32LE(21);
    return dimensions(1 + (shape & 0x3fff), 1 + ((shape >>> 14) & 0x3fff));
  }
  if (type !== 'VP8 ' || n <= 10 || (b[20] & 0x11) !== 0x10 || (b.readUIntLE(20, 3) >>> 5) > n - 10 ||
      b.readUIntBE(23, 3) !== 0x9d012a) return false;
  return dimensions(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
}

// Node's info:true returns {buffer, engine}; @types/node also types this mode as Buffer.
type ZlibResult = { buffer: Buffer; engine: { bytesWritten: number } };

// One WOFF2 TrueType font. Validate the table directory and bounded Brotli
// stream, forbid private data/metadata and custom (including SVG) tables.
// Glyph outlines are left to the platform's font sanitizer.
function woff2(b: Buffer) {
  if (b.length < 48 || b.toString('latin1', 0, 4) !== 'wOF2' || b.readUInt32BE(4) !== 0x10000 ||
      b.readUInt32BE(8) !== b.length || b.readUInt16BE(14) || b.subarray(28, 48).some(Boolean)) return false;
  const count = b.readUInt16BE(12);
  const compressed = b.readUInt32BE(20);
  if (count < 10 || count > 63 || !compressed || b.readUInt32BE(16) > 4 * MiB) return false;
  let at = 48, size = 0, sfnt = 12 + count * 16;
  const tables = new Map<number, { start: number; n: number; transformed: boolean }>();
  function length() {
    if (b[at] === 128) throw new RangeError();
    let result = 0;
    for (let i = 0; i < 5; i++) {
      const byte = b.readUInt8(at++);
      result = result * 128 + (byte & 127);
      if (result > 4 * MiB) throw new RangeError();
      if (!(byte & 128)) return result;
    }
    throw new RangeError();
  }
  for (let i = 0; i < count; i++) {
    const flags = b.readUInt8(at++), tag = flags & 63, transform = flags >> 6;
    // Exclude CFF, bitmap, color, SVG (tag index 36), private tags and Graphite.
    if ([13, 15, 16, 29, 32, 33, 34, 35, 36, 37, 40, 41].includes(tag) ||
        tag >= 58 || tables.has(tag)) return false;
    const outlines = tag === 10 || tag === 11; // glyf and loca use version 3 for untransformed tables.
    if (transform && !(outlines && transform === 3) && !(tag === 3 && transform === 1)) return false;
    const transformed = outlines ? transform === 0 : transform === 1;
    const original = length();
    sfnt += (original + 3) & ~3;
    const n = transformed ? length() : original;
    if ((tag === 11 && transformed) ? n !== 0 : !n) return false;
    tables.set(tag, { start: size, n, transformed });
    size += n;
    if (size > 4 * MiB) return false;
  }
  if ([0, 1, 2, 3, 4, 5, 6, 7, 10, 11].some(t => !tables.has(t)) ||
      tables.get(10)?.transformed !== tables.get(11)?.transformed ||
      sfnt !== b.readUInt32BE(16) || at + compressed > b.length ||
      b.length - (at + compressed) > 3 || b.subarray(at + compressed).some(Boolean)) return false;
  const { buffer, engine } = brotliDecompressSync(b.subarray(at, at + compressed),
    { maxOutputLength: size, info: true }) as unknown as ZlibResult;
  const head = tables.get(1);
  return head?.n === 54 && engine.bytesWritten === compressed && buffer.length === size &&
    buffer.readUInt32BE(head.start + 12) === 0x5f0f3cf5;
}
