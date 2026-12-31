import { createHash } from 'node:crypto';

// Only the operator's reviewed image contains SQL. The webhook can't choose
// a database, a table, a column, an expression or a migration.
const migrations = [
  `CREATE TABLE sidecar.inbox (
    id uuid PRIMARY KEY,
    fingerprint text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX inbox_received ON sidecar.inbox(received_at);
  CREATE TABLE sidecar.daily (
    day date NOT NULL,
    event varchar(32) NOT NULL,
    route varchar(32) NOT NULL,
    total bigint NOT NULL CHECK (total > 0),
    PRIMARY KEY (day, event, route)
  );`,
  `CREATE TABLE sidecar.work (
    id text PRIMARY KEY, source text NOT NULL, payload jsonb NOT NULL,
    run_at timestamptz NOT NULL DEFAULT now(),
    attempts int NOT NULL DEFAULT 0, finished timestamptz
  );
  CREATE INDEX work_ready ON sidecar.work(run_at) WHERE finished IS NULL AND attempts < 5;
  CREATE TABLE sidecar.summary (
    day date PRIMARY KEY, events bigint NOT NULL, refreshed timestamptz NOT NULL
  );`,
];

async function transaction(pool, fn) {
  const db = await pool.connect();
  let discard = false;
  try {
    await db.query('BEGIN');
    const result = await fn(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => { discard = true; });
    throw error;
  } finally { db.release(discard); }
}

export async function migrate(pool) {
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(5000100)');
    await db.query(`CREATE TABLE IF NOT EXISTS sidecar.migrations (
      version integer PRIMARY KEY, digest text NOT NULL
    )`);
    const { rows } = await db.query('SELECT version, digest FROM sidecar.migrations ORDER BY version');
    if (rows.length > migrations.length) throw new Error('Unsupported newer schema');
    for (const [i, sql] of migrations.entries()) {
      const digest = createHash('sha256').update(sql).digest('hex');
      if (rows[i]) {
        if (rows[i].version !== i + 1 || rows[i].digest !== digest) throw new Error('Migration changed');
        continue;
      }
      await db.query(sql);
      await db.query('INSERT INTO sidecar.migrations (version,digest) VALUES ($1,$2)', [i + 1, digest]);
    }
  });
}

export async function accept(pool, message, body) {
  return transaction(pool, async db => {
    const fingerprint = createHash('sha256').update(body).digest('hex');
    const { rowCount } = await db.query(`INSERT INTO sidecar.inbox (id,fingerprint)
      VALUES ($1,$2) ON CONFLICT (id) DO NOTHING`, [message.id, fingerprint]);
    if (!rowCount) {
      const existing = await db.query('SELECT fingerprint FROM sidecar.inbox WHERE id=$1', [message.id]);
      return { status: existing.rows[0]?.fingerprint === fingerprint ? 200 : 409 };
    }
    await db.query('INSERT INTO sidecar.work(id,source,payload) VALUES ($1,$2,$3)',
      [message.id, 'event', { day: message.at.slice(0, 10), event: message.event, route: message.route,
        ...(message.reverses && { reverses: message.reverses, reversal: message.reversal }) }]);
    // Both delivery and aggregate commit, or neither does.
    const { rows } = await db.query(`INSERT INTO sidecar.daily (day,event,route,total)
      VALUES ($1,$2,$3,1) ON CONFLICT (day,event,route)
      DO UPDATE SET total=sidecar.daily.total+1
      RETURNING day::text, event, route, total::text`,
    [message.at.slice(0, 10), message.event, message.route]);
    return { status: 201, record: rows[0] };
  });
}

export async function counts(pool) {
  const result = await pool.query(`SELECT day::text, event, route, total::text FROM sidecar.daily
    ORDER BY day DESC, event, route LIMIT 100`);
  return result.rows;
}

export async function prune(pool) {
  await pool.query(`DELETE FROM sidecar.work WHERE finished < now() - interval '9 days'
    OR (attempts>=5 AND run_at < now() - interval '30 days')`);
  await pool.query('DELETE FROM sidecar.summary WHERE day < current_date - 90');
  await pool.query(`DELETE FROM sidecar.inbox WHERE received_at < now() - interval '8 days'`);
  await pool.query(`DELETE FROM sidecar.daily WHERE day < current_date - 90`);
}

// A worker can be restarted between any two transactions. SQL effects and
// completion commit together. Never call external services from this block.
export async function rollup(db, { day }) {
  await db.query('SELECT pg_advisory_xact_lock(60,hashtext($1))', [day]);
  await db.query(`INSERT INTO sidecar.summary(day,events,refreshed)
    SELECT $1::date, coalesce(sum(total),0), now() FROM sidecar.daily WHERE day = $1::date
    ON CONFLICT(day) DO UPDATE SET events=excluded.events, refreshed=excluded.refreshed`, [day]);
}

export async function processNext(pool, handler = rollup) {
  return transaction(pool, async db => {
    const { rows: [job] } = await db.query(`SELECT * FROM sidecar.work
      WHERE run_at<=now() AND finished IS NULL AND attempts<5
      ORDER BY run_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!job) return false;
    await db.query('SAVEPOINT effect');
    try {
      await handler(db, job.payload, job.id);
      await db.query('UPDATE sidecar.work SET finished=now() WHERE id=$1', [job.id]);
    } catch {
      await db.query('ROLLBACK TO effect');
      await db.query(`UPDATE sidecar.work SET attempts=attempts+1,
        run_at=now()+ interval '10 seconds' * power(2,attempts) WHERE id=$1`, [job.id]);
    }
    return true;
  });
}

// Reconcile the previous 7 UTC dates after a restart. Deduplication lives
// in the database, and late event deliveries trigger another recalculation.
export async function schedule(pool) {
  await pool.query(`INSERT INTO sidecar.work(id,source,payload)
    SELECT 'rollup-'||day, 'timer', jsonb_build_object('day', day)
    FROM (SELECT (now() AT TIME ZONE 'UTC')::date - n AS day FROM generate_series(1,7) n) days
    ON CONFLICT(id) DO NOTHING`);
}

export async function jobs(pool) {
  const { rows } = await pool.query(`SELECT source,
    count(*) FILTER(WHERE finished IS NOT NULL) AS done,
    count(*) FILTER(WHERE finished IS NULL AND attempts>=5) AS failed,
    count(*) FILTER(WHERE finished IS NULL AND attempts<5) AS pending
    FROM sidecar.work GROUP BY source ORDER BY source`);
  return rows;
}
