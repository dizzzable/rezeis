import pg from 'pg';
import { createService } from './service.mjs';

async function main() {
  const { SDK60_DB_APP: password, SDK60_WEBHOOK: webhookKey, SDK60_READER: readToken, SDK60_LOOKUP: lookupKey } = process.env;
  if (!password || !/^[a-zA-Z0-9_=-]{32,128}$/.test(password) || password === webhookKey || password === readToken || password === lookupKey)
    throw new Error('Invalid credentials');
  const pool = new pg.Pool({ host: 'db', port: 5432, database: 'developer', user: 'sidecar', password,
    max: 4, connectionTimeoutMillis: 1000, statement_timeout: 1500, idle_in_transaction_session_timeout: 4000 });
  pool.on('error', () => console.warn('Database unavailable'));
  let runtime;
  try { runtime = await createService({ pool, webhookKey, readToken, lookupKey }); }
  catch (error) { await pool.end(); throw error; }
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await runtime.close();
    await pool.end();
  };
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => stop().catch(() => { process.exitCode = 1; }));
  runtime.server.listen(8080, '0.0.0.0');
}
main().catch(() => { console.error('Sidecar startup failed'); process.exitCode = 1; });
