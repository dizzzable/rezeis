import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';

import { execute34 } from '../src/modules/extensions/compute34';

import { calculateChain } from '../src/modules/extensions/wasm-registry';
import { defaultWasm } from '../src/modules/extensions/extension-storage';

const limits = { memoryMiB: 16, timeoutMs: 5000, concurrency: 1 };
const input = { count: 2, args: [10, 5, 6, 7, 3, 0, 0, 0] };
const MiB = 1024 * 1024;

// Binary fixtures without a production WAT compiler or guest JS.
function u32(n: number): number[] {
  return n < 128 ? [n] : [128 | (n & 127), ...u32(n >>> 7)];
}

function section(id: number, payload: number[]) {
  return [id, ...u32(payload.length), ...payload];
}

function moduleBytes(options: {
  memory?: number[]; hide?: boolean; body?: number[]; table?: number[];
  start?: boolean; imported?: boolean; arity?: number; pointer?: number[];
} = {}) {
  const { memory, hide, table, start, imported, arity = 9, body = [0x20, 1] } = options;
  const code = [0, ...body, 0x0b];
  const fx = [7, ...Buffer.from('compute'), 0, 0];
  const mem = [6, ...Buffer.from('memory'), 2, 0];
  const state = [10, ...Buffer.from('game_state'), 3, 0];
  const exports = [fx, ...(memory && !hide ? [mem] : []), ...(options.pointer ? [state] : [])];
  return Buffer.from([
    0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [1, 0x60, arity, ...Array(arity).fill(127), 1, 127]),
    ...(imported ? section(2, [1, 1, 97, 1, 98, 0, 0]) : section(3, [1, 0])),
    ...(table ? section(4, [1, 0x70, ...table]) : []),
    ...(memory ? section(5, [1, ...memory]) : []),
    ...(options.pointer ? section(6, [1, ...options.pointer, 0x0b]) : []),
    ...section(7, [exports.length, ...exports.flat()]),
    ...(start ? section(8, [0]) : []),
    ...(imported ? [] : section(10, [1, ...u32(code.length), ...code])),
  ]);
}

it('ships the same isolated SDK and server worker and copies it into Nest builds', () => {
  const file = 'compute34-worker.cjs';
  const base = join(__dirname, '..');
  assert.deepEqual(readFileSync(join(base, 'src/modules/extensions', file)),
    readFileSync(join(base, '../extension-kit/src', file)));
  assert.ok(JSON.parse(readFileSync(join(base, 'nest-cli.json'), 'utf8'))
    .compilerOptions.assets.includes('modules/extensions/' + file));
});

it('preserves parameters, clears unused fields and sums memory peaks of executed modules', async () => {
  // Stage 1 returns a + output index and grows a page per output.
  const a = moduleBytes({
    memory: [1, 1, 8], table: [1, 0, 2],
    body: [0x41, 1, 0x40, 0, 0x1a, 0x20, 1, 0x20, 0, 0x6a],
  });
  // Stage 2 returns previous output 1 + parameter 0 + now-zero field 3.
  const b = moduleBytes({ memory: [1, 2, 2], body: [0x20, 2, 0x20, 5, 0x6a, 0x20, 4, 0x6a] });
  const policy = await execute34([a, b], limits, 'chain');
  assert.ok(policy.ok);
  assert.equal(policy.peakPages, 10);
  const result = await execute34([a, b], limits, 'chain', input);
  assert.ok(result.ok);
  assert.deepEqual(result.values, [14, 14]);
  assert.equal(result.peakPages, 5);
  assert.ok(result.cpuMs >= 0);
});

it('rejects invalid capabilities, unbounded resources and an invalid compute signature', async () => {
  const rejected = [
    moduleBytes({ imported: true }), moduleBytes({ start: true }), moduleBytes({ arity: 8 }),
    moduleBytes({ memory: [0, 1] }), moduleBytes({ memory: [3, 1, 1] }),
    moduleBytes({ memory: [5, 1, 1] }), moduleBytes({ memory: [1, 1, 2], hide: true }),
    moduleBytes({ table: [1, 1, ...u32(4097)] }),
    Buffer.concat([moduleBytes(), Buffer.from(section(13, [1, 0, 0]))]),
    Buffer.concat([moduleBytes(), Buffer.from([0, 128, 128, 128, 128, 128, 0])]),
  ];
  for (const guest of rejected) {
    assert.deepEqual(await execute34([guest], limits, 'invalid'), { ok: false, reason: 'abi' });
  }
  const memory = moduleBytes({ memory: [1, 1, ...u32(129)] });
  assert.deepEqual(await execute34([memory, memory], limits, 'budget'), { ok: false, reason: 'memory' });
});

it('admits up to 16 stages without executing guest code during verification', async () => {
  const trap = moduleBytes({ body: [0] });
  const chain = Array(16).fill(trap);
  const result = await execute34(chain, limits, 'trap');
  assert.ok(result.ok);
  assert.deepEqual(result.values, []);
  assert.deepEqual(await execute34(chain, limits, 'trap', input), { ok: false, reason: 'trap' });
  assert.deepEqual(await execute34([...chain, trap], limits, 'trap'), { ok: false, reason: 'abi' });
  assert.deepEqual(await execute34([Buffer.alloc(10 * MiB + 1)], limits, 'large'), { ok: false, reason: 'abi' });
});

it('kills a loop, refuses overlapping work and releases the permit for the same plugin', async () => {
  const spin = moduleBytes({ body: [3, 0x40, 0x0c, 0, 0x0b, 0x41, 0] });
  const pending = execute34([spin], { ...limits, timeoutMs: 250 }, 'loop', input);
  assert.deepEqual(await execute34([spin], limits, 'loop'), { ok: false, reason: 'busy' });
  assert.deepEqual(await pending, { ok: false, reason: 'timeout' });
  assert.ok((await execute34([moduleBytes()], limits, 'loop', input)).ok);
});

it('streams a full 10 MiB guest over multiple base64 boundaries', async () => {
  const guest = moduleBytes();
  const length = 10 * MiB - guest.length - 5;
  const large = Buffer.concat([guest, Buffer.from([0, ...u32(length)]), Buffer.alloc(length)]);
  const result = await execute34([large], limits, 'large', input);
  assert.ok(result.ok);
  assert.deepEqual(result.values, [10, 10]);
});

it('drops in-flight results and does not apply stale counters after revocation or a policy change', async () => {
  const guest = moduleBytes();
  const sha256 = createHash('sha256').update(guest).digest('hex');
  const pkg = {
    manifest: { version: '1.0.0' },
    ui: { compute: { inputs: [{ min: 1, max: 10 }], parameters: [], outputs: [{}] } },
    index: { modules: [{ offset: 0, bytes: guest.length, sha256 }] },
  };
  const row = { id: 'local', extensionId: 'org.example.test', generation: 1, enabled: true };
  for (const stage of ['read', 'revoke', 'policy']) {
    let locks = 0;
    let launches = 0;
    let policy = 1;
    const db = {
      extensionPackageLimits: { findUniqueOrThrow: async () => ({ wasm: defaultWasm, revision: policy }) },
      extensionPackagePart: { findUnique: async () => ({ data: guest }) },
      extensionInstallation: { findFirst: async () => {
        if (stage === 'read' || (locks && stage === 'revoke')) return null;
        return { id: row.id, wasmUsage: null };
      } },
      $transaction: async (cb: (tx: unknown) => Promise<boolean>) => {
        launches++;
        if (stage === 'policy') policy++;
        return cb(db);
      },
      $executeRaw: async () => { locks++; },
      extensionWasmUsage: { upsert: () => assert.fail('stale counter') },
    };
    assert.equal(await calculateChain(db as never, row as never, pkg as never, [5], []), null);
    assert.equal(launches, stage === 'read' ? 0 : 1);
    assert.equal(locks, launches);
  }
});

it('passes private slots through mixed stages and preserves the 3.4 output contract without storage', async () => {
  const pointer = [127, 0, 0x41, 0];
  const addOne = moduleBytes({
    pointer, memory: [1, 1, 2],
    body: [
      0x41, 0, 0x41, 0, 0x28, 2, 0, 0x41, 1, 0x6a, 0x36, 2, 0, // ++slot0
      0x41, 1, 0x40, 0, 0x1a, // grow once, replacing the memory buffer
      0x20, 1,
    ],
  });
  const reader = moduleBytes({ pointer, memory: [1, 1, 1], body: [0x41, 0, 0x28, 2, 0] });
  const storage = Array(64).fill(-2147483648);
  storage[0] = 40;
  storage[63] = 2147483647;
  const result = await execute34([addOne, moduleBytes(), reader], limits, 'game', { ...input, storage });
  assert.ok(result.ok);
  assert.deepEqual(result.values, [42, 42]);
  assert.deepEqual(result.storage, [42, ...storage.slice(1)]);
  assert.equal(storage[0], 40);
  const old = await execute34([reader], limits, 'formula', input);
  assert.ok(old.ok);
  assert.deepEqual(old.values, [0, 0]);
  assert.equal('storage' in old, false);
});

it('bounds game_state to 256 bytes of its own memory with a fixed global i32 address', async () => {
  const storage = Array(64).fill(-2147483648);
  const request = { ...input, storage, count: 4 };
  const last = [127, 0, 0x41, ...u32(65536 - 256)];
  const end = moduleBytes({
    memory: [1, 1, 2], pointer: last, body: [0x23, 0, 0x28, 2, ...u32(252)],
  });
  const result = await execute34([end], limits, 'tail', request);
  assert.ok(result.ok);
  assert.deepEqual(result.storage, storage);
  assert.deepEqual(result.values, Array(4).fill(-2147483648));
  for (const guest of [
    moduleBytes({ pointer: [127, 0, 0x41, 0] }),
    moduleBytes({ memory: [1, 0, 2], pointer: [127, 0, 0x41, 0] }),
    moduleBytes({ memory: [1, 1, 2], pointer: [127, 0, 0x41, ...u32(65536 - 255)] }),
    moduleBytes({ memory: [1, 1, 2], pointer: [127, 0, 0x41, 127] }),
    moduleBytes({ memory: [1, 1, 2], pointer: [127, 1, 0x41, 0] }),
    moduleBytes({ memory: [1, 1, 2], pointer: [125, 0, 0x43, 0, 0, 0, 0] }),
  ]) assert.deepEqual(await execute34([guest], limits, 'invalid-state', request), { ok: false, reason: 'abi' });
  for (const invalid of [storage.slice(1), [...storage, 0], Array(64),
    [2147483648, ...storage.slice(1)], [-2147483649, ...storage.slice(1)], [1.5, ...storage.slice(1)]]) {
    assert.deepEqual(await execute34([end], limits, 'slots', { ...input, storage: invalid }), { ok: false, reason: 'abi' });
  }
});
