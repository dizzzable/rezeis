import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BotFlowMediaType } from '@prisma/client';

import {
  SCREEN_BANNER_MEDIA_TYPES,
  detectScreenMedia,
} from '../src/modules/bot-flow/services/bot-flow-screen.service';

/**
 * The set of media a screen banner may be saved as. The panel's upload form
 * takes images and video, `detectScreenMedia` decides the stored `mediaType`,
 * and the cabinet's `screen-banner.ts` must render every value it can produce.
 * This spec is the list both sides agree on (the cabinet side is checked in
 * reiwa) — a value the panel can save and the bot cannot draw would be a banner
 * that exists only in the panel.
 */
describe('screen banner media set', () => {
  const bufferWith = (...bytes: ReadonlyArray<number>): Buffer => Buffer.from(bytes);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(8),
  ]);
  const jpeg = bufferWith(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(4)]);
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(8)]);
  const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(4)]);
  const webm = bufferWith(0x1a, 0x45, 0xdf, 0xa3, 0x00);
  // RIFF at 0, AVI at 8: `RIFF____AVI `.
  const avi = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('AVI '), Buffer.alloc(4)]);

  it('is exactly PHOTO, ANIMATION and VIDEO', () => {
    assert.deepEqual([...SCREEN_BANNER_MEDIA_TYPES], [
      BotFlowMediaType.PHOTO,
      BotFlowMediaType.ANIMATION,
      BotFlowMediaType.VIDEO,
    ]);
  });

  it('detects every accepted kind and nothing else', () => {
    const rows: ReadonlyArray<readonly [string, Buffer, BotFlowMediaType, string]> = [
      ['png', png, BotFlowMediaType.PHOTO, '.png'],
      ['jpeg', jpeg, BotFlowMediaType.PHOTO, '.jpg'],
      ['webp', webp, BotFlowMediaType.PHOTO, '.webp'],
      ['gif', gif, BotFlowMediaType.ANIMATION, '.gif'],
      ['mp4', mp4, BotFlowMediaType.VIDEO, '.mp4'],
      ['webm', webm, BotFlowMediaType.VIDEO, '.webm'],
      ['avi', avi, BotFlowMediaType.VIDEO, '.avi'],
    ];
    for (const [name, buffer, mediaType, extension] of rows) {
      const detected = detectScreenMedia(buffer);
      assert.ok(detected, `${name} is not recognised`);
      assert.equal(detected.mediaType, mediaType, name);
      assert.equal(detected.extension, extension, name);
      assert.ok(
        SCREEN_BANNER_MEDIA_TYPES.includes(detected.mediaType),
        `${name} produced a mediaType outside the declared set`,
      );
    }
  });

  it('refuses what it cannot name: empty, text and a PDF all detect as null', () => {
    for (const buffer of [
      Buffer.alloc(0),
      Buffer.from('not an image at all'),
      Buffer.from('%PDF-1.7\n'),
      // A RIFF container that is neither WEBP nor AVI.
      Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(4)]),
    ]) {
      assert.equal(detectScreenMedia(buffer), null);
    }
  });
});
