import { query } from '../../db/index.js';
import { eventBus } from '../../events/index.js';
import { findStaleNodes } from '../nodes/index.js';
import { autoAcknowledgeStaleEdges } from '../edges/index.js';
import { getMyBlockers, getWaitingOnMe } from '../views/index.js';
import { config } from '../../config/index.js';

// ─── Notification CRUD ──────────────────────────────────────────

export interface NotificationRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string | null;
  reference_node_id: string | null;
  reference_edge_id: string | null;
  read: boolean;
  created_at: Date;
}

export interface Notification {
  id: string;
  userId: string;
  type: string;
  title: string;
  body: string | null;
  referenceNodeId: string | null;
  referenceEdgeId: string | null;
  read: boolean;
  createdAt: Date;
}

function toNotification(row: NotificationRow): Notification {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    title: row.title,
    body: row.body,
    referenceNodeId: row.reference_node_id,
    referenceEdgeId: row.reference_edge_id,
    read: row.read,
    createdAt: row.created_at,
  };
}

export async function createNotification(
  userId: string,
  type: string,
  title: string,
  body?: string,
  referenceNodeId?: string,
  referenceEdgeId?: string
): Promise<Notification> {
  const { rows } = await query<NotificationRow>(
    `INSERT INTO notifications (user_id, type, title, body, reference_node_id, reference_edge_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [userId, type, title, body || null, referenceNodeId || null, referenceEdgeId || null]
  );
  return toNotification(rows[0]);
}

export async function getUnreadNotifications(userId: string): Promise<Notification[]> {
  const { rows } = await query<NotificationRow>(
    `SELECT * FROM notifications
     WHERE user_id = $1 AND read = false
     ORDER BY created_at DESC
     LIMIT 50`,
    [userId]
  );
  return rows.map(toNotification);
}

export async function getRecentNotifications(userId: string, limit: number = 20): Promise<Notification[]> {
  const { rows } = await query<NotificationRow>(
    `SELECT * FROM notifications
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [userId, limit]
  );
  return rows.map(toNotification);
}

export async function markNotificationRead(id: string, userId: string): Promise<boolean> {
  const { rowCount } = await query(
    'UPDATE notifications SET read = true WHERE id = $1 AND user_id = $2',
    [id, userId]
  );
  return (rowCount ?? 0) > 0;
}

export async function markAllRead(userId: string): Promise<void> {
  await query('UPDATE notifications SET read = true WHERE user_id = $1 AND read = false', [userId]);
}

// ─── Event-Driven Notification Creation ─────────────────────────

export function registerNotificationHandlers() {
  // When a dependency is resolved (node completed), notify the dependent owner
  eventBus.on('dependency.resolved', async (event) => {
    try {
      const { rows } = await query<{ owner_id: string; title: string }>(
        `SELECT n.owner_id, bn.title
         FROM nodes n
         JOIN nodes bn ON bn.id = $2
         WHERE n.id = $1`,
        [event.fromNodeId, event.toNodeId]
      );
      if (rows.length === 0) return;

      await createNotification(
        rows[0].owner_id,
        'dependency_resolved',
        `✅ "${rows[0].title}" is done — your task can proceed`,
        undefined,
        event.fromNodeId,
        event.edgeId
      );
    } catch (err) {
      console.error(
        `[notifyDependencyResolved] Failed for toNodeId=${event.toNodeId}, fromNodeId=${event.fromNodeId}:`,
        err
      );
    }
  }, 'notifyDependencyResolved');

  // When acknowledgment is required
  eventBus.on('dependency.ack_required', async (event) => {
    const { rows } = await query<{ owner_id: string; blocker_title: string; blocked_title: string }>(
      `SELECT 
         n.owner_id,
         bn.title AS blocker_title,
         n.title AS blocked_title
       FROM nodes n
       JOIN nodes bn ON bn.id = $2
       WHERE n.id = $1`,
      [event.fromNodeId, event.toNodeId]
    );
    if (rows.length === 0) return;

    await createNotification(
      rows[0].owner_id,
      'ack_required',
      `✅ "${rows[0].blocker_title}" completed — acknowledge for "${rows[0].blocked_title}"`,
      'Review and confirm: [Got it] or [Still blocked]',
      event.fromNodeId,
      event.edgeId
    );
  }, 'notifyAckRequired');

  // When someone creates a blocking edge, notify the blocker's owner
  eventBus.on('dependency.created', async (event) => {
    if (event.mode !== 'active_blocker') return;

    const { rows } = await query<{ blocker_owner_id: string; blocked_title: string; blocker_title: string }>(
      `SELECT 
         bn.owner_id AS blocker_owner_id,
         n.title AS blocked_title,
         bn.title AS blocker_title
       FROM nodes n
       JOIN nodes bn ON bn.id = $2
       WHERE n.id = $1`,
      [event.fromNodeId, event.toNodeId]
    );
    if (rows.length === 0) return;

    await createNotification(
      rows[0].blocker_owner_id,
      'blocked_by_you',
      `⚠️ "${rows[0].blocked_title}" is blocked waiting on your "${rows[0].blocker_title}"`,
      undefined,
      event.toNodeId,
      event.edgeId
    );
  }, 'notifyBlockedByYou');
}

// ─── Daily Digest ───────────────────────────────────────────────

/**
 * Generate daily digest for a user.
 * Called by cron job.
 * 
 * Content:
 *   - N items waiting on you
 *   - N blockers resolved since last digest
 *   - Staleness warnings
 */
export async function generateDailyDigest(userId: string): Promise<Notification | null> {
  const waiting = await getWaitingOnMe(userId);
  const blockers = await getMyBlockers(userId);

  const waitingCount = waiting.length;
  const blockerCount = blockers.length;

  // Check for stale nodes owned by this user
  const staleNodes = await findStaleNodes(config.notifications.stalenessThresholdDays);
  const myStaleNodes = staleNodes.filter(n => n.ownerId === userId);

  // Only create digest if there's something to report
  if (waitingCount === 0 && blockerCount === 0 && myStaleNodes.length === 0) {
    return null;
  }

  const parts: string[] = [];
  if (waitingCount > 0) {
    parts.push(`${waitingCount} item${waitingCount > 1 ? 's' : ''} waiting on you`);
  }
  if (blockerCount > 0) {
    parts.push(`${blockerCount} blocker${blockerCount > 1 ? 's' : ''} on your work`);
  }
  if (myStaleNodes.length > 0) {
    parts.push(`${myStaleNodes.length} stale item${myStaleNodes.length > 1 ? 's' : ''} (no update in ${config.notifications.stalenessThresholdDays}+ days)`);
  }

  const title = `📋 Daily digest: ${parts.join(' · ')}`;

  let body = '';
  if (waitingCount > 0) {
    const topWaiting = waiting.slice(0, 3).map(w => `  • "${w.myNodeTitle}" (${w.downstreamCount} downstream)`).join('\n');
    body += `Waiting on you:\n${topWaiting}\n`;
  }
  if (blockerCount > 0) {
    const topBlockers = blockers.slice(0, 3).map(b => `  • "${b.blockedNodeTitle}" ← blocked by "${b.directBlockerTitle}"`).join('\n');
    body += `Your blockers:\n${topBlockers}\n`;
  }
  if (myStaleNodes.length > 0) {
    const topStale = myStaleNodes.slice(0, 3).map(n => {
      const since = n.statusChangedAt ? new Date(n.statusChangedAt).toISOString().split('T')[0] : 'unknown date';
      return `  • "${n.title}" (in-progress since ${since})`;
    }).join('\n');
    body += `Stale items:\n${topStale}`;
  }

  return createNotification(userId, 'digest', title, body.trim());
}

/**
 * Run daily digest for all users + auto-ack stale edges.
 * Called by cron.
 */
export async function runDailyDigestCron(): Promise<void> {
  console.log('[Digest] Running daily digest...');

  // Auto-acknowledge edges pending for > 48 hours
  const autoAcked = await autoAcknowledgeStaleEdges();
  if (autoAcked.length > 0) {
    console.log(`[Digest] Auto-acknowledged ${autoAcked.length} stale edges`);
  }

  // Generate digest for all users
  const { rows: users } = await query<{ id: string }>('SELECT id FROM users');
  let generated = 0;

  for (const user of users) {
    try {
      const digest = await generateDailyDigest(user.id);
      if (digest) generated++;
    } catch (err) {
      console.error(`[Digest] Failed to generate digest for user ${user.id}:`, err);
    }
  }

  console.log(`[Digest] Generated ${generated} digests for ${users.length} users`);
}
