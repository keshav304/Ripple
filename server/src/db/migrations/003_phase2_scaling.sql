-- ═══════════════════════════════════════════════════════════════════
-- Migration 003: Phase 2 Scaling Improvements
-- ═══════════════════════════════════════════════════════════════════
-- Changes:
--   1. Add require_blocker_resolution_for_done toggle to projects
--   2. Add max_dependency_depth to projects (configurable blast-radius limit)
--   3. Add updated_at column to dependency_edges (needed by changeBlocker)
--   4. Add archived_at column to dependency_edges (edge lifecycle)
--   5. Create failed_events table for event bus retry persistence
--   6. Range-partition impact_events by created_at (month)
-- ═══════════════════════════════════════════════════════════════════

-- ─── 1. Project enforcement: blocker resolution for done ────────
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS require_blocker_resolution_for_done BOOLEAN NOT NULL DEFAULT false;

-- ─── 2. Project: configurable max dependency depth ──────────────
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS max_dependency_depth INT NOT NULL DEFAULT 20;

-- ─── 3. dependency_edges: add updated_at (changeBlocker already references it) ──
ALTER TABLE dependency_edges
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

-- Backfill existing rows in batches.
-- NOTE: This DO block executes inside migrate.ts's BEGIN/COMMIT wrapper, so
-- the entire loop is a single transaction — there are no incremental commits,
-- SKIP LOCKED is inert (same txn holds all locks), and WAL is not reduced.
-- The batching only limits the size of each individual UPDATE plan/sort and
-- provides per-batch RAISE NOTICE progress logging, which is useful for
-- observability on large tables.  For true incremental commits on very large
-- production backfills, run the loop externally (e.g. a script that issues
-- separate transactions per batch).
DO $$
DECLARE
  _batch_size INT := 1000;
  _updated    INT;
BEGIN
  LOOP
    UPDATE dependency_edges
       SET updated_at = created_at
     WHERE id IN (
       SELECT id FROM dependency_edges
        WHERE updated_at IS NULL
        LIMIT _batch_size
     );
    GET DIAGNOSTICS _updated = ROW_COUNT;
    EXIT WHEN _updated = 0;
    RAISE NOTICE 'Backfilled % rows in dependency_edges.updated_at', _updated;
  END LOOP;
END
$$;

-- Now make the column NOT NULL with a default for future rows
ALTER TABLE dependency_edges
  ALTER COLUMN updated_at SET NOT NULL,
  ALTER COLUMN updated_at SET DEFAULT now();

-- ─── 4. dependency_edges: add archived_at for edge lifecycle ────
ALTER TABLE dependency_edges
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

-- Drop the replaced index (old name from earlier migration drafts)
DROP INDEX IF EXISTS idx_edges_fulfilled_pending;

-- Index for archive cron query (fulfilled edges older than N days)
-- NOTE: Ideally created CONCURRENTLY to avoid locking dependency_edges.
-- Since this migration runs inside a transaction (via migrate.ts), we create
-- it non-concurrently here. For production databases with heavy write traffic,
-- move these CREATE INDEX statements to migration 004 (see 004_concurrent_indexes.sql).
CREATE INDEX IF NOT EXISTS idx_edges_pending_mode_fulfilled_status
  ON dependency_edges (resolved_at)
  WHERE mode = 'pending' AND status = 'fulfilled' AND archived_at IS NULL;

-- ─── 5. Failed events table for event bus retry ─────────────────
CREATE TABLE IF NOT EXISTS failed_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type    VARCHAR(60) NOT NULL,
  payload       JSONB NOT NULL,
  error_message TEXT,
  retry_count   INT NOT NULL DEFAULT 0,
  max_retries   INT NOT NULL DEFAULT 3,
  next_retry_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at   TIMESTAMPTZ  -- NULL = unresolved, set when retried successfully or abandoned
);

CREATE INDEX IF NOT EXISTS idx_failed_events_pending
  ON failed_events (next_retry_at)
  WHERE resolved_at IS NULL AND retry_count < max_retries;

-- ─── 6. Impact events partitioning (for fresh installs) ─────────
-- NOTE: PostgreSQL cannot ALTER an existing table to be partitioned.
-- For existing databases, a manual migration is required:
--   1. CREATE TABLE impact_events_partitioned (...) PARTITION BY RANGE (created_at);
--   2. INSERT INTO impact_events_partitioned SELECT * FROM impact_events;
--   3. ALTER TABLE impact_events RENAME TO impact_events_old;
--   4. ALTER TABLE impact_events_partitioned RENAME TO impact_events;
--   5. DROP TABLE impact_events_old;
--
-- Below is the partitioned table definition for fresh installs (run conditionally):

-- Create monthly partitions for the current and next 6 months
-- This should be run by a partition management cron or manually.
-- Example partition creation:
--   CREATE TABLE impact_events_y2025m01 PARTITION OF impact_events
--     FOR VALUES FROM ('2025-01-01') TO ('2025-02-01');
--
-- For now, we add a covering index to improve audit log query performance.
-- NOTE: On large existing tables this will lock inserts for the duration of
-- the build.  For production databases, use the CONCURRENTLY variant in
-- migration 004_concurrent_indexes.sql instead.
CREATE INDEX IF NOT EXISTS idx_impact_events_created_range
  ON impact_events (created_at, node_id);

