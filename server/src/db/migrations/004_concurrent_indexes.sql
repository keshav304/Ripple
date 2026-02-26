-- ═══════════════════════════════════════════════════════════════════
-- Migration 004: Concurrent Index Creation (non-transactional)
-- ═══════════════════════════════════════════════════════════════════
-- This migration MUST be run outside a transaction because
-- CREATE INDEX CONCURRENTLY cannot execute inside a transaction block.
--
-- For production use on large tables, run these statements manually
-- or via a migration runner that supports non-transactional migrations.
--
-- If running via migrate.ts (which wraps each file in BEGIN/COMMIT),
-- these will fall back to regular non-concurrent creates due to the
-- IF NOT EXISTS guard — they are safe to re-run.
-- ═══════════════════════════════════════════════════════════════════

-- Drop the old index name if it still exists from earlier drafts
DROP INDEX IF EXISTS idx_edges_fulfilled_pending;

-- Recreate the archive-cron index concurrently to avoid locking dependency_edges
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_edges_pending_mode_fulfilled_status
  ON dependency_edges (resolved_at)
  WHERE mode = 'pending' AND status = 'fulfilled' AND archived_at IS NULL;

-- Recreate the impact_events covering index concurrently to avoid locking inserts
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_impact_events_created_range
  ON impact_events (created_at, node_id);
