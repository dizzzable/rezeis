import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

export function telegramPhotoUrl(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 2048 || !URL.canParse(input)) return null;
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  return /^(?:t\.me|telegram\.org|(?:[a-z0-9-]+\.)*telesco\.pe|(?:[a-z0-9-]+\.)*telegram-cdn\.org|(?:[a-z0-9-]+\.)*cdn-telegram\.org)$/.test(url.hostname)
    ? url.href : null;
}

export async function encodeAvatar(input: unknown) {
  if (typeof input !== 'string' || !input.length || input.length > 900_000 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(input)) {
    throw new BadRequestException('Invalid avatar payload');
  }
  const bytes = Buffer.from(input, 'base64');
  const header = bytes.toString('latin1', 0, 12);
  if (!(header.startsWith('\xff\xd8\xff') || header.startsWith('\x89PNG\r\n\x1a\n') ||
      (header.startsWith('RIFF') && header.endsWith('WEBP')))) {
    throw new BadRequestException('Invalid avatar format');
  }
  try {
    const source = sharp(bytes, { limitInputPixels: 4096 * 4096, failOn: 'warning' });
    const { format, pages } = await source.metadata();
    if (!['jpeg', 'png', 'webp'].includes(format) || (pages ?? 1) > 1) throw new Error();
    const square = await source.autoOrient().resize(512, 512).png().toBuffer();
    const render = (size: number) => sharp(square).resize(size, size).webp({ quality: 82 }).toBuffer();
    const [image, thumbnail] = await Promise.all([render(512), render(96)]);
    return { image, thumbnail };
  } catch {
    throw new BadRequestException('Invalid avatar image');
  }
}
