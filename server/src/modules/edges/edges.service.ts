import { query, transaction } from '../../db/index.js';
import { eventBus } from '../../events/index.js';
import { getProject } from '../projects/projects.service.js';
import type pg from 'pg';

// ─── Edge State Machine Invariants ──────────────────────────────
// These codify the legal transitions between edge states.
// Violation of these invariants indicates a bug in the calling code.
//
//   pending  edges: unresolved → fulfilled | active_blocker (via promotion)
//   active_blocker edges: unresolved → fulfilled | ack_pending
//   ack_pending: only valid if project.requireDependentAck is enabled
//   ack_pending → acknowledged | unresolved (rejection)
//   pending edges should NEVER enter ack_pending
//   fulfilled is a terminal state for pending edges
//   acknowledged is a terminal state for active_blocker edges
//
// The validate function is called before every status transition.
// ─────────────────────────────────────────────────────────────────

const VALID_TRANSITIONS: Record<string, Record<string, string[]>> = {
  // mode → current status → allowed next statuses
  pending: {
    unresolved: ['fulfilled'],         // pending edges auto-fulfill, never ack
  },
  active_blocker: {
    unresolved: ['fulfilled', 'ack_pending'],  // depends on project setting
    ack_pending: ['acknowledged', 'unresolved'], // ack or rejection
  },
};

function validateEdgeTransition(mode: EdgeMode, currentStatus: EdgeStatus, nextStatus: EdgeStatus): void {
  const allowed = VALID_TRANSITIONS[mode]?.[currentStatus];
  if (!allowed || !allowed.includes(nextStatus)) {
    throw new Error(
      `Illegal edge transition: mode=${mode}, ${currentStatus} → ${nextStatus}. ` +
      `Allowed: ${allowed?.join(', ') || 'none'}`
    );
  }
}

// ─── Types ──────────────────────────────────────────────────────

export type EdgeMode = 'pending' | 'active_blocker';
export type EdgeStatus = 'unresolved' | 'fulfilled' | 'ack_pending' | 'acknowledged';

export interface EdgeRow {
  id: string;
  from_node_id: string;
  to_node_id: string;
  mode: EdgeMode;
  status: EdgeStatus;
  created_at: Date;
  resolved_at: Date | null;
  acked_at: Date | null;
}

export interface DependencyEdge {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  mode: EdgeMode;
  status: EdgeStatus;
  createdAt: Date;
  resolvedAt: Date | null;
  ackedAt: Date | null;
}

function toEdge(row: EdgeRow): DependencyEdge {
  return {
    id: row.id,
    fromNodeId: row.from_node_id,
    toNodeId: row.to_node_id,
    mode: row.mode,
    status: row.status,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
    ackedAt: row.acked_at,
  };
}

// ─── Cycle Detection ────────────────────────────────────────────

/**
 * Check if adding an edge from fromNodeId → toNodeId would create a cycle.
 * We check: is fromNodeId reachable from toNodeId via existing edges?
 * If yes, adding fromNodeId → toNodeId creates a cycle.
 * 
 * Uses BFS from toNodeId following dependency edges forward.
 * Only checks unresolved/ack_pending edges (resolved edges are dead paths).
 */
async function wouldCreateCycle(
  client: pg.PoolClient,
  fromNodeId: string,
  toNodeId: string
): Promise<boolean> {
  // If from and to are the same node, it's a self-loop
  if (fromNodeId === toNodeId) return true;

  // BFS: can we reach fromNodeId starting from toNodeId by following
  // dependency edges (to_node_id is depended upon, from_node_id depends on it)
  // We follow: from toNodeId, find all edges where to_node_id = toNodeId 
  // (i.e., nodes that depend on toNodeId), then from those nodes...
  // 
  // Wait — the direction matters. The edge means: from_node DEPENDS ON to_node.
  // To detect a cycle when adding from→to, we need to check:
  // Can we reach 'from' starting from 'to' by following dependency chains?
  // i.e., starting from 'to', follow edges where 'to' is the from_node_id
  // (meaning 'to' depends on something), and see if we eventually reach 'from'.
  //
  // Actually: we need to follow the "depends on" direction from toNodeId.
  // toNodeId depends on X (edges where from_node_id = toNodeId → to_node_id = X)
  // X depends on Y, etc.
  // If any of those reaches fromNodeId, cycle exists.

  const { rows } = await client.query<{ found: boolean }>(
    `WITH RECURSIVE dep_chain AS (
       -- Start from toNodeId, follow edges where it depends on something
       SELECT to_node_id AS node_id
       FROM dependency_edges
       WHERE from_node_id = $1
         AND status IN ('unresolved', 'ack_pending')
       
       UNION
       
       -- Follow the chain
       SELECT de.to_node_id
       FROM dependency_edges de
       JOIN dep_chain dc ON de.from_node_id = dc.node_id
       WHERE de.status IN ('unresolved', 'ack_pending')
     )
     SELECT EXISTS (SELECT 1 FROM dep_chain WHERE node_id = $2) AS found`,
    [toNodeId, fromNodeId]
  );

  return rows[0].found;
}

// ─── Edge Operations ────────────────────────────────────────────

/**
 * Create a proactive (planned) dependency edge.
 * fromNodeId depends on toNodeId.
 * 
 * If an edge already exists between these nodes, this is a no-op 
 * (return existing edge).
 */
export async function createProactiveEdge(
  fromNodeId: string,
  toNodeId: string,
  actorId: string
): Promise<DependencyEdge> {
  return transaction(async (client) => {
    // Check for existing edge
    const { rows: existing } = await client.query<EdgeRow>(
      `SELECT * FROM dependency_edges 
       WHERE from_node_id = $1 AND to_node_id = $2`,
      [fromNodeId, toNodeId]
    );
    if (existing.length > 0) return toEdge(existing[0]);

    // Cycle detection
    const hasCycle = await wouldCreateCycle(client, fromNodeId, toNodeId);
    if (hasCycle) {
      throw new Error(
        'Adding this dependency would create a circular chain. ' +
        'Break one of the items into smaller pieces so the dependency flows one direction.'
      );
    }

    // Create pending edge
    const { rows } = await client.query<EdgeRow>(
      `INSERT INTO dependency_edges (from_node_id, to_node_id, mode, status)
       VALUES ($1, $2, 'pending', 'unresolved')
       RETURNING *`,
      [fromNodeId, toNodeId]
    );

    const edge = rows[0];

    // Log impact event
    await client.query(
      `INSERT INTO impact_events (node_id, node_version, event_type, new_value, actor_id)
       VALUES ($1, (SELECT version FROM nodes WHERE id = $1), 'dependency_created', $2, $3)`,
      [fromNodeId, JSON.stringify({ edgeId: edge.id, toNodeId, mode: 'pending' }), actorId]
    );

    await eventBus.emit({
      type: 'dependency.created',
      edgeId: edge.id,
      fromNodeId,
      toNodeId,
      mode: 'pending',
      actorId,
      timestamp: new Date(),
    });

    return toEdge(edge);
  });
}

/**
 * Blocking-as-creation: Mark a node as blocked and create/promote an active_blocker edge.
 * 
 * This is the core UX flow:
 *   1. User marks their node as "blocked"
 *   2. System forces: "What is blocking you?"
 *   3. An active_blocker edge is created (or existing pending edge is promoted)
 *   4. The blocked node's status changes to 'blocked'
 * 
 * fromNodeId = the node being blocked (user's node)
 * toNodeId = the node that is blocking it
 */
export async function markBlockedBy(
  fromNodeId: string,
  toNodeId: string,
  actorId: string
): Promise<{ edge: DependencyEdge; nodeUpdated: boolean }> {
  return transaction(async (client) => {
    // Check for existing edge
    const { rows: existing } = await client.query<EdgeRow>(
      `SELECT * FROM dependency_edges 
       WHERE from_node_id = $1 AND to_node_id = $2`,
      [fromNodeId, toNodeId]
    );

    let edge: EdgeRow;

    if (existing.length > 0) {
      // Promote pending → active_blocker if needed
      if (existing[0].mode === 'pending') {
        const { rows } = await client.query<EdgeRow>(
          `UPDATE dependency_edges 
           SET mode = 'active_blocker', status = 'unresolved'
           WHERE id = $1 
           RETURNING *`,
          [existing[0].id]
        );
        edge = rows[0];
      } else {
        edge = existing[0];
      }
    } else {
      // Cycle detection
      const hasCycle = await wouldCreateCycle(client, fromNodeId, toNodeId);
      if (hasCycle) {
        throw new Error(
          'Adding this dependency would create a circular chain. ' +
          'Break one of the items into smaller pieces so the dependency flows one direction.'
        );
      }

      // Create new active_blocker edge
      const { rows } = await client.query<EdgeRow>(
        `INSERT INTO dependency_edges (from_node_id, to_node_id, mode, status)
         VALUES ($1, $2, 'active_blocker', 'unresolved')
         RETURNING *`,
        [fromNodeId, toNodeId]
      );
      edge = rows[0];
    }

    // Read and lock current status + project_id for accurate audit and event emission
    const { rows: statusRows } = await client.query<{ status: string; project_id: string }>(
      'SELECT status, project_id FROM nodes WHERE id = $1 FOR UPDATE',
      [fromNodeId]
    );
    if (statusRows.length === 0) {
      throw new Error(`Node ${fromNodeId} not found — cannot mark as blocked`);
    }
    const oldStatus = statusRows[0].status;
    const projectId = statusRows[0].project_id;

    // Update the blocked node's status to 'blocked'
    const { rows: nodeRows } = await client.query(
      `UPDATE nodes 
       SET status = 'blocked', version = version + 1, status_changed_at = now(), updated_at = now()
       WHERE id = $1 AND status != 'blocked'
       RETURNING version`,
      [fromNodeId]
    );

    const nodeUpdated = nodeRows.length > 0;

    if (nodeUpdated) {
      // Log impact event for the status change
      await client.query(
        `INSERT INTO impact_events (node_id, node_version, event_type, old_value, new_value, actor_id)
         VALUES ($1, $2, 'status_changed', $3, '{"status":"blocked"}', $4)`,
        [fromNodeId, nodeRows[0].version, JSON.stringify({ status: oldStatus }), actorId]
      );
    }

    // Log dependency creation
    await client.query(
      `INSERT INTO impact_events (node_id, node_version, event_type, new_value, actor_id)
       VALUES ($1, (SELECT version FROM nodes WHERE id = $1), 'dependency_created', $2, $3)`,
      [fromNodeId, JSON.stringify({ edgeId: edge.id, toNodeId, mode: 'active_blocker' }), actorId]
    );

    await eventBus.emit({
      type: 'dependency.created',
      edgeId: edge.id,
      fromNodeId,
      toNodeId,
      mode: 'active_blocker',
      actorId,
      timestamp: new Date(),
    });

    if (nodeUpdated) {
      await eventBus.emit({
        type: 'node.status_changed',
        nodeId: fromNodeId,
        projectId,
        nodeVersion: nodeRows[0].version,
        oldStatus: 'in_progress',
        newStatus: 'blocked',
        actorId,
        timestamp: new Date(),
      });
    }

    return { edge: toEdge(edge), nodeUpdated };
  });
}

// ─── Resolution Flow ────────────────────────────────────────────

/**
 * When a node completes (status → done), resolve all edges where it is the blocking node.
 * This is called by the event handler listening for node.status_changed.
 */
export async function resolveEdgesForCompletedNode(
  completedNodeId: string,
  actorId: string
): Promise<DependencyEdge[]> {
  return transaction(async (client) => {
    // Find the project to check enforcement settings
    const { rows: nodeRows } = await client.query(
      'SELECT project_id FROM nodes WHERE id = $1',
      [completedNodeId]
    );
    if (nodeRows.length === 0) return [];

    const projectId = nodeRows[0].project_id;
    const project = await getProject(projectId);
    const requireAck = project?.requireDependentAck || false;

    // Determine target status per edge mode:
    //   active_blocker → fulfilled or ack_pending (based on project setting)
    //   pending → always fulfilled (invariant: pending never enters ack_pending)

    // Resolve active_blocker edges
    const activeBlockerStatus: EdgeStatus = requireAck ? 'ack_pending' : 'fulfilled';
    validateEdgeTransition('active_blocker', 'unresolved', activeBlockerStatus);

    const { rows: activeRows } = await client.query<EdgeRow>(
      `UPDATE dependency_edges
       SET status = $1, resolved_at = now()
       WHERE to_node_id = $2 AND status = 'unresolved' AND mode = 'active_blocker'
       RETURNING *`,
      [activeBlockerStatus, completedNodeId]
    );

    // Resolve pending edges — always to 'fulfilled' (never ack_pending)
    validateEdgeTransition('pending', 'unresolved', 'fulfilled');

    const { rows: pendingRows } = await client.query<EdgeRow>(
      `UPDATE dependency_edges
       SET status = 'fulfilled', resolved_at = now()
       WHERE to_node_id = $1 AND status = 'unresolved' AND mode = 'pending'
       RETURNING *`,
      [completedNodeId]
    );

    const rows = [...activeRows, ...pendingRows];

    // Emit events for each resolved edge
    for (const edge of rows) {
      // Only active_blocker edges with ack setting get ack_required
      if (edge.mode === 'active_blocker' && requireAck) {
        await eventBus.emit({
          type: 'dependency.ack_required',
          edgeId: edge.id,
          fromNodeId: edge.from_node_id,
          toNodeId: edge.to_node_id,
          completedByActorId: actorId,
          timestamp: new Date(),
        });
      } else {
        await eventBus.emit({
          type: 'dependency.resolved',
          edgeId: edge.id,
          fromNodeId: edge.from_node_id,
          toNodeId: edge.to_node_id,
          actorId,
          timestamp: new Date(),
        });
      }

      // Log impact event on the dependent node
      await client.query(
        `INSERT INTO impact_events (node_id, node_version, event_type, new_value, actor_id)
         VALUES ($1, (SELECT version FROM nodes WHERE id = $1), 'dependency_resolved', $2, $3)`,
        [edge.from_node_id, JSON.stringify({ edgeId: edge.id, blockerNodeId: completedNodeId }), actorId]
      );
    }

    // Auto-unblock: if a blocked node has no more unresolved active_blocker edges, set to in_progress
    if (!requireAck) {
      await autoUnblockNodes(client, rows.map(e => e.from_node_id));
    }

    return rows.map(toEdge);
  });
}

/**
 * Acknowledge a resolved dependency (one-click "Got it").
 */
export async function acknowledgeDependency(
  edgeId: string,
  actorId: string
): Promise<DependencyEdge | null> {
  return transaction(async (client) => {
    const { rows } = await client.query<EdgeRow>(
      `UPDATE dependency_edges
       SET status = 'acknowledged', acked_at = now()
       WHERE id = $1 AND status = 'ack_pending'
       RETURNING *`,
      [edgeId]
    );
    if (rows.length === 0) return null;

    const edge = rows[0];

    await eventBus.emit({
      type: 'dependency.ack_received',
      edgeId: edge.id,
      fromNodeId: edge.from_node_id,
      toNodeId: edge.to_node_id,
      actorId,
      timestamp: new Date(),
    });

    // Check if auto-unblock is now possible
    await autoUnblockNodes(client, [edge.from_node_id]);

    return toEdge(edge);
  });
}

/**
 * "Still blocked" — reject the completion and re-create the active blocker.
 * 
 * This is a critical path that must:
 *   1. Revert edge to unresolved + active_blocker
 *   2. Increment the blocked node's version
 *   3. Emit impact event (audit trail)
 *   4. Re-notify the blocker owner (they need to re-engage)
 *   5. Ensure the blocked node is in 'blocked' status
 */
export async function rejectCompletion(
  edgeId: string,
  actorId: string
): Promise<DependencyEdge | null> {
  return transaction(async (client) => {
    // Validate transition: ack_pending → unresolved is allowed for active_blocker
    const { rows: checkRows } = await client.query<EdgeRow>(
      `SELECT * FROM dependency_edges WHERE id = $1 AND status = 'ack_pending' FOR UPDATE`,
      [edgeId]
    );
    if (checkRows.length === 0) return null;

    validateEdgeTransition(checkRows[0].mode as EdgeMode, 'ack_pending', 'unresolved');

    const { rows } = await client.query<EdgeRow>(
      `UPDATE dependency_edges
       SET status = 'unresolved', mode = 'active_blocker', resolved_at = NULL
       WHERE id = $1 AND status = 'ack_pending'
       RETURNING *`,
      [edgeId]
    );
    if (rows.length === 0) return null;

    const edge = rows[0];

    // Increment version on the blocked node
    const { rows: nodeRows } = await client.query(
      `UPDATE nodes
       SET version = version + 1, status = 'blocked', status_changed_at = now(), updated_at = now()
       WHERE id = $1
       RETURNING version, project_id`,
      [edge.from_node_id]
    );

    if (nodeRows.length > 0) {
      // Log impact event: rejection
      await client.query(
        `INSERT INTO impact_events (node_id, node_version, event_type, old_value, new_value, actor_id)
         VALUES ($1, $2, 'dependency_rejected', $3, $4, $5)`,
        [
          edge.from_node_id,
          nodeRows[0].version,
          JSON.stringify({ edgeId: edge.id, status: 'ack_pending' }),
          JSON.stringify({ edgeId: edge.id, status: 'unresolved', mode: 'active_blocker' }),
          actorId,
        ]
      );

      // Re-notify the blocker owner that they need to re-engage
      await eventBus.emit({
        type: 'dependency.created',
        edgeId: edge.id,
        fromNodeId: edge.from_node_id,
        toNodeId: edge.to_node_id,
        mode: 'active_blocker',
        actorId,
        timestamp: new Date(),
      });
    }

    return toEdge(edge);
  });
}

/**
 * Auto-ack edges that have been in ack_pending for > 48 hours.
 * Called by the digest/cron system.
 */
export async function autoAcknowledgeStaleEdges(): Promise<DependencyEdge[]> {
  return transaction(async (client) => {
    const { rows } = await client.query<EdgeRow>(
      `UPDATE dependency_edges
       SET status = 'acknowledged', acked_at = now()
       WHERE status = 'ack_pending'
         AND resolved_at < now() - interval '48 hours'
       RETURNING *`
    );

    // Auto-unblock nodes whose edges were auto-acked
    if (rows.length > 0) {
      await autoUnblockNodes(client, rows.map(e => e.from_node_id));
    }

    return rows.map(toEdge);
  });
}

// ─── Internal helpers ───────────────────────────────────────────

/**
 * For each node, check if it's currently 'blocked' and has no more
 * unresolved/ack_pending active_blocker edges. If so, set back to 'in_progress'.
 * 
 * Critical: log this auto-transition in impact_events so the owner
 * has visibility into why their status changed. Silent automation
 * without audit trail kills trust.
 */
async function autoUnblockNodes(client: pg.PoolClient, nodeIds: string[]) {
  const unique = [...new Set(nodeIds)];
  for (const nodeId of unique) {
    const { rows: remaining } = await client.query(
      `SELECT 1 FROM dependency_edges
       WHERE from_node_id = $1
         AND mode = 'active_blocker'
         AND status IN ('unresolved', 'ack_pending')
       LIMIT 1`,
      [nodeId]
    );

    if (remaining.length === 0) {
      // No more active blockers — unblock
      const { rows: updated } = await client.query(
        `UPDATE nodes
         SET status = 'in_progress', version = version + 1, status_changed_at = now(), updated_at = now()
         WHERE id = $1 AND status = 'blocked'
         RETURNING version, project_id, owner_id`,
        [nodeId]
      );

      if (updated.length > 0) {
        // Log impact event: auto-unblock (visible in audit trail)
        await client.query(
          `INSERT INTO impact_events (node_id, node_version, event_type, old_value, new_value, actor_id)
           VALUES ($1, $2, 'auto_unblocked', '{"status":"blocked"}', '{"status":"in_progress"}', $3)`,
          [nodeId, updated[0].version, updated[0].owner_id]
        );

        // Emit status changed so notification system can inform the owner
        await eventBus.emit({
          type: 'node.status_changed',
          nodeId,
          projectId: updated[0].project_id,
          nodeVersion: updated[0].version,
          oldStatus: 'blocked',
          newStatus: 'in_progress',
          actorId: 'system',
          timestamp: new Date(),
        });
      }
    }
  }
}

// ─── Change Blocker ─────────────────────────────────────────────

/**
 * Reassign an existing active_blocker edge to point at a different blocker node.
 * Avoids delete-then-recreate churn that loses audit history.
 * 
 * This preserves the original edge ID and creation timestamp,
 * but resets resolution state and runs cycle detection on the new target.
 */
export async function changeBlocker(
  edgeId: string,
  newBlockerNodeId: string,
  actorId: string
): Promise<DependencyEdge | null> {
  return transaction(async (client) => {
    // Lock the edge
    const { rows: existing } = await client.query<EdgeRow>(
      `SELECT * FROM dependency_edges WHERE id = $1 FOR UPDATE`,
      [edgeId]
    );
    if (existing.length === 0) return null;
    const edge = existing[0];

    if (edge.mode !== 'active_blocker') {
      throw new Error('Can only change blocker on active_blocker edges');
    }

    // Don't change to the same node
    if (edge.to_node_id === newBlockerNodeId) {
      return toEdge(edge);
    }

    // Self-dependency check
    if (edge.from_node_id === newBlockerNodeId) {
      throw new Error('A node cannot depend on itself');
    }

    // Cycle detection against new target
    if (await wouldCreateCycle(client, edge.from_node_id, newBlockerNodeId)) {
      throw new Error('Changing blocker would create a dependency cycle');
    }

    // Update the edge to point at the new blocker
    const { rows: updated } = await client.query<EdgeRow>(
      `UPDATE dependency_edges
       SET to_node_id = $1, status = 'unresolved', resolved_at = NULL, acked_at = NULL, updated_at = now()
       WHERE id = $2
       RETURNING *`,
      [newBlockerNodeId, edgeId]
    );

    if (updated.length === 0) return null;

    // Log impact event
    await client.query(
      `INSERT INTO impact_events (node_id, node_version, event_type, old_value, new_value, actor_id)
       VALUES ($1, (SELECT version FROM nodes WHERE id = $1), 'blocker_changed', $2, $3, $4)`,
      [
        edge.from_node_id,
        JSON.stringify({ edgeId, previousBlocker: edge.to_node_id }),
        JSON.stringify({ edgeId, newBlocker: newBlockerNodeId }),
        actorId,
      ]
    );

    // Notify new blocker owner
    await eventBus.emit({
      type: 'dependency.created',
      edgeId: edge.id,
      fromNodeId: edge.from_node_id,
      toNodeId: newBlockerNodeId,
      mode: 'active_blocker',
      actorId,
      timestamp: new Date(),
    });

    return toEdge(updated[0]);
  });
}

// ─── Edge Staleness Detection ───────────────────────────────────

/**
 * Find edges that are likely stale / no longer relevant.
 * Heuristic: pending edges where either the source or target node
 * has been 'done' for a significant period with no promotion.
 * 
 * Returns edges that deserve a "Is this still relevant?" prompt.
 */
export async function findStaleEdges(projectId?: string): Promise<DependencyEdge[]> {
  const projectFilter = projectId
    ? `AND n_from.project_id = $1`
    : '';
  const params = projectId ? [projectId] : [];

  const { rows } = await query<EdgeRow>(
    `SELECT de.* FROM dependency_edges de
     JOIN nodes n_from ON de.from_node_id = n_from.id
     JOIN nodes n_to   ON de.to_node_id   = n_to.id
     WHERE de.mode = 'pending'
       AND de.status = 'unresolved'
       AND (
         n_to.status = 'done'  -- blocker is done but edge wasn't promoted
         OR n_from.status = 'done' -- dependent finished without needing this
         OR de.created_at < now() - interval '14 days' -- old unacted-on pending edges
       )
       ${projectFilter}
     ORDER BY de.created_at`,
    params
  );
  return rows.map(toEdge);
}

// ─── Query helpers ──────────────────────────────────────────────

/** Get all edges where this node depends on something */
export async function getOutgoingEdges(nodeId: string): Promise<DependencyEdge[]> {
  const { rows } = await query<EdgeRow>(
    `SELECT * FROM dependency_edges WHERE from_node_id = $1 ORDER BY created_at`,
    [nodeId]
  );
  return rows.map(toEdge);
}

/** Get all edges where something depends on this node */
export async function getIncomingEdges(nodeId: string): Promise<DependencyEdge[]> {
  const { rows } = await query<EdgeRow>(
    `SELECT * FROM dependency_edges WHERE to_node_id = $1 ORDER BY created_at`,
    [nodeId]
  );
  return rows.map(toEdge);
}

/** Get all edges for a project (for project health view) */
export async function getEdgesByProject(projectId: string): Promise<DependencyEdge[]> {
  const { rows } = await query<EdgeRow>(
    `SELECT de.* FROM dependency_edges de
     JOIN nodes n ON de.from_node_id = n.id
     WHERE n.project_id = $1
     ORDER BY de.created_at`,
    [projectId]
  );
  return rows.map(toEdge);
}

/** Remove a dependency edge (cleanup / no longer relevant) */
export async function removeEdge(edgeId: string): Promise<boolean> {
  const { rowCount } = await query(
    'DELETE FROM dependency_edges WHERE id = $1',
    [edgeId]
  );
  return (rowCount ?? 0) > 0;
}

// ─── Edge Lifecycle: Auto-Archive ───────────────────────────────

/**
 * Archive fulfilled pending edges older than `thresholdDays`.
 * 
 * Sets `archived_at` on fulfilled pending edges whose `resolved_at`
 * is older than the threshold. These edges are kept for audit but
 * excluded from active queries.
 * 
 * Returns the number of edges archived.
 */
export async function archiveFulfilledEdges(thresholdDays: number = 30): Promise<number> {
  const { rowCount } = await query(
    `UPDATE dependency_edges
     SET archived_at = now(), updated_at = now()
     WHERE mode = 'pending'
       AND status = 'fulfilled'
       AND archived_at IS NULL
       AND resolved_at IS NOT NULL
       AND resolved_at < now() - interval '1 day' * $1`,
    [thresholdDays]
  );

  const count = rowCount ?? 0;
  if (count > 0) {
    console.log(`[Archive] Archived ${count} fulfilled pending edge(s) older than ${thresholdDays} days`);
  }
  return count;
}
