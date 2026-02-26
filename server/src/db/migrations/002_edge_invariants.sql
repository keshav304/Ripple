-- ═══════════════════════════════════════════════════════════════════
-- Migration 002: Edge State Machine Invariants & Performance Indexes
-- ═══════════════════════════════════════════════════════════════════

-- ─── Partial indexes for CTE performance ────────────────────────
-- The recursive cycle‑detection CTE and auto‑unblock queries only
-- care about edges with status IN ('unresolved', 'ack_pending').
-- Full index scans on the plain btree are wasteful once the table
-- accumulates fulfilled/acknowledged history rows.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_edges_from_active
  ON dependency_edges (from_node_id)
  WHERE status IN ('unresolved', 'ack_pending');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_edges_to_active
  ON dependency_edges (to_node_id)
  WHERE status IN ('unresolved', 'ack_pending');

-- Composite index for the "any remaining active blockers?" query
-- used in autoUnblockNodes: from_node_id + mode + status
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_edges_from_mode_active
  ON dependency_edges (from_node_id, mode)
  WHERE status IN ('unresolved', 'ack_pending');

-- ─── CHECK constraint: codify state machine invariant ───────────
-- pending edges should never enter ack_pending or acknowledged.
-- Only active_blocker edges are allowed to reach those states.
--
-- Invariant table:
--   mode=pending          → status IN (unresolved, fulfilled)
--   mode=active_blocker   → status IN (unresolved, fulfilled, ack_pending, acknowledged)

ALTER TABLE dependency_edges
  ADD CONSTRAINT chk_edge_state_machine
  CHECK (
    CASE mode
      WHEN 'pending'        THEN status IN ('unresolved', 'fulfilled')
      WHEN 'active_blocker' THEN status IN ('unresolved', 'fulfilled', 'ack_pending', 'acknowledged')
      ELSE false
    END
  );

-- ─── Impact events: index for node‑level queries ────────────────
-- Looking up impact events by node is the main access pattern.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_impact_events_node
  ON impact_events (node_id, created_at DESC);
