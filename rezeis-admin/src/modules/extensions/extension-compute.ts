import { execFile } from 'node:child_process';
import { join } from 'node:path';

import { ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';

import { invalid, type NoticePackage } from './extension-package';

type Compute = Extract<NonNullable<NoticePackage['ui']['compute']>, { wasm: string }>;
type Job = { wasm: string } & ({ validateOnly: true } | { args: number[]; count: number });
const runner = join(__dirname, 'compute-worker.cjs');
const recent: number[] = [];
let running = 0;

// Bound both concurrent children and launch rate per API process. No waiting queue.
// Only the fixed helper path is executable. Package data travels through stdin.
async function execute(job: Job): Promise<unknown> {
  const now = Date.now();
  while (recent.length && recent[0] <= now - 1000) recent.shift();
  if (running >= 3 || recent.length >= 20) throw new ServiceUnavailableException('Extension runtime busy');
  recent.push(now);
  running++;
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const child = execFile(process.execPath, [
        '--permission', '--allow-fs-read=' + runner, '--max-old-space-size=32', runner,
      ], {
        env: {}, windowsHide: true, timeout: 1500, killSignal: 'SIGKILL', maxBuffer: 1024,
      }, (error, stdout) => {
        if (error) return reject(new ServiceUnavailableException('Extension runtime unavailable'));
        try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
      });
      child.stdin?.on('error', () => { /* Completion is reported by execFile. */ });
      child.stdin?.end(JSON.stringify(job));
    });
  } finally {
    running--;
  }
}

export async function verifyProgram(wasm: string) {
  if (await execute({ wasm, validateOnly: true }) !== true) invalid('ui.json/compute/wasm', 'ABI');
}

export function accepts(field: { min: number; max: number }, value: number) {
  return Number.isInteger(value) && value >= field.min && value <= field.max;
}

export async function runCompute(program: Compute, inputs: number[], parameters: number[]) {
  if (inputs.length !== program.inputs.length || parameters.length !== program.parameters.length ||
      inputs.some((value, i) => !accepts(program.inputs[i], value)) ||
      parameters.some((value, i) => !accepts(program.parameters[i], value))) return null;
  const args = Array.from({ length: 8 }, (_, i) => (i < 4 ? inputs[i] : parameters[i - 4]) ?? 0);
  const raw = await execute({ wasm: program.wasm, args, count: program.outputs.length });
  const result = z.array(z.int32()).length(program.outputs.length).safeParse(raw);
  if (!result.success || result.data.some((value, i) => {
    const labels = program.outputs[i].labels;
    return labels && (value < 0 || value >= labels.length);
  })) return null;
  return result.data;
}
