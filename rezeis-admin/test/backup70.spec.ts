import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chunk70, download70, upload70 } from '../src/modules/extensions/backup70';

test('a completed download immediately frees the slot but live transfers stay exclusive', async () => {
  const part = Buffer.from('data');
  for (let i = 0; i < 3; i++) {
    const { stream } = await download70('first', async file => {
      await file.writeFile(part);
      return part.length;
    });
    const restore = async () => { /* simulate a successful restore */ };
    const input = { total: part.length, offset: 0 };
    await assert.rejects(upload70('other', input, part, restore));
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), part);
    assert.deepEqual(await upload70('other', input, part, restore), { complete: true, offset: part.length });
  }
});

test('a live upload rejects competing chunks and releases its slot after a failed restore', async () => {
  const input = { total: chunk70 + 1, offset: 0 };
  const restore = async () => { throw Error('intentional test failure'); };
  const first = await upload70('owner', input, Buffer.alloc(chunk70), restore);
  assert.ok(first.token);
  const last = { ...input, token: first.token, offset: first.offset };
  await assert.rejects(upload70('other', last, Buffer.alloc(1), restore), /EXTENSION_STORAGE_REJECTED/);
  const results = await Promise.allSettled([0,1].map(() => upload70('owner', last, Buffer.alloc(1), restore)));
  assert.deepEqual(results.map(r => r.status === 'rejected' && r.reason.message).sort(),
    ['EXTENSION_STORAGE_REJECTED','intentional test failure']);
  await upload70('other', { total: 1, offset: 0 }, Buffer.alloc(1), async () => undefined);
});
