import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpdateBrandingSettingsDto } from '../src/modules/settings/dto/update-branding-settings.dto';
import { extractUpdatedBrandingFields } from '../src/modules/settings/services/settings.service';
import {
  mergeBrandingSettings,
  readBrandingSettings,
  toCabinetBranding,
} from '../src/modules/settings/utils/branding-settings.util';
import { defaultStudio, defaultTrack, isMotionStudio } from '../src/modules/settings/utils/motion-studio';

function dto(value: unknown) {
  return plainToInstance(UpdateBrandingSettingsDto, { motionStudio: value });
}

test('motion settings pass the actual DTO, write gate, merge and cabinet projection', () => {
  const studio = defaultStudio();
  studio.create.effects = ['iris', 'particles', 'glass'];
  studio.remove.effects = ['domino'];
  studio.rules.push({
    planId: 'vip',
    device: 'mobile',
    origin: 'purchase',
    kind: 'create',
    track: defaultTrack(),
  });
  const patch = dto(studio);
  assert.deepEqual(validateSync(patch, { whitelist: true, forbidNonWhitelisted: true }), []);
  assert.deepEqual(extractUpdatedBrandingFields(patch), ['motionStudio']);
  const stored = mergeBrandingSettings({ existing: {}, patch: { motionStudio: studio } });
  const changed = mergeBrandingSettings({ existing: stored, patch: { brandName: 'New' } });
  assert.deepEqual(toCabinetBranding(readBrandingSettings(changed)).motionStudio, studio);
  assert.deepEqual(readBrandingSettings({ motionStudio: { version: 9 } }).motionStudio, defaultStudio());
  assert.deepEqual(readBrandingSettings({}).motionStudio, defaultStudio());
});

test('motion rejects mixed catalogs, executable input, unknown fields and invalid budgets', () => {
  for (const fields of [
    { durationMs: 100000 },
    { durationMs: -1 },
    { particles: 721 },
    { intensity: NaN },
    { glow: 101 },
    { color: 'url(https://example.test/)' },
    { effects: ['dust'] },
    { effects: ['iris', 'iris'] },
    { effects: ['classic', 'none'] },
    { effects: [] },
    { script: 'x' },
  ]) {
    const value = { ...defaultStudio(), create: { ...defaultTrack(), ...fields } };
    assert(!isMotionStudio(value));
    assert(validateSync(dto(value)).some((error) => error.property === 'motionStudio'));
  }
  for (const value of [
    null,
    [],
    { ...defaultStudio(), rules: Array(51).fill({}) },
    { ...defaultStudio(), quality: 4 },
  ]) {
    assert(validateSync(dto(value)).some((error) => error.property === 'motionStudio'));
  }
});

test('interface effects are bounded and independent of the Studio v1 rules', () => {
  const values = { buttons: 'soft', dialogs: 'theme', routes: 'off', navigation: 'off', numbers: 'expressive', confirmation: 'soft' } as const;
  const patch = plainToInstance(UpdateBrandingSettingsDto, { interfaceMotion: values });
  assert.deepEqual(validateSync(patch, { whitelist: true, forbidNonWhitelisted: true }), []);
  assert.deepEqual(extractUpdatedBrandingFields(patch), ['interfaceMotion']);
  const before = defaultStudio();
  before.create.effects = ['iris'];
  const stored = mergeBrandingSettings({ existing: { motionStudio: before }, patch: { interfaceMotion: values } });
  const result = toCabinetBranding(readBrandingSettings(stored));
  assert.deepEqual(result.interfaceMotion, values);
  assert.deepEqual(result.motionStudio, before);
  for (const bad of [null, {}, { ...values, script: 'x' }, { ...values, routes: 'url(test)' }]) {
    assert(validateSync(plainToInstance(UpdateBrandingSettingsDto, { interfaceMotion: bad })).some(e => e.property === 'interfaceMotion'));
  }
});
