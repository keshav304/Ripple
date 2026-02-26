-- ═══════════════════════════════════════════════════════════════════
-- Migration 004: Concurrent Index Creation (non-transactional)
-- ═══════════════════════════════════════════════════════════════════
-- This migration MUST be run outside a transaction because
-- CREATE INDEX CONCURRENTLY cannot execute inside a transaction block.
-- PostgreSQL will raise an error (not silently fall back) if you
-- attempt CONCURRENTLY inside BEGIN/COMMIT.
--
-- migrate.ts detects the "-- migrate: no-transaction" directive below
-- and executes this file without a BEGIN/COMMIT wrapper.  The
-- migration-tracking INSERT runs in its own auto-commit statement
-- after all SQL in this file succeeds.
--
-- If a CONCURRENTLY statement fails midway, the migration will NOT
-- be recorded in _migrations, so it is safe to re-run.  However,
-- a failed CONCURRENTLY may leave an INVALID index behind — check
-- pg_stat_user_indexes and DROP any invalid indexes before retrying.
--
-- migrate: no-transaction
-- ═══════════════════════════════════════════════════════════════════

-- Drop the old index name if it still exists from earlier drafts
DROP INDEX CONCURRENTLY IF EXISTS idx_edges_fulfilled_pending;

-- Drop any potentially INVALID indexes left behind by a previously failed
-- CREATE INDEX CONCURRENTLY.  IF NOT EXISTS would silently skip creation
-- when an invalid index with the same name exists, leaving a broken index
-- in place.  DROP INDEX CONCURRENTLY is safe here because migrate.ts runs
-- this file non-transactionally (each statement in its own auto-commit).
DROP INDEX CONCURRENTLY IF EXISTS idx_edges_pending_mode_fulfilled_status;
DROP INDEX CONCURRENTLY IF EXISTS idx_impact_events_created_range;

-- Recreate the archive-cron index concurrently to avoid locking dependency_edges
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_edges_pending_mode_fulfilled_status
  ON dependency_edges (resolved_at)
  WHERE mode = 'pending' AND status = 'fulfilled' AND archived_at IS NULL;

-- Recreate the impact_events covering index concurrently to avoid locking inserts
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_impact_events_created_range
  ON impact_events (created_at, node_id);
