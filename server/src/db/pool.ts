import pg from 'pg';
import { config } from '../config/index.js';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: config.db.connectionString,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

let poolErrorCount = 0;
const POOL_ERROR_THRESHOLD = 5;
const POOL_ERROR_WINDOW_MS = 60_000;
let poolErrorWindowStart = Date.now();

pool.on('error', (err) => {
  console.error('Unexpected database pool error:', err);
  const now = Date.now();
  if (now - poolErrorWindowStart > POOL_ERROR_WINDOW_MS) {
    poolErrorCount = 0;
    poolErrorWindowStart = now;
  }
  poolErrorCount++;
  if (poolErrorCount >= POOL_ERROR_THRESHOLD) {
    console.error(`Pool error threshold (${POOL_ERROR_THRESHOLD}) exceeded within ${POOL_ERROR_WINDOW_MS}ms window. Initiating graceful shutdown.`);
    // Emit SIGTERM to trigger the app-level shutdown handler (index.ts)
    // which gracefully stops cron jobs, the event bus, Fastify, and the pool.
    process.kill(process.pid, 'SIGTERM');
  }
});

/** Run a single query against the pool */
export async function query<T extends pg.QueryResultRow = any>(
  text: string,
  params?: any[]
): Promise<pg.QueryResult<T>> {
  return pool.query<T>(text, params);
}

/** Get a client for transactions */
export async function getClient(): Promise<pg.PoolClient> {
  return pool.connect();
}

/** Run a callback inside a transaction */
export async function transaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
  const client = await getClient();
  let rollbackFailed = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      rollbackFailed = true;
      console.error('ROLLBACK failed during transaction error handling:', rollbackErr);
    }
    throw err;
  } finally {
    client.release(rollbackFailed);
  }
}

export async function closePool(): Promise<void> {
  await pool.end();
}
