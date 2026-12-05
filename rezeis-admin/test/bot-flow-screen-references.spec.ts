import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ConflictException } from '@nestjs/common';
import { BotFlowStatus } from '@prisma/client';

import { BotFlowScreenService } from '../src/modules/bot-flow/services/bot-flow-screen.service';

/**
 * Deleting a screen: who points at it, and the refusal.
 *
 * `targetScreenId` is a shortId string with no foreign key, so nothing in the
 * database stopped a delete from leaving every button that names the screen
 * dangling — the bot answered those «Меню обновилось». The service now counts
 * the three places a reference can live before it deletes.
 */
function service(options: {
  readonly flowButtons?: number;
  readonly menuButtons?: number;
  readonly notificationTargets?: ReadonlyArray<string>;
} = {}) {
  const deleted: string[] = [];
  const prisma = {
    botFlowScreen: {
      findUnique: async () => ({
        id: 'screen-1',
        shortId: 'sc_help',
        name: 'help',
        flowId: 'flow-1',
        status: BotFlowStatus.DRAFT,
      }),
      delete: async ({ where }: { where: { id: string } }) => {
        deleted.push(where.id);
        return where;
      },
    },
    botFlow: {
      findUnique: async () => ({ status: BotFlowStatus.DRAFT }),
    },
    botFlowButton: {
      count: async () => options.flowButtons ?? 0,
    },
    botButton: {
      count: async () => options.menuButtons ?? 0,
    },
    notificationTemplate: {
      findMany: async () =>
        (options.notificationTargets ?? []).map((target) => ({
          buttons: [{ labelRu: 'Кнопка', kind: 'callback', target }],
        })),
    },
  };
  return { service: new BotFlowScreenService(prisma as never), deleted };
}

describe('a screen’s references', () => {
  it('counts flow buttons, main-menu buttons and notification callbacks, and sums them', async () => {
    const { service: svc } = service({
      flowButtons: 2,
      menuButtons: 1,
      notificationTargets: ['screen:sc_help', 'sc_help', 'menu:main', 'screen:other'],
    });
    const references = await svc.referencesOf('screen-1');
    assert.equal(references.shortId, 'sc_help');
    assert.equal(references.flowButtons, 2);
    assert.equal(references.menuButtons, 1);
    // Two of the four callbacks name this screen (`screen:<id>` and the bare id).
    assert.equal(references.notificationButtons, 2);
    assert.equal(references.total, 5);
  });

  it('deletes without a question when nothing points at the screen', async () => {
    const { service: svc, deleted } = service();
    await svc.deleteScreen('screen-1');
    assert.deepEqual(deleted, ['screen-1']);
  });

  it('refuses a referenced delete, naming every place, until force is given', async () => {
    const { service: svc, deleted } = service({ flowButtons: 1, menuButtons: 1 });
    await assert.rejects(svc.deleteScreen('screen-1'), ConflictException);
    assert.deepEqual(deleted, [], 'nothing is deleted while a reference remains');
    await svc.deleteScreen('screen-1', { force: true });
    assert.deepEqual(deleted, ['screen-1']);
  });

  it('still refuses to touch a published version, references or not', async () => {
    const published = new BotFlowScreenService({
      botFlowScreen: { findUnique: async () => ({ flowId: 'flow-1' }) },
      botFlow: { findUnique: async () => ({ status: BotFlowStatus.PUBLISHED }) },
    } as never);
    await assert.rejects(published.deleteScreen('screen-1', { force: true }));
  });
});
