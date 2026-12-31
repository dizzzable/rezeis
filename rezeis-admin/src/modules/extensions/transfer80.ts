import { createHash, randomUUID } from 'node:crypto';
import { chunk70, maximum70, export70 } from './backup70';
import { derived80, open80, seal80 } from './private80';
import { reject50, type Tx50 } from './storage50-schema';

type Owner = { id: string; tokenVersion: number };
type Scope = { actor: Owner; id: string; generation: number };
type Transfer = { token: string; total: number; pos: number; fingerprint: string };
function binding(s: Scope, key: string) {
  return derived80(key, 'owner', [s.actor.id, s.actor.tokenVersion, s.id, s.generation]).toString('hex');
}

// Called under lockRegistry, after fresh DEV, generation and disabled checks.
// The first chunk identifies a unique encrypted export across browser reloads.
// No file names, bearer tokens or subscriber data in the browser's storage.
export async function stage80(
  tx: Tx50,
  key: string,
  scope: Scope,
  input: {
    total: number;
    offset: number;
    token?: string;
    reset?: boolean;
  },
  bytes: Buffer,
) {
  const { id, generation } = scope;
  const { total, offset } = input;
  if (
    total < 44 ||
    total > maximum70 ||
    offset < 0 ||
    offset >= total ||
    offset % chunk70 ||
    bytes.length !== Math.min(chunk70, total - offset) ||
    !!offset !== !!input.token
  )
    reject50();
  const owner = binding(scope, key);
  await tx.$executeRaw`DELETE FROM extension_transfers80 WHERE expires_at <= now()`;
  let [job] = await tx.$queryRaw<Transfer[]>`SELECT token,total,position_bytes AS pos,fingerprint
    FROM extension_transfers80 WHERE owner_hash = ${owner} FOR UPDATE`;
  if (!offset) {
    if (bytes.subarray(0, 8).toString() !== 'RZX70DB1') reject50();
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (!input.reset && job && job.total === total && job.fingerprint === digest)
      return { token: job.token, offset: job.pos, ready: job.pos === total };
    await tx.$executeRaw`DELETE FROM extension_transfers80 WHERE installation_id = ${id} AND
      (generation <> ${generation} OR owner_hash = ${owner})`;
    const [active] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM extension_transfers80`;
    if (active.n >= 2) reject50();
    job = { token: randomUUID(), total, pos: 0, fingerprint: digest };
    await tx.$executeRaw`INSERT INTO extension_transfers80
      (token,owner_hash,installation_id,generation,total,fingerprint,expires_at)
      VALUES (${job.token},${owner},${id},${generation},${total},${digest},now()+interval '10 minutes')`;
  }
  if (
    !job ||
    job.fingerprint.startsWith('out:') ||
    job.pos !== offset ||
    job.total !== total ||
    (offset && input.token !== job.token)
  )
    reject50();
  const payload = seal80(derived80(key, 'chunk', [owner, job.token, offset, total]), bytes);
  await tx.$executeRaw`INSERT INTO extension_chunks80(token,start_byte,payload) VALUES (${job.token},${offset},${payload})`;
  const pos = offset + bytes.length;
  await tx.$executeRaw`UPDATE extension_transfers80 SET position_bytes=${pos},expires_at=now()+interval '10 minutes'
    WHERE token=${job.token}`;
  return { token: job.token, offset: pos, ready: pos === total };
}

export async function reader80(tx: Tx50, key: string, scope: Scope, token: string) {
  const owner = binding(scope, key);
  const [job] = await tx.$queryRaw<{ total: number }[]>`SELECT total FROM extension_transfers80
    WHERE owner_hash=${owner} AND token=${token} AND fingerprint NOT LIKE 'out:%' AND position_bytes=total AND expires_at>now() FOR UPDATE`;
  if (!job) reject50();
  const size = job.total;
  const digest = createHash('sha256');
  let cache: Buffer | undefined,
    at = -1;
  return {
    async stat() {
      return { size };
    },
    // The archive reader consumes each chunk once, sequentially. Compare
    // with the entire selected file, even when resuming a staged upload.
    fingerprint() {
      return digest.digest('hex');
    },
    async read(bytes: Buffer, start: number, length: number, offset: number) {
      let n = 0;
      while (n < length) {
        const pos = offset + n;
        const base = pos - (pos % chunk70);
        if (at !== base || !cache) {
          const [row] = await tx.$queryRaw<{ payload: Uint8Array }[]>`SELECT payload FROM extension_chunks80
            WHERE token=${token} AND start_byte=${base}`;
          if (!row) reject50();
          cache = open80(derived80(key, 'chunk', [owner, token, base, size]), row.payload);
          if (cache.length !== Math.min(chunk70, size - base)) reject50();
          digest.update(createHash('sha256').update(cache).digest());
          at = base;
        }
        const take = Math.min(length - n, cache.length - (pos - base));
        if (take <= 0) reject50();
        cache.copy(bytes, start + n, pos - base, pos - base + take);
        n += take;
      }
      return { bytesRead: n };
    },
  };
}

// A sealed snapshot can be served by any API instance. No filesystem path
// or raw export key crosses a process boundary. A completed restore and a
// download cannot be confused, even for the same actor and revision.
export async function export80(tx: Tx50, key: string, scope: Scope) {
  const { id, generation } = scope;
  const owner = binding(scope, key);
  await tx.$executeRaw`DELETE FROM extension_transfers80 WHERE expires_at<=now() OR
    (installation_id=${id} AND generation<>${generation})`;
  const [prior] = await tx.$queryRaw<{ token: string; total: number; fingerprint: string }[]>`
    SELECT token,total,fingerprint FROM extension_transfers80
    WHERE owner_hash=${owner} AND fingerprint LIKE 'out:%' FOR UPDATE`;
  if (prior) return { token: prior.token, total: prior.total, digest: prior.fingerprint.slice(4) };
  const [active] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM extension_transfers80`;
  if (active.n >= 2) reject50();
  const token = randomUUID();
  await tx.$executeRaw`INSERT INTO extension_transfers80
    (token,owner_hash,installation_id,generation,total,fingerprint,expires_at)
    VALUES (${token},${owner},${id},${generation},${maximum70},'out:',now()+interval '10 minutes')`;
  const buffer = Buffer.alloc(chunk70);
  const digest = createHash('sha256');
  let at = 0,
    used = 0;
  async function flush() {
    const part = buffer.subarray(0, used);
    digest.update(createHash('sha256').update(part).digest());
    const payload = seal80(derived80(key, 'download', [owner, token, at]), part);
    await tx.$executeRaw`INSERT INTO extension_chunks80(token,start_byte,payload) VALUES(${token},${at},${payload})`;
    at += used;
    used = 0;
  }
  const total = await export70(tx, id, key, {
    async writeFile(bytes) {
      let pos = 0;
      while (pos < bytes.length) {
        const size = Math.min(bytes.length - pos, chunk70 - used);
        bytes.copy(buffer, used, pos, pos + size);
        pos += size;
        used += size;
        if (used === chunk70) await flush();
      }
    },
  });
  if (used) await flush();
  if (total !== at) reject50();
  const hash = digest.digest('hex');
  await tx.$executeRaw`UPDATE extension_transfers80 SET total=${total},position_bytes=${total},
    fingerprint=${'out:' + hash},expires_at=clock_timestamp()+interval '10 minutes' WHERE token=${token}`;
  return { token, total, digest: hash };
}

export async function part80(tx: Tx50, key: string, scope: Scope, token: string, offset: number) {
  const owner = binding(scope, key);
  if (offset < 0 || offset % chunk70) reject50();
  const [job] = await tx.$queryRaw<{ total: number }[]>`UPDATE extension_transfers80
    SET expires_at=now()+interval '10 minutes'
    WHERE owner_hash=${owner} AND token=${token} AND fingerprint LIKE 'out:%' AND expires_at>now() RETURNING total`;
  if (!job || offset >= job.total) reject50();
  const [r] = await tx.$queryRaw<{ payload: Uint8Array }[]>`SELECT payload FROM extension_chunks80
    WHERE token=${token} AND start_byte=${offset}`;
  if (!r) reject50();
  const part = open80(derived80(key, 'download', [owner, token, offset]), r.payload);
  if (part.length !== Math.min(chunk70, job.total - offset)) reject50();
  return part;
}
