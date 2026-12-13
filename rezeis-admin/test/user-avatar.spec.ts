import assert from 'node:assert/strict';
import { it } from 'node:test';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import sharp from 'sharp';

import { InternalUserEdgeService } from '../src/modules/internal-user/services/internal-user-edge.service';
import { encodeAvatar, telegramPhotoUrl } from '../src/modules/internal-user/utils/user-avatar';

it('creates two square WebP photos without source metadata and rejects unsupported input', async () => {
  const raw = await sharp({ create: { width: 800, height: 600, channels: 3, background: 'blue' } })
    .jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const result = await encodeAvatar(raw.toString('base64'));
  for (const [bytes, size] of [[result.image, 512], [result.thumbnail, 96]] as const) {
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.width, size);
    assert.equal(meta.height, size);
    assert.equal(meta.format, 'webp');
    assert.equal(meta.exif, undefined);
  }
  for (const input of ['A'.repeat(900001), Buffer.from('<svg/>').toString('base64'), '/9j/']) {
    await assert.rejects(encodeAvatar(input), BadRequestException);
  }
});

it('keeps uploads ahead of Telegram, applies operator controls and respects unlinking', async () => {
  const url = 'https://t.me/i/userpic/320/demo.jpg';
  assert.equal(telegramPhotoUrl('https://t.me.example.org/photo'), null);
  const policy = { avatarPhotos: true, avatarUpload: true, avatarTelegram: true };
  const avatar = { image: Buffer.from('large'), thumbnail: Buffer.from('small') };
  const user = { id: 'demo', telegramId: 42n as bigint | null, avatar };
  const service = new InternalUserEdgeService({
    user: { findUnique: async () => user },
    userAvatar: {
      upsert: async ({ update }: { update: object }) => Object.assign(avatar, update),
      updateMany: async ({ data }: { data: object }) => Object.assign(avatar, data),
    },
  } as never, { getBrandingSettings: async () => policy } as never, {} as never, {} as never, {} as never);
  await service.syncTelegramPhoto('42', url);
  assert.equal((await service.getAvatar('42', false)).src, 'data:image/webp;base64,c21hbGw=');
  assert.equal((await service.getAvatar('42', true)).src, 'data:image/webp;base64,bGFyZ2U=');
  policy.avatarUpload = false;
  await assert.rejects(service.saveAvatar('42', 'anything'), ForbiddenException);
  assert.equal((await service.saveAvatar('42', null)).src, url);
  policy.avatarTelegram = false;
  assert.equal((await service.getAvatar('42', true)).src, null);
  policy.avatarTelegram = true;
  user.telegramId = null;
  assert.equal((await service.getAvatar('cmphfcr6i007v01jg0lcu653h', true)).src, null);
});
