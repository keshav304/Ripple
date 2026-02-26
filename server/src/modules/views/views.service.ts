import { query } from '../../db/index.js';

/**
 * Computed Views — The core value delivery of Ripple.
 *
 * These are projections of the dependency graph into actionable lists.
 * All status computation happens here on read (not stored).
 *
 * Three views:
 *   1. My Blockers — "What am I waiting on?" with transitive root-blocker chain
 *   2. Waiting on Me — "Who is blocked on my work?"
 *   3. Project Health — Full tree with dependency overlay and blocked nodes highlighted
 */

// ─── Types ──────────────────────────────────────────────────────

export interface BlockerChainItem {
  nodeId: string;
  nodeTitle: string;
  nodeStatus: string;
  ownerId: string;
  ownerName: string;
  teamId: string | null;
  teamName: string | null;
  depth: number;  // 0 = direct blocker, 1+ = transitive
}

export interface MyBlockerEntry {
  /** The node that is blocked (belongs to the requesting user) */
  blockedNodeId: string;
  blockedNodeTitle: string;
  blockedNodeStatus: string;
  projectId: string;
  projectName: string;
  /** The direct blocker */
  directBlockerId: string;
  directBlockerTitle: string;
  directBlockerStatus: string;
  directBlockerOwner: string;
  edgeId: string;
  edgeMode: string;
  edgeStatus: string;
  /** Full chain to root blocker */
  rootBlockerChain: BlockerChainItem[];
}

export interface WaitingOnMeEntry {
  /** The node that someone else depends on (owned by requesting user) */
  myNodeId: string;
  myNodeTitle: string;
  myNodeStatus: string;
  projectId: string;
  projectName: string;
  /** Who is waiting */
  waitingNodeId: string;
  waitingNodeTitle: string;
  waitingNodeOwner: string;
  waitingNodeOwnerName: string;
  edgeId: string;
  edgeMode: string;
  edgeStatus: string;
  /** How many transitive downstream nodes are affected */
  downstreamCount: number;
  /** When this dependency was created — i.e., how long they've been waiting */
  waitingSince: Date;
  /** Days the person has been waiting (computed) */
  waitingDays: number;
}

export interface ProjectHealthNode {
  id: string;
  title: string;
  context: string | null;
  nodeType: string;
  status: string;
  parentId: string | null;
  ownerId: string;
  ownerName: string;
  teamId: string | null;
  teamName: string | null;
  version: number;
  statusChangedAt: Date;
  /** Effective status: own status vs dependency-computed status */
  effectiveStatus: string;
  /** Warning if effectiveStatus != status */
  statusDiscrepancy: boolean;
  /** Unresolved dependencies */
  unresolvedDependencies: {
    edgeId: string;
    blockerNodeId: string;
    blockerTitle: string;
    blockerStatus: string;
    blockerOwner: string;
    edgeMode: string;
    edgeStatus: string;
  }[];
  /** Nodes depending on this one with unresolved edges */
  dependentsWaiting: number;
}

// ─── My Blockers View ───────────────────────────────────────────

/**
 * "What am I waiting on?"
 * 
 * Returns all nodes owned by the user that have unresolved dependency edges,
 * with the full transitive chain to the root blocker.
 */
export async function getMyBlockers(userId: string, maxDepth?: number): Promise<MyBlockerEntry[]> {
  // Step 1: Get all nodes owned by user that have unresolved outgoing edges
  const { rows: directBlockers } = await query<{
    blocked_node_id: string;
    blocked_title: string;
    blocked_status: string;
    project_id: string;
    project_name: string;
    blocker_node_id: string;
    blocker_title: string;
    blocker_status: string;
    blocker_owner: string;
    edge_id: string;
    edge_mode: string;
    edge_status: string;
  }>(
    `SELECT 
       n.id AS blocked_node_id,
       n.title AS blocked_title,
       n.status AS blocked_status,
       p.id AS project_id,
       p.name AS project_name,
       bn.id AS blocker_node_id,
       bn.title AS blocker_title,
       bn.status AS blocker_status,
       bu.name AS blocker_owner,
       de.id AS edge_id,
       de.mode AS edge_mode,
       de.status AS edge_status
     FROM nodes n
     JOIN dependency_edges de ON de.from_node_id = n.id
     JOIN nodes bn ON de.to_node_id = bn.id
     JOIN users bu ON bn.owner_id = bu.id
     JOIN projects p ON n.project_id = p.id
     WHERE n.owner_id = $1
       AND de.status IN ('unresolved', 'ack_pending')
     ORDER BY de.mode DESC, n.title`,
    [userId]
  );

  // Step 2: For each direct blocker, trace the transitive chain to root
  const entries: MyBlockerEntry[] = [];

  for (const row of directBlockers) {
    const chain = await traceRootBlockerChain(row.blocker_node_id, maxDepth);
    entries.push({
      blockedNodeId: row.blocked_node_id,
      blockedNodeTitle: row.blocked_title,
      blockedNodeStatus: row.blocked_status,
      projectId: row.project_id,
      projectName: row.project_name,
      directBlockerId: row.blocker_node_id,
      directBlockerTitle: row.blocker_title,
      directBlockerStatus: row.blocker_status,
      directBlockerOwner: row.blocker_owner,
      edgeId: row.edge_id,
      edgeMode: row.edge_mode,
      edgeStatus: row.edge_status,
      rootBlockerChain: chain,
    });
  }

  return entries;
}

/**
 * Trace the root blocker chain from a given node.
 * Follows unresolved dependency edges transitively until reaching a node
 * with no further unresolved dependencies (the root blocker).
 */
async function traceRootBlockerChain(nodeId: string, maxDepth: number = 20): Promise<BlockerChainItem[]> {
  const { rows } = await query<{
    node_id: string;
    node_title: string;
    node_status: string;
    owner_id: string;
    owner_name: string;
    team_id: string | null;
    team_name: string | null;
    depth: number;
  }>(
    `WITH RECURSIVE blocker_chain AS (
       -- Start from the direct blocker's own unresolved dependencies
       SELECT 
         bn.id AS node_id,
         bn.title AS node_title,
         bn.status AS node_status,
         bn.owner_id,
         u.name AS owner_name,
         bn.team_id,
         t.name AS team_name,
         1 AS depth
       FROM dependency_edges de
       JOIN nodes bn ON de.to_node_id = bn.id
       JOIN users u ON bn.owner_id = u.id
       LEFT JOIN teams t ON bn.team_id = t.id
       WHERE de.from_node_id = $1
         AND de.status IN ('unresolved', 'ack_pending')
       
       UNION ALL
       
       -- Follow the chain
       SELECT 
         bn.id,
         bn.title,
         bn.status,
         bn.owner_id,
         u.name,
         bn.team_id,
         t.name,
         bc.depth + 1
       FROM blocker_chain bc
       JOIN dependency_edges de ON de.from_node_id = bc.node_id
       JOIN nodes bn ON de.to_node_id = bn.id
       JOIN users u ON bn.owner_id = u.id
       LEFT JOIN teams t ON bn.team_id = t.id
       WHERE de.status IN ('unresolved', 'ack_pending')
         AND bc.depth < $2  -- configurable depth limit
     )
     SELECT DISTINCT ON (node_id) * FROM blocker_chain
     ORDER BY node_id, depth`,
    [nodeId, maxDepth]
  );

  return rows.map(r => ({
    nodeId: r.node_id,
    nodeTitle: r.node_title,
    nodeStatus: r.node_status,
    ownerId: r.owner_id,
    ownerName: r.owner_name,
    teamId: r.team_id,
    teamName: r.team_name,
    depth: r.depth,
  }));
}

// ─── Waiting on Me View ─────────────────────────────────────────

/**
 * "Who is blocked on my work?"
 * 
 * Returns all nodes owned by the user that have unresolved incoming edges
 * (i.e., other people's work depends on completing this).
 */
export async function getWaitingOnMe(userId: string, maxDepth?: number): Promise<WaitingOnMeEntry[]> {
  const { rows } = await query<{
    my_node_id: string;
    my_node_title: string;
    my_node_status: string;
    project_id: string;
    project_name: string;
    waiting_node_id: string;
    waiting_node_title: string;
    waiting_node_owner_id: string;
    waiting_node_owner_name: string;
    edge_id: string;
    edge_mode: string;
    edge_status: string;
    edge_created_at: Date;
  }>(
    `SELECT 
       n.id AS my_node_id,
       n.title AS my_node_title,
       n.status AS my_node_status,
       p.id AS project_id,
       p.name AS project_name,
       wn.id AS waiting_node_id,
       wn.title AS waiting_node_title,
       wn.owner_id AS waiting_node_owner_id,
       wu.name AS waiting_node_owner_name,
       de.id AS edge_id,
       de.mode AS edge_mode,
       de.status AS edge_status,
       de.created_at AS edge_created_at
     FROM nodes n
     JOIN dependency_edges de ON de.to_node_id = n.id
     JOIN nodes wn ON de.from_node_id = wn.id
     JOIN users wu ON wn.owner_id = wu.id
     JOIN projects p ON n.project_id = p.id
     WHERE n.owner_id = $1
       AND de.status IN ('unresolved', 'ack_pending')
     ORDER BY de.mode DESC, de.created_at ASC`,
    [userId]
  );

  // For each entry, count transitive downstream impact
  const entries: WaitingOnMeEntry[] = [];
  for (const row of rows) {
    const downstreamCount = await countTransitiveDownstream(row.waiting_node_id, maxDepth);
    const waitingSince = new Date(row.edge_created_at);
    const waitingDays = Math.floor(
      (Date.now() - waitingSince.getTime()) / (1000 * 60 * 60 * 24)
    );
    entries.push({
      myNodeId: row.my_node_id,
      myNodeTitle: row.my_node_title,
      myNodeStatus: row.my_node_status,
      projectId: row.project_id,
      projectName: row.project_name,
      waitingNodeId: row.waiting_node_id,
      waitingNodeTitle: row.waiting_node_title,
      waitingNodeOwner: row.waiting_node_owner_id,
      waitingNodeOwnerName: row.waiting_node_owner_name,
      edgeId: row.edge_id,
      edgeMode: row.edge_mode,
      edgeStatus: row.edge_status,
      downstreamCount,
      waitingSince,
      waitingDays,
    });
  }

  return entries;
}

/**
 * Count how many nodes transitively depend on a given node.
 * This shows the "blast radius" — helping prioritize what to complete first.
 */
async function countTransitiveDownstream(nodeId: string, maxDepth: number = 20): Promise<number> {
  const { rows } = await query<{ count: string }>(
    `WITH RECURSIVE downstream AS (
       SELECT from_node_id AS node_id, 1 AS depth
       FROM dependency_edges
       WHERE to_node_id = $1
         AND status IN ('unresolved', 'ack_pending')
       
       UNION
       
       SELECT de.from_node_id, d.depth + 1
       FROM dependency_edges de
       JOIN downstream d ON de.to_node_id = d.node_id
       WHERE de.status IN ('unresolved', 'ack_pending')
         AND d.depth < $2  -- configurable depth limit
     )
     SELECT COUNT(DISTINCT node_id) AS count FROM downstream`,
    [nodeId, maxDepth]
  );
  return parseInt(rows[0].count, 10);
}

// ─── Project Health View ────────────────────────────────────────

/**
 * Full project tree with dependency overlay.
 * 
 * Returns all nodes in the project with:
 *   - Effective status (computed from own status + dependency status)
 *   - Unresolved dependencies per node
 *   - Count of dependents waiting per node
 */
export async function getProjectHealth(projectId: string): Promise<ProjectHealthNode[]> {
  // Get all nodes with owner and team info
  const { rows: nodeRows } = await query<{
    id: string;
    title: string;
    context: string | null;
    node_type: string;
    status: string;
    parent_id: string | null;
    owner_id: string;
    owner_name: string;
    team_id: string | null;
    team_name: string | null;
    version: number;
    status_changed_at: Date;
  }>(
    `SELECT 
       n.id, n.title, n.context, n.node_type, n.status,
       n.parent_id, n.owner_id, u.name AS owner_name,
       n.team_id, t.name AS team_name,
       n.version, n.status_changed_at
     FROM nodes n
     JOIN users u ON n.owner_id = u.id
     LEFT JOIN teams t ON n.team_id = t.id
     WHERE n.project_id = $1
     ORDER BY n.created_at`,
    [projectId]
  );

  // Get all unresolved edges for nodes in this project
  const { rows: edgeRows } = await query<{
    edge_id: string;
    from_node_id: string;
    to_node_id: string;
    blocker_title: string;
    blocker_status: string;
    blocker_owner: string;
    edge_mode: string;
    edge_status: string;
  }>(
    `SELECT 
       de.id AS edge_id,
       de.from_node_id,
       de.to_node_id,
       bn.title AS blocker_title,
       bn.status AS blocker_status,
       bu.name AS blocker_owner,
       de.mode AS edge_mode,
       de.status AS edge_status
     FROM dependency_edges de
     JOIN nodes n ON de.from_node_id = n.id
     JOIN nodes bn ON de.to_node_id = bn.id
     JOIN users bu ON bn.owner_id = bu.id
     WHERE n.project_id = $1
       AND de.status IN ('unresolved', 'ack_pending')`,
    [projectId]
  );

  // Count incoming unresolved edges per node (dependents waiting)
  const { rows: incomingCounts } = await query<{
    node_id: string;
    count: string;
  }>(
    `SELECT de.to_node_id AS node_id, COUNT(*) AS count
     FROM dependency_edges de
     JOIN nodes n ON de.from_node_id = n.id
     WHERE n.project_id = $1
       AND de.status IN ('unresolved', 'ack_pending')
     GROUP BY de.to_node_id`,
    [projectId]
  );

  // Build lookup maps
  const edgesByFrom = new Map<string, typeof edgeRows>();
  for (const edge of edgeRows) {
    const list = edgesByFrom.get(edge.from_node_id) || [];
    list.push(edge);
    edgesByFrom.set(edge.from_node_id, list);
  }

  const incomingCountMap = new Map(incomingCounts.map(r => [r.node_id, parseInt(r.count, 10)]));

  // Compute effective status per node
  return nodeRows.map(node => {
    const unresolvedDeps = (edgesByFrom.get(node.id) || []).map(e => ({
      edgeId: e.edge_id,
      blockerNodeId: e.to_node_id,
      blockerTitle: e.blocker_title,
      blockerStatus: e.blocker_status,
      blockerOwner: e.blocker_owner,
      edgeMode: e.edge_mode,
      edgeStatus: e.edge_status,
    }));

    const hasUnresolvedBlockers = unresolvedDeps.some(d => d.edgeMode === 'active_blocker');
    const hasUnresolvedPending = unresolvedDeps.some(d => d.edgeMode === 'pending');

    // Effective status computation (the explicit rules from the plan):
    // - If own status is 'done' → effective is 'done' (owner has final authority)
    // - If own status is 'blocked' → effective is 'blocked'
    // - If own status is 'in_progress' and has unresolved active_blocker → effective is 'blocked'
    // - If own status is 'in_progress' and has unresolved pending → effective is 'in_progress' with warning
    // - Otherwise → own status
    let effectiveStatus = node.status;
    let hasPendingWarning = false;
    if (node.status === 'in_progress' && hasUnresolvedBlockers) {
      effectiveStatus = 'blocked';
    } else if (node.status === 'in_progress' && hasUnresolvedPending) {
      hasPendingWarning = true;
    }

    const statusDiscrepancy = effectiveStatus !== node.status;

    return {
      id: node.id,
      title: node.title,
      context: node.context,
      nodeType: node.node_type,
      status: node.status,
      parentId: node.parent_id,
      ownerId: node.owner_id,
      ownerName: node.owner_name,
      teamId: node.team_id,
      teamName: node.team_name,
      version: node.version,
      statusChangedAt: node.status_changed_at,
      effectiveStatus,
      statusDiscrepancy,
      hasPendingWarning,
      unresolvedDependencies: unresolvedDeps,
      dependentsWaiting: incomingCountMap.get(node.id) || 0,
    };
  });
}
