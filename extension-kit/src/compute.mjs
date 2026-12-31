import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// The app-only installation deliberately omits the WAT compiler. A missing
// optional package must not prevent inspection of a ready-made archive.
const compiler = await import('wabt').catch(error => {
  if (error?.code === 'ERR_MODULE_NOT_FOUND' && error.message.includes("'wabt'")) return null;
  throw error;
});
const wabt = compiler ? await compiler.default() : null;
export const compilerAvailable = !!wabt;
const worker = fileURLToPath(new URL('./compute-worker.cjs', import.meta.url));
const worker34 = fileURLToPath(new URL('./compute34-worker.cjs', import.meta.url));

export function compile(source) {
  return compileBinary(source, 'logic.wat').toString('base64');
}

export function compileBinary(source, path) {
  if (!wabt) throw new Error('Для WAT выполните npm ci. Run npm ci to compile WAT.');
  const module = wabt.parseWat(path, source);
  try {
    module.validate();
    return Buffer.from(module.toBinary({}).buffer);
  } finally {
    module.destroy();
  }
}

export function evaluate(job) {
  const child = spawnSync(process.execPath, [
    '--permission', '--allow-fs-read=' + worker, '--max-old-space-size=32', worker,
  ], {
    env: {}, windowsHide: true, timeout: 1500, killSignal: 'SIGKILL', maxBuffer: 1024,
    input: JSON.stringify(job), encoding: 'utf8',
  });
  if (child.status !== 0 || child.error) return null;
  try { return JSON.parse(child.stdout); } catch { return null; }
}

// Offline checks use the same permission boundary and maximum quotas as the host.
export function evaluate34(modules, job) {
  const child = spawnSync(process.execPath, [
    '--permission', '--allow-fs-read=' + worker34, '--max-old-space-size=224',
    '--wasm-max-mem-pages=2048', '--wasm-max-table-size=4096', '--wasm-num-compilation-tasks=1',
    '--no-wasm-tier-up', '--wasm-max-committed-code-mb=64', worker34,
  ], {
    env: {}, windowsHide: true, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 1024,
    input: JSON.stringify({ ...job, modules: modules.map(b => b.toString('base64')), memoryMiB: 128 }),
    encoding: 'utf8',
  });
  if (child.status !== 0 || child.error) return null;
  try { return JSON.parse(child.stdout); } catch { return null; }
}

export function calculate(program, inputs, overrides = [], binaries = []) {
  if (!Array.isArray(inputs) || inputs.length !== program.inputs.length || inputs.some((n, i) =>
    !Number.isInteger(n) || n < program.inputs[i].min || n > program.inputs[i].max)) return null;
  const parameters = program.parameters.map(p => overrides.find(o => o.key === p.key)?.value ?? p.initial);
  const args = Array.from({ length: 8 }, (_, i) => (i < 4 ? inputs[i] : parameters[i - 4]) ?? 0);
  const job = { args, count: program.outputs.length };
  const results = program.modules ? evaluate34(binaries, job)?.values : evaluate({ wasm: program.wasm, ...job });
  if (!Array.isArray(results) || results.length !== program.outputs.length ||
      results.some((n, i) => !Number.isInteger(n) || (program.outputs[i].labels && !program.outputs[i].labels[n]))) return null;
  return { results };
}
