import 'reflect-metadata';

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdateBrandingSettingsDto } from '../src/modules/settings/dto/update-branding-settings.dto';
import { BrandingAssetUploadService } from '../src/modules/settings/services/branding-asset-upload.service';
import {
  mergeBrandingSettings,
  readBrandingSettings,
} from '../src/modules/settings/utils/branding-settings.util';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const MP4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypisom', 'latin1'), Buffer.alloc(16)]);
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(16)]);
const MOV = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypqt  ', 'latin1'), Buffer.alloc(16)]);

describe('authBackground in the branding settings', () => {
  it('is none on every installation that never set it', () => {
    assert.deepEqual(readBrandingSettings(null).authBackground, { kind: 'none', url: null });
    assert.deepEqual(readBrandingSettings({}).authBackground, { kind: 'none', url: null });
  });

  it('keeps an uploaded still or clip, and an https address', () => {
    const upload = { kind: 'video', url: '/uploads/branding/0a1b2c.mp4' };
    assert.deepEqual(readBrandingSettings({ authBackground: upload }).authBackground, upload);
    const remote = { kind: 'image', url: 'https://cdn.example.com/entry.jpg' };
    assert.deepEqual(readBrandingSettings({ authBackground: remote }).authBackground, remote);
  });

  it('falls back to none for a kind without a usable address, never to a broken background', () => {
    for (const block of [
      { kind: 'image', url: 'http://cdn.example.com/a.jpg' },
      { kind: 'video', url: 'data:video/mp4;base64,AAAA' },
      { kind: 'image', url: '/uploads/branding/../../etc/passwd' },
      { kind: 'image', url: null },
      { kind: 'gif', url: 'https://cdn.example.com/a.gif' },
      { kind: 'none', url: 'https://cdn.example.com/a.jpg' },
    ]) {
      assert.deepEqual(readBrandingSettings({ authBackground: block }).authBackground, { kind: 'none', url: null }, JSON.stringify(block));
    }
  });

  it('is replaced whole by a save, and a save without it leaves it as it was', () => {
    const existing = { authBackground: { kind: 'video', url: '/uploads/branding/clip.webm' } };
    const replaced = mergeBrandingSettings({ existing, patch: { authBackground: { kind: 'none', url: null } } });
    assert.deepEqual(readBrandingSettings(replaced).authBackground, { kind: 'none', url: null });
    const untouched = mergeBrandingSettings({ existing, patch: { fontFamily: 'Inter' } });
    assert.deepEqual(readBrandingSettings(untouched).authBackground, existing.authBackground);
  });

  it('refuses an unsafe address with a 400 instead of storing it', async () => {
    const accept = plainToInstance(UpdateBrandingSettingsDto, { authBackground: { kind: 'image', url: '/uploads/branding/a1.webp' } });
    assert.equal((await validate(accept)).length, 0);
    const none = plainToInstance(UpdateBrandingSettingsDto, { authBackground: { kind: 'none', url: null } });
    assert.equal((await validate(none)).length, 0);
    const unsafe = plainToInstance(UpdateBrandingSettingsDto, { authBackground: { kind: 'image', url: 'javascript:alert(1)' } });
    assert.notEqual((await validate(unsafe)).length, 0);
  });
});

describe('BrandingAssetUploadService.persistAuthBackground', () => {
  let dir: string;
  let service: BrandingAssetUploadService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'branding-auth-bg-'));
    process.env.BRANDING_UPLOADS_DIR = dir;
    service = new BrandingAssetUploadService();
    await service.onModuleInit();
  });

  afterEach(async () => {
    delete process.env.BRANDING_UPLOADS_DIR;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('stores a clip by what its bytes are, whatever the picker said', async () => {
    const mp4 = await service.persistAuthBackground({ buffer: MP4, originalName: 'loop.mp4', mimeType: 'application/octet-stream' });
    assert.equal(mp4.kind, 'video');
    assert.match(mp4.url, /^\/uploads\/branding\/[0-9a-f]{32}\.mp4$/);
    const webm = await service.persistAuthBackground({ buffer: WEBM, originalName: 'loop.webm', mimeType: 'video/webm' });
    assert.equal(webm.kind, 'video');
    assert.match(webm.url, /\.webm$/);
    const stored = await fs.readFile(join(dir, mp4.url.split('/').pop() ?? ''));
    assert.deepEqual(stored, MP4);
  });

  it('stores a still as an image', async () => {
    const still = await service.persistAuthBackground({ buffer: PNG, originalName: 'bg.png', mimeType: 'image/png' });
    assert.equal(still.kind, 'image');
    assert.match(still.url, /\.png$/);
  });

  it('refuses a QuickTime clip, an empty file and anything that is neither', async () => {
    await assert.rejects(service.persistAuthBackground({ buffer: MOV, originalName: 'a.mov', mimeType: 'video/quicktime' }));
    await assert.rejects(service.persistAuthBackground({ buffer: Buffer.alloc(0), originalName: 'a.png', mimeType: 'image/png' }));
    await assert.rejects(
      service.persistAuthBackground({ buffer: Buffer.from('hello'), originalName: 'a.txt', mimeType: 'text/plain' }),
    );
  });
});
