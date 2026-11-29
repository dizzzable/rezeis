import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { PlanSecondPartDto } from '../src/modules/plans/dto/plan-second-part.dto';
import {
  assertSecondPartSquadsApart,
  normalizeCreatePlanInput,
} from '../src/modules/plans/services/plans-admin.normalizers';
import {
  readPlanSecondPart,
  secondPartColumns,
  serializePlanSecondPart,
} from '../src/modules/plans/utils/plan-second-part.util';
import type { CreatePlanDto } from '../src/modules/plans/dto/create-plan.dto';

const BYPASS = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 100,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
} as const;

describe('the second part of a plan', () => {
  it('is read back as stored, and none for a plan of one part', () => {
    assert.deepEqual(readPlanSecondPart(BYPASS), BYPASS);
    assert.equal(readPlanSecondPart(null), null);
    assert.equal(readPlanSecondPart({}), null);
  });

  it('reaches a subscription as two columns written together: the part as issued and its effective limit', () => {
    assert.deepEqual(secondPartColumns(readPlanSecondPart(BYPASS)), { secondPart: { ...BYPASS }, secondTrafficLimit: 100 });
    assert.deepEqual(secondPartColumns(readPlanSecondPart({ ...BYPASS, trafficLimit: null })), {
      secondPart: { ...BYPASS, trafficLimit: null },
      secondTrafficLimit: null,
    });
    // A plan of one part clears both.
    assert.deepEqual(secondPartColumns(null), { secondPart: Prisma.DbNull, secondTrafficLimit: null });
  });

  it('is unlimited without a positive whole limit', () => {
    assert.equal(readPlanSecondPart({ ...BYPASS, trafficLimit: null })?.trafficLimit, null);
    assert.equal(readPlanSecondPart({ ...BYPASS, trafficLimit: 0 })?.trafficLimit, null);
  });

  it('is no second part at all without a squad or a label to show', () => {
    assert.equal(readPlanSecondPart({ ...BYPASS, internalSquads: [] }), null);
    assert.equal(readPlanSecondPart({ ...BYPASS, serverLabel: '   ' }), null);
    assert.equal(readPlanSecondPart({ ...BYPASS, primaryLabel: 'x'.repeat(25) }), null);
  });

  it('is written as JSON, and as a database NULL when the plan has one part', () => {
    assert.deepEqual(serializePlanSecondPart(readPlanSecondPart(BYPASS)), BYPASS);
    assert.equal(serializePlanSecondPart(null), Prisma.DbNull);
  });

  it('is validated by the API: a squad, two labels and which part the app shows', async () => {
    assert.equal((await validate(plainToInstance(PlanSecondPartDto, BYPASS))).length, 0);
    assert.equal((await validate(plainToInstance(PlanSecondPartDto, { ...BYPASS, trafficLimit: null }))).length, 0);
    for (const broken of [
      { ...BYPASS, internalSquads: [] },
      { ...BYPASS, trafficLimit: 1.5 },
      { ...BYPASS, serverLabel: '' },
      { ...BYPASS, shownInApp: 'both' },
    ]) {
      assert.notEqual((await validate(plainToInstance(PlanSecondPartDto, broken))).length, 0, JSON.stringify(broken));
    }
  });

  it('refuses a squad that is in both parts', () => {
    const base = {
      name: 'Безлимит + обходы',
      type: 'BOTH',
      availability: 'ALL',
      deviceLimit: 3,
      durations: [],
    } as unknown as CreatePlanDto;
    const apart = normalizeCreatePlanInput({ ...base, internalSquads: ['squad-main'], secondPart: { ...BYPASS, internalSquads: ['squad-bypass'] } } as unknown as CreatePlanDto);
    assert.doesNotThrow(() => assertSecondPartSquadsApart(apart));
    const shared = normalizeCreatePlanInput({ ...base, internalSquads: ['squad-main', 'squad-bypass'], secondPart: { ...BYPASS } } as unknown as CreatePlanDto);
    assert.throws(() => assertSecondPartSquadsApart(shared), BadRequestException);
  });
});
