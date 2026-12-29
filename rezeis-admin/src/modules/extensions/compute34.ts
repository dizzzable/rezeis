import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Readable } from 'node:stream';

export interface Compute34Limits {
  memoryMiB: number;
  timeoutMs: number;
  concurrency: number;
}

export type Compute34Result =
  | { ok: true; values: number[]; peakPages: number; cpuMs: number; storage?: number[] }
  | { ok: false; reason: 'abi' | 'memory' | 'trap' | 'timeout' | 'busy' | 'unavailable' };

type Call = { args: number[]; count: number; storage?: number[] };
const runner = join(__dirname, 'compute34-worker.cjs');
const MiB = 1024 * 1024;
const recent: number[] = [];
const active = new Map<string, number>();
let running = 0;
const unavailable: Compute34Result = { ok: false, reason: 'unavailable' };

function int32(value: unknown): value is number {
  return typeof value === 'number' && (value | 0) === value;
}

function validStorage(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === 64 && Array.from(value).every(int32);
}

// A multiple of 3 ensures only the final base64 chunk can be padded. Pipe
// backpressure bounds host buffering even if a large guest stalls or times out.
function *encode(modules: readonly Uint8Array[], memoryMiB: number, input?: Call) {
  const operation = input ? { args: input.args, count: input.count, storage: input.storage } : { validateOnly: true };
  yield JSON.stringify({ memoryMiB, ...operation }).slice(0, -1) + ',"modules":[';
  const chunk = 48 * 1024;
  for (const [i, bytes] of modules.entries()) {
    yield i === 0 ? '"' : ',"';
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 0; offset < bytes.length; offset += chunk) {
      yield buffer.toString('base64', offset, Math.min(offset + chunk, bytes.length));
    }
    yield '"';
  }
  yield ']}';
}

function checkedOutput(stdout: string, count: number, limits: Compute34Limits, withStorage: boolean): Compute34Result {
  try {
    const data = JSON.parse(stdout);
    if (data.ok === false && ['abi', 'memory', 'trap'].includes(data.reason)) {
      return { ok: false, reason: data.reason };
    }
    if (data.ok === true && Array.isArray(data.values) && data.values.length === count &&
        (withStorage ? validStorage(data.storage) : data.storage === undefined) &&
        data.values.every(int32) && int32(data.peakPages) && data.peakPages >= 0 &&
        data.peakPages <= limits.memoryMiB * 16 && Number.isFinite(data.cpuMs) && data.cpuMs >= 0) {
      if (data.cpuMs > limits.timeoutMs) return { ok: false, reason: 'timeout' };
      return { ok: true, values: data.values, peakPages: data.peakPages, cpuMs: data.cpuMs,
        ...(withStorage && { storage: data.storage }) };
    }
  } catch { /* Treat malformed runtime diagnostics as infrastructure failure. */ }
  return unavailable;
}

// No input means ABI validation only. Validation and execution share a process
// budget so inspection cannot bypass admission control. No queue or warm state.
export async function execute34(
  modules: readonly Uint8Array[], limits: Compute34Limits, pluginId: string, input?: Call,
): Promise<Compute34Result> {
  const { memoryMiB, timeoutMs, concurrency } = limits;
  if (!int32(memoryMiB) || memoryMiB < 16 || memoryMiB > 128 ||
      !int32(timeoutMs) || timeoutMs < 100 || timeoutMs > 5000 ||
      !int32(concurrency) || concurrency < 1 || concurrency > 3 || !pluginId) return unavailable;
  if (modules.length < 1 || modules.length > 16 ||
      modules.some(m => !(m instanceof Uint8Array) || m.length < 8 || m.length > 10 * MiB) ||
      modules.reduce((n, m) => n + m.length, 0) > 50 * MiB ||
      (input && (!int32(input.count) || input.count < 1 || input.count > 4 ||
      (input.storage !== undefined && !validStorage(input.storage)) ||
      !Array.isArray(input.args) || input.args.length !== 8 || !input.args.every(int32)))) {
    return { ok: false, reason: 'abi' };
  }

  const now = performance.now();
  while (recent.length && recent[0] <= now - 1000) recent.shift();
  const current = active.get(pluginId) ?? 0;
  if (running >= 3 || recent.length >= 20 || current >= concurrency) return { ok: false, reason: 'busy' };
  active.set(pluginId, current + 1);
  recent.push(now);
  running++;
  try {
    return await new Promise<Compute34Result>(resolve => {
      const child = execFile(process.execPath, [
        '--permission', '--allow-fs-read=' + runner, '--max-old-space-size=224',
        '--wasm-max-mem-pages=' + memoryMiB * 16, '--wasm-max-table-size=4096',
        '--wasm-num-compilation-tasks=1', '--no-wasm-tier-up', '--wasm-max-committed-code-mb=64', runner,
      ], {
        env: {}, windowsHide: true, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024,
      }, (error, stdout) => {
        if (error?.killed || performance.now() - now > timeoutMs) return resolve({ ok: false, reason: 'timeout' });
        if (error) return resolve(unavailable);
        resolve(checkedOutput(stdout, input?.count ?? 0, limits, input?.storage !== undefined));
      });
      const stdin = child.stdin;
      if (!stdin) { child.kill('SIGKILL'); return; }
      const payload = Readable.from(encode(modules, memoryMiB, input), { objectMode: false });
      payload.on('error', () => stdin.destroy());
      stdin.on('error', () => { /* Broken pipe during termination, await execFile. */ });
      stdin.once('close', () => payload.destroy());
      payload.pipe(stdin);
    });
  } catch {
    return unavailable;
  } finally {
    running--;
    const remaining = (active.get(pluginId) ?? 1) - 1;
    if (remaining === 0) active.delete(pluginId);
    else active.set(pluginId, remaining);
  }
}
