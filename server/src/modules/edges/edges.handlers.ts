import { eventBus } from '../../events/index.js';
import { resolveEdgesForCompletedNode } from './edges.service.js';

/**
 * Register event handlers for edge-related side effects.
 * 
 * The key flow:
 *   node.status_changed → 'done' → resolve all edges where this node was the blocker
 */
export function registerEdgeEventHandlers() {
  eventBus.on('node.status_changed', async (event) => {
    if (event.newStatus === 'done') {
      try {
        await resolveEdgesForCompletedNode(event.nodeId, event.actorId);
      } catch (err) {
        console.error(
          `[EdgeHandler] resolveEdgesForCompletedNode failed for nodeId=${event.nodeId}, actorId=${event.actorId}:`,
          err
        );
      }
    }
  }, 'resolveEdgesOnDone');
}
