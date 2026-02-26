import { query } from '../../db/index.js';

/**
 * Instrumentation & Health Metrics
 *
 * These metrics answer the question: "Is Ripple actually being used well?"
 * They expose adoption signals, graph hygiene, and operational health —
 * the leading indicators of whether the product is delivering value
 * or accumulating friction.
 *
 * Intended for PM dashboards, not end users.
 */

export interface PlatformMetrics {
  // ─── Adoption Signals ────────────────────────────────
  /** Total nodes in the system */
  totalNodes: number;
  /** Total edges (all modes, all statuses) */
  totalEdges: number;
  /** % of nodes with at least one dependency edge (in or out) */
  pctNodesWithDependency: number;
  /** Active users in the last 7 days (created/updated a node or edge) */
  weeklyActiveUsers: number;
  /** Daily active users per project (avg over last 7 days) */
  avgDailyActiveUsersPerProject: number;

  // ─── Graph Health ────────────────────────────────────
  /** % of edges that are stale pending (pending + unresolved > 14 days) */
  pctStalePendingEdges: number;
  /** % of nodes with statusDiscrepancy (effective ≠ stored) */
  pctDiscrepancyNodes: number;
  /** Average dependency depth (max chain length per blocked node) */
  avgDependencyDepth: number;

  // ─── Operational Velocity ────────────────────────────
  /** Average time a node stays in 'blocked' status (hours) */
  avgBlockedDurationHours: number;
  /** Average time from ack_pending to acknowledged/auto-acked (hours) */
  avgAckTimeHours: number;
  /** Number of active blockers currently unresolved */
  activeUnresolvedBlockers: number;
  /** Number of nodes currently in 'blocked' status */
  currentlyBlockedNodes: number;
}

export async function getPlatformMetrics(): Promise<PlatformMetrics> {
  // Run all independent queries in parallel
  const [
    nodeCounts,
    edgeCounts,
    nodesWithDeps,
    weeklyActive,
    dailyActivePerProject,
    stalePending,
    discrepancies,
    avgDepth,
    blockedDuration,
    ackTime,
    activeBlockers,
    blockedNodes,
  ] = await Promise.all([
    // Total nodes
    query<{ count: string }>(`SELECT count(*) FROM nodes WHERE node_type != 'project_root'`),

    // Total edges
    query<{ count: string }>(`SELECT count(*) FROM dependency_edges`),

    // Nodes with at least one dependency
    query<{ count: string }>(
      `SELECT count(DISTINCT n.id)
       FROM nodes n
       WHERE n.node_type != 'project_root'
         AND (
           EXISTS (SELECT 1 FROM dependency_edges de WHERE de.from_node_id = n.id)
           OR EXISTS (SELECT 1 FROM dependency_edges de WHERE de.to_node_id = n.id)
         )`
    ),

    // Weekly active users (touched a node or edge in last 7 days)
    query<{ count: string }>(
      `SELECT count(DISTINCT actor_id)
       FROM impact_events
       WHERE created_at > now() - interval '7 days'`
    ),

    // Avg daily active users per project over last 7 days
    query<{ avg_dau: string }>(
      `SELECT COALESCE(avg(dau), 0) AS avg_dau FROM (
         SELECT n.project_id, date_trunc('day', ie.created_at) AS d, count(DISTINCT ie.actor_id) AS dau
         FROM impact_events ie
         JOIN nodes n ON ie.node_id = n.id
         WHERE ie.created_at > now() - interval '7 days'
         GROUP BY n.project_id, d
       ) sub`
    ),

    // Stale pending edges (pending + unresolved + older than 14 days)
    query<{ total: string; stale: string }>(
      `SELECT
         count(*) FILTER (WHERE mode = 'pending' AND status = 'unresolved') AS total,
         count(*) FILTER (WHERE mode = 'pending' AND status = 'unresolved' AND created_at < now() - interval '14 days') AS stale
       FROM dependency_edges`
    ),

    // Discrepancy nodes: in_progress but have unresolved active_blocker edges
    query<{ total_non_root: string; discrepant: string }>(
      `SELECT
         count(*) FILTER (WHERE node_type != 'project_root') AS total_non_root,
         count(*) FILTER (
           WHERE node_type != 'project_root'
             AND status = 'in_progress'
             AND EXISTS (
               SELECT 1 FROM dependency_edges de
               WHERE de.from_node_id = nodes.id
                 AND de.mode = 'active_blocker'
                 AND de.status = 'unresolved'
             )
         ) AS discrepant
       FROM nodes`
    ),

    // Average dependency depth (transitive max chain length per blocked start node)
    query<{ avg_depth: string }>(
      `WITH RECURSIVE blocked_depths AS (
         SELECT from_node_id AS start_node, to_node_id, 1 AS depth,
                ARRAY[from_node_id, to_node_id] AS path
         FROM dependency_edges
         WHERE mode = 'active_blocker' AND status = 'unresolved'
         UNION ALL
         SELECT bd.start_node, de.to_node_id, bd.depth + 1,
                bd.path || de.to_node_id
         FROM blocked_depths bd
         JOIN dependency_edges de ON de.from_node_id = bd.to_node_id
         WHERE de.mode = 'active_blocker' AND de.status = 'unresolved'
           AND bd.depth < 50
           AND NOT de.to_node_id = ANY(bd.path)
       ),
       max_depths AS (
         SELECT start_node, max(depth) AS max_depth
         FROM blocked_depths
         GROUP BY start_node
       )
       SELECT COALESCE(avg(max_depth), 0) AS avg_depth FROM max_depths`
    ),

    // Avg time in blocked status (from impact_events: status_changed→blocked to status_changed→not-blocked)
    query<{ avg_hours: string }>(
      `SELECT COALESCE(
         avg(EXTRACT(EPOCH FROM (n.status_changed_at - ie.created_at)) / 3600),
         0
       ) AS avg_hours
       FROM nodes n
       JOIN impact_events ie ON ie.node_id = n.id
       WHERE ie.event_type = 'status_changed'
         AND ie.new_value::text = '{"status":"blocked"}'
         AND n.status != 'blocked'
         AND n.status_changed_at > ie.created_at`
    ),

    // Avg ack time
    query<{ avg_hours: string }>(
      `SELECT COALESCE(
         avg(EXTRACT(EPOCH FROM (acked_at - resolved_at)) / 3600),
         0
       ) AS avg_hours
       FROM dependency_edges
       WHERE status = 'acknowledged' AND acked_at IS NOT NULL AND resolved_at IS NOT NULL`
    ),

    // Active unresolved blockers
    query<{ count: string }>(
      `SELECT count(*) FROM dependency_edges
       WHERE mode = 'active_blocker' AND status = 'unresolved'`
    ),

    // Currently blocked nodes
    query<{ count: string }>(
      `SELECT count(*) FROM nodes WHERE status = 'blocked'`
    ),
  ]);

  const totalNodes = parseInt(nodeCounts.rows[0].count, 10);
  const totalEdges = parseInt(edgeCounts.rows[0].count, 10);
  const withDeps = parseInt(nodesWithDeps.rows[0].count, 10);
  const pendingTotal = parseInt(stalePending.rows[0].total, 10);
  const pendingStale = parseInt(stalePending.rows[0].stale, 10);
  const totalNonRoot = parseInt(discrepancies.rows[0].total_non_root, 10);
  const discrepant = parseInt(discrepancies.rows[0].discrepant, 10);

  return {
    totalNodes,
    totalEdges,
    pctNodesWithDependency: totalNodes > 0 ? Math.round((withDeps / totalNodes) * 100) : 0,
    weeklyActiveUsers: parseInt(weeklyActive.rows[0].count, 10),
    avgDailyActiveUsersPerProject: parseFloat(parseFloat(dailyActivePerProject.rows[0].avg_dau).toFixed(1)),
    pctStalePendingEdges: pendingTotal > 0 ? Math.round((pendingStale / pendingTotal) * 100) : 0,
    pctDiscrepancyNodes: totalNonRoot > 0 ? Math.round((discrepant / totalNonRoot) * 100) : 0,
    avgDependencyDepth: parseFloat(parseFloat(avgDepth.rows[0].avg_depth).toFixed(1)),
    avgBlockedDurationHours: parseFloat(parseFloat(blockedDuration.rows[0].avg_hours).toFixed(1)),
    avgAckTimeHours: parseFloat(parseFloat(ackTime.rows[0].avg_hours).toFixed(1)),
    activeUnresolvedBlockers: parseInt(activeBlockers.rows[0].count, 10),
    currentlyBlockedNodes: parseInt(blockedNodes.rows[0].count, 10),
  };
}
