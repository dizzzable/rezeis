/* global Buffer, WebAssembly, process */
'use strict';

// This entry point runs only in a disposable, permission-restricted process.
// No guest-controlled path, JS, environment, imports or ambient host functions.
const MiB = 1024 * 1024;
const header = Buffer.from('0061736d01000000', 'hex');
const fail = reason => ({ ok: false, reason });
function requireValid(value) {
  if (!value) throw new Error('ABI');
}

function reader(bytes) {
  let pos = 0;
  function take(n) {
    requireValid(n <= bytes.length - pos);
    pos += n;
    return bytes.subarray(pos - n, pos);
  }
  function byte() {
    requireValid(pos < bytes.length);
    return bytes[pos++];
  }
  function uint(max = 0xffffffff) {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const n = byte();
      value += (n & 127) * 2 ** shift;
      requireValid(value <= max);
      if (!(n & 128)) return value;
    }
    throw new Error('LEB128');
  }
  return { take, byte, uint, done: () => pos === bytes.length };
}

function signature(section) {
  const valid = new Set();
  const count = section.uint(8192);
  for (let i = 0; i < count; i++) {
    // Only ordinary functions with numeric arguments, no GC/user heap types.
    requireValid(section.byte() === 0x60);
    const params = section.take(section.uint(128));
    const results = section.take(section.uint(16));
    for (const list of [params, results]) {
      requireValid(list.every(b => b >= 0x7c && b <= 0x7f));
    }
    if (params.length === 9 && params.every(b => b === 0x7f) &&
        results.length === 1 && results[0] === 0x7f) valid.add(i);
  }
  requireValid(section.done());
  return valid;
}

// Check declarations before compiling. The engine is still the authoritative
// verifier for section order, references, instructions, types and bounds.
function inspect(bytes) {
  const file = reader(bytes);
  requireValid(file.take(8).equals(header));
  let types;
  let compute;
  let memory;
  let exported = false;
  const funcs = [];
  let sections = 0;
  while (!file.done()) {
    requireValid(++sections <= 256);
    const id = file.byte();
    const s = reader(file.take(file.uint()));
    switch (id) {
      case 0: break; // custom sections
      case 1: types = signature(s); break;
      case 3: {
        const n = s.uint(16384);
        for (let i = 0; i < n; i++) funcs.push(s.uint());
        requireValid(s.done());
        break;
      }
      case 4: {
        // At most one bounded 32-bit funcref table, for indirect calls.
        requireValid(s.uint() === 1 && s.byte() === 0x70 && s.uint() === 1);
        s.uint(4096);
        s.uint(4096);
        requireValid(s.done());
        break;
      }
      case 5: {
        // Require an explicit maximum. Reject shared, memory64, custom
        // page sizes and multi-memory before creating any instance.
        requireValid(s.uint() === 1 && s.uint() === 1);
        const initial = s.uint();
        memory = s.uint();
        requireValid(initial <= memory && s.done());
        break;
      }
      case 6: s.uint(4096); break; // globals
      case 7: {
        const n = s.uint(256);
        for (let i = 0; i < n; i++) {
          const name = s.take(s.uint(256)).toString('utf8');
          const kind = s.byte();
          const index = s.uint();
          if (name === 'compute' && kind === 0) compute = index;
          if (name === 'memory') {
            requireValid(kind === 2 && index === 0);
            exported = true;
          }
        }
        requireValid(s.done());
        break;
      }
      case 9: case 11: case 12: s.uint(4096); break; // elements/data
      case 10: s.uint(16384); break;
      default: throw new Error('Section'); // imports, start, tags, unknown
    }
  }
  requireValid(types && compute !== undefined && types.has(funcs[compute]));
  requireValid((memory !== undefined) === exported);
  return memory ?? 0;
}

// Validate the exported type with V8, including mutability (JS .value alone
// cannot distinguish 0.0f from 0i32). This fixed type witness contains no
// functions or code: (module (import "a" "b" (global i32))). It receives the
// guest export only. The guest itself always has an empty import namespace.
function stateOffset(pointer, memory) {
  if (!(pointer instanceof WebAssembly.Global) || !(memory instanceof WebAssembly.Memory)) return null;
  try {
    const witness = new WebAssembly.Module(Buffer.from('0061736d0100000002080101610162037f00', 'hex'));
    new WebAssembly.Instance(witness, { a: { b: pointer } });
  } catch { return null; }
  const offset = pointer.value;
  return offset >= 0 && offset <= memory.buffer.byteLength - 256 ? offset : null;
}

function run(job) {
  const { args, count, modules, memoryMiB, validateOnly, storage } = job;
  if (storage !== undefined) {
    requireValid(validateOnly !== true && Array.isArray(storage) && storage.length === 64 &&
      storage.every(n => (n | 0) === n));
  }
  requireValid(Number.isInteger(memoryMiB) && memoryMiB >= 16 && memoryMiB <= 128);
  requireValid(Array.isArray(modules) && modules.length && modules.length <= 16);
  if (validateOnly !== true) {
    requireValid(Array.isArray(args) && args.length === 8 && args.every(x => (x | 0) === x));
    requireValid(Number.isInteger(count) && count >= 1 && count <= 4);
  }
  let pages = 0;
  let total = 0;
  const binaries = [];
  for (const encoded of modules) {
    requireValid(typeof encoded === 'string' && encoded.length <= 4 * Math.ceil(10 * MiB / 3));
    const bytes = Buffer.from(encoded, 'base64');
    total += bytes.length;
    requireValid(bytes.length <= 10 * MiB && total <= 50 * MiB && bytes.toString('base64') === encoded);
    pages += inspect(bytes);
    if (pages > memoryMiB * 16) return fail('memory');
    binaries.push(bytes);
  }
  const compiled = binaries.map(bytes => new WebAssembly.Module(bytes));
  // No instances during inspection. Return the declared ceiling for policy checks.
  let peakPages = validateOnly === true ? pages : 0;
  let values = [];
  if (validateOnly !== true) {
    try {
      let fields = args;
      for (const module of compiled) {
        const guest = new WebAssembly.Instance(module, Object.create(null)).exports;
        const { compute, memory } = guest;
        let offset;
        if (storage !== undefined && Object.hasOwn(guest, 'game_state')) {
          offset = stateOffset(guest.game_state, memory);
          if (offset === null) return fail('abi');
          const block = Buffer.from(memory.buffer, offset, 256);
          for (let i = 0; i < 64; i++) block.writeInt32LE(storage[i], i * 4);
        }
        values = Array.from({ length: count }, (_, i) => compute(i, ...fields));
        if (offset !== undefined) {
          // A successful memory.grow may have detached the previous buffer.
          const block = Buffer.from(memory.buffer, offset, 256);
          for (let i = 0; i < 64; i++) storage[i] = block.readInt32LE(i * 4);
        }
        // wasm32 memory cannot shrink. Sum the final high-water marks.
        if (memory) peakPages += memory.buffer.byteLength / 65536;
        fields = Array.from({ length: 8 }, (_, i) => i < 4 ? values[i] ?? 0 : args[i]);
      }
    } catch { return fail('trap'); }
  }
  const { user, system } = process.cpuUsage();
  return { ok: true, values, peakPages, cpuMs: (user + system) / 1000, ...(storage && { storage }) };
}

// Canonical base64 plus bounded JSON metadata. Stdin is the sole data input.
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  if (input.length > Math.ceil(50 * MiB * 4 / 3) + 4096) process.exit(1);
});
process.stdin.on('end', () => {
  try {
    const job = JSON.parse(input);
    input = '';
    // Even 64 signed minima + 4 signed outputs fit the legacy 1 KiB pipe.
    const response = JSON.stringify(run(job));
    requireValid(Buffer.byteLength(response) <= 1024);
    process.stdout.write(response);
  } catch {
    process.stdout.write(JSON.stringify(fail('abi')));
  }
});
