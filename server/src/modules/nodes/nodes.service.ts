import { query, transaction } from '../../db/index.js';
import { eventBus } from '../../events/index.js';
import { ConflictError, ForbiddenTransitionError } from '../../utils/errors.js';
import type pg from 'pg';

// ─── Types ──────────────────────────────────────────────────────

export type NodeType = 'project_root' | 'stream' | 'task';
export type NodeStatus = 'not_started' | 'in_progress' | 'blocked' | 'done';

export interface NodeRow {
  id: string;
  title: string;
  context: string | null;
  url: string | null;
  node_type: NodeType;
  status: NodeStatus;
  project_id: string;
  parent_id: string | null;
  owner_id: string;
  team_id: string | null;
  version: number;
  status_changed_at: Date;
  created_at: Date;
  updated_at: Date;
}

export interface WorkNode {
  id: string;
  title: string;
  context: string | null;
  url: string | null;
  nodeType: NodeType;
  status: NodeStatus;
  projectId: string;
  parentId: string | null;
  ownerId: string;
  teamId: string | null;
  version: number;
  statusChangedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

function toWorkNode(row: NodeRow): WorkNode {
  return {
    id: row.id,
    title: row.title,
    context: row.context,
    url: row.url,
    nodeType: row.node_type,
    status: row.status,
    projectId: row.project_id,
    parentId: row.parent_id,
    ownerId: row.owner_id,
    teamId: row.team_id,
    version: row.version,
    statusChangedAt: row.status_changed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ─── Closure table helpers ──────────────────────────────────────

/** Insert self-reference + ancestor paths into closure table */
async function insertClosureEntries(client: pg.PoolClient, nodeId: string, parentId: string | null) {
  // Self-reference
  await client.query(
    'INSERT INTO node_closure (ancestor_id, descendant_id, depth) VALUES ($1, $1, 0)',
    [nodeId]
  );
  // Copy parent's ancestor paths + 1 depth
  if (parentId) {
    await client.query(
      `INSERT INTO node_closure (ancestor_id, descendant_id, depth)
       SELECT ancestor_id, $1, depth + 1
       FROM node_closure
       WHERE descendant_id = $2`,
      [nodeId, parentId]
    );
  }
}

/** Remove all closure entries for a node (used before re-parenting or deletion) */
async function removeClosureEntries(client: pg.PoolClient, nodeId: string) {
  // Remove paths from old ancestors into the node's subtree,
  // but preserve internal subtree paths (descendant-to-descendant).
  // 1. Remove external ancestor → subtree descendant paths
  await client.query(
    `DELETE FROM node_closure
     WHERE ancestor_id IN (
       SELECT ancestor_id FROM node_closure WHERE descendant_id = $1 AND ancestor_id != $1
     )
     AND descendant_id IN (
       SELECT descendant_id FROM node_closure WHERE ancestor_id = $1
     )`,
    [nodeId]
  );
  // 2. Explicitly remove the self-entry for the node
  await client.query(
    'DELETE FROM node_closure WHERE ancestor_id = $1 AND descendant_id = $1',
    [nodeId]
  );
}

// ─── CRUD ───────────────────────────────────────────────────────

export interface CreateNodeInput {
  title: string;
  context?: string;
  url?: string;
  nodeType: NodeType;
  projectId: string;
  parentId?: string;
  ownerId: string;
  teamId?: string;
}

export async function createNode(input: CreateNodeInput, existingClient?: pg.PoolClient): Promise<WorkNode> {
  const execute = async (client: pg.PoolClient) => {
    // Validate hierarchy depth
    if (input.parentId) {
      const { rows: parentRows } = await client.query<NodeRow>(
        'SELECT * FROM nodes WHERE id = $1',
        [input.parentId]
      );
      if (parentRows.length === 0) throw new Error('Parent node not found');

      const parent = parentRows[0];
      // Enforce max 3 levels: project_root → stream → task
      if (input.nodeType === 'stream' && parent.node_type !== 'project_root') {
        throw new Error('Streams must be direct children of project root');
      }
      if (input.nodeType === 'task' && parent.node_type !== 'stream') {
        throw new Error('Tasks must be direct children of streams');
      }
      // Validate parent belongs to the same project
      if (parent.project_id !== input.projectId) {
        throw new Error('Parent node belongs to a different project');
      }
    } else if (input.nodeType !== 'project_root') {
      throw new Error('Only project_root nodes can have no parent');
    }

    const { rows } = await client.query<NodeRow>(
      `INSERT INTO nodes (title, context, url, node_type, project_id, parent_id, owner_id, team_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        input.title,
        input.context || null,
        input.url || null,
        input.nodeType,
        input.projectId,
        input.parentId || null,
        input.ownerId,
        input.teamId || null,
      ]
    );

    const node = rows[0];

    // Maintain closure table
    await insertClosureEntries(client, node.id, node.parent_id);

    return toWorkNode(node);
  };

  if (existingClient) {
    return execute(existingClient);
  }
  return transaction(execute);
}

export async function getNode(id: string): Promise<WorkNode | null> {
  const { rows } = await query<NodeRow>('SELECT * FROM nodes WHERE id = $1', [id]);
  return rows.length ? toWorkNode(rows[0]) : null;
}

export async function getNodesByProject(projectId: string): Promise<WorkNode[]> {
  const { rows } = await query<NodeRow>(
    'SELECT * FROM nodes WHERE project_id = $1 ORDER BY created_at',
    [projectId]
  );
  return rows.map(toWorkNode);
}

export async function getChildNodes(parentId: string): Promise<WorkNode[]> {
  const { rows } = await query<NodeRow>(
    'SELECT * FROM nodes WHERE parent_id = $1 ORDER BY created_at',
    [parentId]
  );
  return rows.map(toWorkNode);
}

/** Get all descendants of a node using closure table */
export async function getDescendants(nodeId: string): Promise<WorkNode[]> {
  const { rows } = await query<NodeRow>(
    `SELECT n.* FROM nodes n
     JOIN node_closure nc ON nc.descendant_id = n.id
     WHERE nc.ancestor_id = $1 AND nc.depth > 0
     ORDER BY nc.depth, n.created_at`,
    [nodeId]
  );
  return rows.map(toWorkNode);
}

/** Get all ancestors of a node using closure table */
export async function getAncestors(nodeId: string): Promise<WorkNode[]> {
  const { rows } = await query<NodeRow>(
    `SELECT n.* FROM nodes n
     JOIN node_closure nc ON nc.ancestor_id = n.id
     WHERE nc.descendant_id = $1 AND nc.depth > 0
     ORDER BY nc.depth DESC`,
    [nodeId]
  );
  return rows.map(toWorkNode);
}

// ─── Status Changes ─────────────────────────────────────────────

export interface UpdateNodeInput {
  title?: string;
  context?: string | null;
  url?: string | null;
  ownerId?: string;
  teamId?: string | null;
}

export async function updateNode(
  id: string,
  input: UpdateNodeInput,
  actorId: string
): Promise<WorkNode | null> {
  return transaction(async (client) => {
    const { rows: current } = await client.query<NodeRow>(
      'SELECT * FROM nodes WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (current.length === 0) return null;

    const node = current[0];
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (input.title !== undefined) { fields.push(`title = $${idx++}`); values.push(input.title); }
    if (input.context !== undefined) { fields.push(`context = $${idx++}`); values.push(input.context); }
    if (input.url !== undefined) { fields.push(`url = $${idx++}`); values.push(input.url); }
    if (input.ownerId !== undefined) { fields.push(`owner_id = $${idx++}`); values.push(input.ownerId); }
    if (input.teamId !== undefined) { fields.push(`team_id = $${idx++}`); values.push(input.teamId); }

    if (fields.length === 0) return toWorkNode(node);

    fields.push(`version = version + 1`);
    fields.push(`updated_at = now()`);
    values.push(id);

    const { rows } = await client.query<NodeRow>(
      `UPDATE nodes SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
      values
    );

    const updated = rows[0];

    // Emit events
    if (input.context !== undefined && input.context !== node.context) {
      await eventBus.emit({
        type: 'node.context_changed',
        nodeId: id,
        projectId: updated.project_id,
        nodeVersion: updated.version,
        actorId,
        timestamp: new Date(),
      });
    }
    if (input.ownerId !== undefined && input.ownerId !== node.owner_id) {
      await eventBus.emit({
        type: 'node.owner_changed',
        nodeId: id,
        projectId: updated.project_id,
        nodeVersion: updated.version,
        oldOwnerId: node.owner_id,
        newOwnerId: input.ownerId,
        actorId,
        timestamp: new Date(),
      });
    }

    return toWorkNode(updated);
  });
}

/**
 * Change node status — the core state transition.
 * 
 * Rules:
 *   - Setting to 'blocked' MUST be done via the edge module (blocking-as-creation)
 *   - Setting to 'done' auto-resolves inbound dependency edges (handled by edge module listener)
 *   - version is incremented on every status change
 *   - If expectedVersion is provided, uses optimistic concurrency control (409 on mismatch)
 */
export async function changeNodeStatus(
  id: string,
  newStatus: NodeStatus,
  actorId: string,
  expectedVersion?: number
): Promise<WorkNode | null> {
  return transaction(async (client) => {
    const { rows: current } = await client.query<NodeRow>(
      'SELECT * FROM nodes WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (current.length === 0) return null;

    const node = current[0];

    // Optimistic concurrency: reject if version doesn't match
    if (expectedVersion !== undefined && node.version !== expectedVersion) {
      throw new ConflictError(
        `Version conflict: expected ${expectedVersion}, found ${node.version}. ` +
        `The node was modified by another request. Please refresh and retry.`
      );
    }

    if (node.status === newStatus) return toWorkNode(node);

    const oldStatus = node.status;

    // Enforce requireBlockerResolutionForDone:
    // If the project has this toggle on, prevent marking a node as 'done'
    // when it has unresolved active_blocker edges pointing at it.
    if (newStatus === 'done') {
      const { rows: projectRows } = await client.query<{ require_blocker_resolution_for_done: boolean }>(
        'SELECT require_blocker_resolution_for_done FROM projects WHERE id = $1',
        [node.project_id]
      );
      if (projectRows.length > 0 && projectRows[0].require_blocker_resolution_for_done) {
        const { rows: unresolvedBlockers } = await client.query<{ count: string }>(
          `SELECT COUNT(*) AS count FROM dependency_edges
           WHERE to_node_id = $1
             AND mode = 'active_blocker'
             AND status IN ('unresolved', 'ack_pending')`,
          [id]
        );
        if (parseInt(unresolvedBlockers[0].count, 10) > 0) {
          throw new ForbiddenTransitionError(
            'Cannot mark node as done: project requires all active blockers to be resolved first. ' +
            'Resolve or remove the blocking dependencies before completing this node.'
          );
        }
      }
    }

    const { rows } = await client.query<NodeRow>(
      `UPDATE nodes
       SET status = $1, version = version + 1, status_changed_at = now(), updated_at = now()
       WHERE id = $2
       RETURNING *`,
      [newStatus, id]
    );

    const updated = rows[0];

    // Log impact event
    await client.query(
      `INSERT INTO impact_events (node_id, node_version, event_type, old_value, new_value, actor_id)
       VALUES ($1, $2, 'status_changed', $3, $4, $5)`,
      [id, updated.version, JSON.stringify({ status: oldStatus }), JSON.stringify({ status: newStatus }), actorId]
    );

    // Emit domain event (handlers in edge module will resolve dependencies, create notifications, etc.)
    await eventBus.emit({
      type: 'node.status_changed',
      nodeId: id,
      projectId: updated.project_id,
      nodeVersion: updated.version,
      oldStatus,
      newStatus,
      actorId,
      timestamp: new Date(),
    });

    return toWorkNode(updated);
  });
}

/** Find nodes that are stale (in_progress for too long without status change) */
export async function findStaleNodes(thresholdDays: number): Promise<WorkNode[]> {
  const { rows } = await query<NodeRow>(
    `SELECT * FROM nodes
     WHERE status = 'in_progress'
       AND status_changed_at < now() - interval '1 day' * $1
     ORDER BY status_changed_at ASC`,
    [thresholdDays]
  );
  return rows.map(toWorkNode);
}

/** Get nodes owned by a user across all projects */
export async function getNodesByOwner(ownerId: string): Promise<WorkNode[]> {
  const { rows } = await query<NodeRow>(
    `SELECT * FROM nodes WHERE owner_id = $1 ORDER BY updated_at DESC`,
    [ownerId]
  );
  return rows.map(toWorkNode);
}
