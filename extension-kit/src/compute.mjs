import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import init from 'wabt';

const wabt = await init();
const worker = fileURLToPath(new URL('./compute-worker.cjs', import.meta.url));

export function compile(source) {
  const module = wabt.parseWat('logic.wat', source);
  try {
    module.validate();
    return Buffer.from(module.toBinary({}).buffer).toString('base64');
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

export function calculate(program, inputs, overrides = []) {
  if (!Array.isArray(inputs) || inputs.length !== program.inputs.length || inputs.some((n, i) =>
    !Number.isInteger(n) || n < program.inputs[i].min || n > program.inputs[i].max)) return null;
  const parameters = program.parameters.map(p => overrides.find(o => o.key === p.key)?.value ?? p.initial);
  const args = Array.from({ length: 8 }, (_, i) => (i < 4 ? inputs[i] : parameters[i - 4]) ?? 0);
  const results = evaluate({ wasm: program.wasm, args, count: program.outputs.length });
  if (!Array.isArray(results) || results.length !== program.outputs.length ||
      results.some((n, i) => !Number.isInteger(n) || (program.outputs[i].labels && !program.outputs[i].labels[n]))) return null;
  return { results };
}
