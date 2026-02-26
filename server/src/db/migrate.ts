import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './pool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function migrate() {
  console.log('Running migrations...');

  // Create migrations tracking table if not exists
  await pool.query(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL UNIQUE,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  // Read migration files
  const migrationsDir = path.join(__dirname, 'migrations');
  const files = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort();

  // Check which have been applied
  const { rows: applied } = await pool.query('SELECT name FROM _migrations');
  const appliedSet = new Set(applied.map(r => r.name));

  for (const file of files) {
    if (appliedSet.has(file)) {
      console.log(`  ✓ ${file} (already applied)`);
      continue;
    }

    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');

    // Detect non-transactional migrations (e.g. CREATE INDEX CONCURRENTLY)
    // via the "-- migrate: no-transaction" directive in the file header.
    const noTransaction = /^--\s*migrate:\s*no-transaction/m.test(sql);

    if (noTransaction) {
      // Run each statement outside a transaction so CONCURRENTLY works.
      // Split on semicolons, filtering out empty/comment-only fragments.
      const statements = sql
        .split(/;\s*$/m)
        .map(s => s.trim())
        .filter(s => s.length > 0 && !/^--/.test(s.replace(/\s+/g, ' ')));
      try {
        for (const stmt of statements) {
          await pool.query(stmt);
        }
        await pool.query('INSERT INTO _migrations (name) VALUES ($1)', [file]);
        console.log(`  ✓ ${file} (applied, no-transaction)`);
      } catch (err) {
        console.error(`  ✗ ${file} FAILED (no-transaction):`, err);
        throw err;
      }
    } else {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO _migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        console.log(`  ✓ ${file} (applied)`);
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackErr) {
          console.error(`  ✗ ${file} ROLLBACK FAILED:`, rollbackErr);
        }
        console.error(`  ✗ ${file} FAILED:`, err);
        throw err;
      } finally {
        client.release();
      }
    }
  }

  console.log('Migrations complete.');
  await pool.end();
}

migrate().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
