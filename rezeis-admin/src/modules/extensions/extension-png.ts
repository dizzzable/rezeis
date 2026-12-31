import { crc32, inflateSync } from 'node:zlib';

// Static 8-bit RGB/RGBA. No metadata, animation, palette or interlacing.
export function validPng(base64: string): boolean {
  return validAttachment80(base64,4096);
}

export function validAttachment80(base64: string, limit=40960): boolean {
  if (base64.length > limit) return false;
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length < 58 || bytes.toString('base64') !== base64 ||
      bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') return false;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || width > 512 || !height || height > 256 || bytes[24] !== 8 ||
      (bytes[25] !== 2 && bytes[25] !== 6) || bytes.readUIntBE(26, 3) !== 0) return false;
  const data: Buffer[] = [];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) return false;
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13) return false;
    } else if (type === 'IDAT') {
      data.push(bytes.subarray(offset + 8, end));
    } else {
      if (type !== 'IEND' || length !== 0 || end + 4 !== bytes.length || !data.length) return false;
      const stride = 1 + width * (bytes[25] === 2 ? 3 : 4);
      const size = stride * height;
      try {
        const pixels = inflateSync(Buffer.concat(data), { maxOutputLength: size });
        if (pixels.length !== size) return false;
        for (let row = 0; row < size; row += stride) if (pixels[row] > 4) return false;
        return true;
      } catch {
        return false;
      }
    }
    offset = end + 4;
  }
  return false;
}
