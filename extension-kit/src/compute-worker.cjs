/* global Buffer, WebAssembly, process */
'use strict';

// Pure compute-v1 ABI. One type (9 x i32 -> i32), one function and one export.
// The only remaining section must be its body. No imports, memory, globals,
// tables, initializers or other host capabilities. Never evaluate package JS.
const header = Buffer.from('0061736d01000000010e0160097f7f7f7f7f7f7f7f7f017f03020100070b0107636f6d7075746500000a', 'hex');

function decode(encoded) {
  if (typeof encoded !== 'string' || encoded.length > 5464) return null;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > 4096 || bytes.toString('base64') !== encoded ||
      !header.equals(bytes.subarray(0, header.length))) return null;
  let offset = header.length;
  const first = bytes[offset++];
  const length = first & 128 ? (first & 127) + bytes[offset++] * 128 : first;
  if (offset + length !== bytes.length || bytes[offset] !== 1 || !WebAssembly.validate(bytes)) return null;
  return bytes;
}

function run(job) {
  const bytes = decode(job.wasm);
  if (!bytes) return null;
  if (job.validateOnly === true) return true;
  if (!Array.isArray(job.args) || job.args.length !== 8 || !job.args.every(Number.isSafeInteger) ||
      !Number.isInteger(job.count) || job.count < 1 || job.count > 4) return null;
  const mod = new WebAssembly.Module(bytes);
  const instance = new WebAssembly.Instance(mod, {});
  return Array.from({ length: job.count }, (_, i) => instance.exports.compute(i, ...job.args));
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  if (input.length > 8192) process.exit(1);
});
process.stdin.on('end', () => {
  try {
    process.stdout.write(JSON.stringify(run(JSON.parse(input))));
  } catch {
    process.stdout.write('null');
  }
});
