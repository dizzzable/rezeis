import { crc32, deflateSync } from 'node:zlib';
import { zipSync } from 'fflate';

const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const title = { ru: 'Заголовок', en: 'Title' };
const defaults = { tone: 'info', message: title };

// Uncompressed scanlines exercise a real multi-part asset, including a
// nonzero offset in the first part and the ZIP footer in the final part.
export function testPng(size = 600) {
  const chunk = (name: string, value: Buffer) => {
    const bytes = Buffer.alloc(value.length + 12);
    bytes.writeUInt32BE(value.length);
    bytes.write(name, 4);
    value.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const pixels = Buffer.alloc(size * (3 * size + 1));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(pixels, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}

export const bundleHeaders = {
  'x-reiwa-client': 'surface=api; version=0.9.7.76; instance=reiwa',
  'x-reiwa-capabilities': 'web.extension-placements,web.extension-tabs,web.extension-studio-v2,web.extension-packages-v33',
};

export function bundleArchive(id: string, guest = false, version = '1.0.0', image = testPng()) {
  const slots = guest ? ['cabinet.auth'] : ['admin.tabs', 'cabinet.tabs'];
  const manifest = {
    manifestVersion: 1, apiVersion: '3.3', kind: guest ? 'theme' : 'page', type: 'declarative',
    id, version, name: title, publisher: 'example',
    permissions: [...slots.map(slot => 'ui.' + slot), ...(guest ? [] : ['run.studio'])],
  };
  const ui = { component: 'notice', slots, defaults };
  const banner = 'assets/public.png';
  const base = { 'manifest.json': json(manifest) };
  const options = { level: 0, mtime: new Date(2000, 0, 1) } as const;
  if (guest) return Buffer.from(zipSync({
    ...base,
    'ui.json': json({
      ...ui, auth: { layout: 'form-first', buttons: 'rows', order: [], collapse: false },
      skin: { accent: '#000000', gradient: '#123456', radius: 4, font: 'rounded', duration: 100, easing: 'ease', bannerAsset: banner },
    }),
    [banner]: image,
  }, options));
  return Buffer.from(zipSync({
    ...base,
    'ui.json': json({ ...ui, tab: { icon: 'gift', order: 1 }, studio: {
      admin: { initial: [], pages: [{ $ref: 'pages/admin.json' }] },
      cabinet: { initial: [], pages: [{ $ref: 'pages/cabinet.json' }] },
    } }),
    'assets/admin.png': image,
    'assets/user.png': testPng(8),
    'pages/admin.json': json({ title, items: [{ type: 'image', asset: 'assets/admin.png', label: title }] }),
    'pages/cabinet.json': json({ title, items: [{ type: 'text', iconAsset: 'assets/user.png', label: title }] }),
  }, options));
}
