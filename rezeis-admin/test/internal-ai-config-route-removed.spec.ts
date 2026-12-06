import 'reflect-metadata';

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { INestApplication, type Type } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AdminSafeExceptionFilter } from '../src/common/filters/admin-safe-exception.filter';
import { AiConfigModule } from '../src/modules/ai-config/ai-config.module';
import { AiConfigService } from '../src/modules/ai-config/services/ai-config.service';
import { AiInstructionService } from '../src/modules/ai-config/services/ai-instruction.service';
import { AiLearningService } from '../src/modules/ai-config/services/ai-learning.service';
import { AdminJwtAuthGuard } from '../src/modules/auth/guards/admin-jwt-auth.guard';
import { InternalAdminAuthGuard } from '../src/modules/auth/guards/internal-admin-auth.guard';
import { RbacGuard } from '../src/modules/rbac/guards/rbac.guard';

/**
 * The cabinet's AI-config channel is gone
 * ═══════════════════════════════════════
 * `GET /api/internal/ai-config/settings` returned `AiConfigService.getSettings()`
 * — the provider settings with the API key DECRYPTED — to anything holding an
 * internal token, and `GET /api/internal/ai-config/instructions` the active
 * instructions. The only caller, the cabinet's AI chat, was retired in reiwa
 * v0.9.7.58 («one support — no separate AI chat»); after that the cabinet kept
 * a client nobody called. A route that hands out a live secret with no caller
 * is pure exposure, so the owner had it deleted (06.12.2026) together with the
 * cabinet's client. The key and the instructions are still read in-process by
 * the ticket assistant and the panel's sandbox.
 *
 * The app below is built from the controllers `AiConfigModule` REALLY
 * registers, with every guard opened and the services answering with a
 * canary: re-register an internal controller in the module and the first test
 * gets a 200 carrying the canary instead of a 404.
 */

const CANARY_KEY = 'sk-canary-must-never-leave-the-panel';

describe('the internal AI-config channel is gone', () => {
  let app: INestApplication;
  const calls: string[] = [];

  before(async () => {
    const controllers = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AiConfigModule) as Type[];
    const record =
      (name: string, value: unknown) =>
      async (): Promise<unknown> => {
        calls.push(name);
        return value;
      };
    const moduleRef = await Test.createTestingModule({
      controllers,
      providers: [
        {
          provide: AiConfigService,
          useValue: {
            getSettings: record('getSettings', { apiKey: CANARY_KEY }),
            getSettingsMasked: record('getSettingsMasked', { apiKey: '••••' }),
          },
        },
        {
          provide: AiInstructionService,
          useValue: {
            getPublicInstructions: record('getPublicInstructions', [{ content: CANARY_KEY }]),
            listAll: record('listAll', []),
          },
        },
        { provide: AiLearningService, useValue: {} },
      ],
    })
      .overrideGuard(AdminJwtAuthGuard)
      .useValue({ canActivate: (): boolean => true })
      .overrideGuard(RbacGuard)
      .useValue({ canActivate: (): boolean => true })
      .overrideGuard(InternalAdminAuthGuard)
      .useValue({ canActivate: (): boolean => true })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('/api');
    app.useGlobalFilters(new AdminSafeExceptionFilter());
    await app.init();
  });

  after(async () => {
    await app.close();
  });

  it('answers 404 to both reads an old cabinet would send, and reads nothing', async () => {
    calls.length = 0;
    for (const path of ['/api/internal/ai-config/settings', '/api/internal/ai-config/instructions']) {
      const response = await request(app.getHttpServer()).get(path);
      assert.equal(response.status, 404, `${path} → ${response.status} ${response.text}`);
      assert.equal((response.body as { errorCode?: string }).errorCode, 'NOT_FOUND');
      assert.ok(!response.text.includes(CANARY_KEY), `${path} leaked the canary`);
    }
    assert.deepEqual(calls, []);
  });

  it('still serves the admin screen its masked settings', async () => {
    // The control: the same app does route, so the 404s above mean "no such
    // route", not "nothing is mounted".
    calls.length = 0;
    const response = await request(app.getHttpServer()).get('/api/admin/ai-config');
    assert.equal(response.status, 200, response.text);
    assert.deepEqual(response.body, { apiKey: '••••' });
    assert.deepEqual(calls, ['getSettingsMasked']);
  });

  it('is named nowhere in src/ any more — no controller, no route', () => {
    const SRC = join(__dirname, '..', 'src');
    const files = (function walk(directory: string): string[] {
      return readdirSync(directory).flatMap((entry) => {
        const path = join(directory, entry);
        return statSync(path).isDirectory() ? walk(path) : path.endsWith('.ts') ? [path] : [];
      });
    })(SRC);
    const naming = files
      .filter((file) => /InternalAiConfigController|internal-ai-config\.controller|'internal\/ai-config'/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file).split(sep).join('/'));
    assert.deepEqual(naming, []);
  });
});
