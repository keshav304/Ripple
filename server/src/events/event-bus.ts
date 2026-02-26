/**
 * Domain Event Bus
 * 
 * In-process event emitter that decouples core graph operations from
 * side effects (notifications, impact logging, digest accumulation).
 * 
 * Design:
 *   - Typed events with discriminated union
 *   - Async handlers (non-blocking — fire and forget with error logging)
 *   - Single instance per process
 *   - Dead letter queue with retry persistence for failed handlers
 *   - No external message broker for MVP (in-process EventEmitter)
 * 
 * Future: swap to Redis Streams or similar when multi-process is needed.
 */

import { query } from '../db/index.js';
import { randomUUID } from 'node:crypto';

export interface NodeStatusChangedEvent {
  type: 'node.status_changed';
  nodeId: string;
  projectId: string;
  nodeVersion: number;
  oldStatus: string;
  newStatus: string;
  actorId: string;
  timestamp: Date;
}

export interface DependencyCreatedEvent {
  type: 'dependency.created';
  edgeId: string;
  fromNodeId: string;
  toNodeId: string;
  mode: 'pending' | 'active_blocker';
  actorId: string;
  timestamp: Date;
}

export interface DependencyResolvedEvent {
  type: 'dependency.resolved';
  edgeId: string;
  fromNodeId: string;
  toNodeId: string;
  actorId: string;
  timestamp: Date;
}

export interface AckRequiredEvent {
  type: 'dependency.ack_required';
  edgeId: string;
  fromNodeId: string;
  toNodeId: string;
  completedByActorId: string;
  timestamp: Date;
}

export interface AckReceivedEvent {
  type: 'dependency.ack_received';
  edgeId: string;
  fromNodeId: string;
  toNodeId: string;
  actorId: string;
  timestamp: Date;
}

export interface NodeContextChangedEvent {
  type: 'node.context_changed';
  nodeId: string;
  projectId: string;
  nodeVersion: number;
  actorId: string;
  timestamp: Date;
}

export interface NodeOwnerChangedEvent {
  type: 'node.owner_changed';
  nodeId: string;
  projectId: string;
  nodeVersion: number;
  oldOwnerId: string;
  newOwnerId: string;
  actorId: string;
  timestamp: Date;
}

export type DomainEvent =
  | NodeStatusChangedEvent
  | DependencyCreatedEvent
  | DependencyResolvedEvent
  | AckRequiredEvent
  | AckReceivedEvent
  | NodeContextChangedEvent
  | NodeOwnerChangedEvent;

type EventType = DomainEvent['type'];

type EventOfType<T extends EventType> = Extract<DomainEvent, { type: T }>;

type Handler<T extends EventType> = (event: EventOfType<T>) => Promise<void>;

// ─── Failed Event (in-memory dead letter entry) ─────────────────

interface FailedEventEntry {
  id: string;
  event: DomainEvent;
  handlerName: string;
  error: string;
  retryCount: number;
  maxRetries: number;
  nextRetryAt: Date;
  createdAt: Date;
}

class EventBus {
  private handlers: Map<EventType, { name: string; fn: Handler<any> }[]> = new Map();
  private deadLetterQueue: FailedEventEntry[] = [];
  private retryIntervalMs = 60_000; // 1 minute between retries
  private maxRetries = 3;
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private retryInFlight = false;

  /** Subscribe to a specific event type */
  on<T extends EventType>(type: T, handler: Handler<T>, handlerName?: string): void {
    const existing = this.handlers.get(type) || [];
    existing.push({ name: handlerName || handler.name || 'anonymous', fn: handler });
    this.handlers.set(type, existing);
  }

  /** Emit an event — all handlers fire async, failures go to dead letter queue */
  async emit(event: DomainEvent): Promise<void> {
    const handlers = this.handlers.get(event.type) || [];
    const results = handlers.map(async (handler) => {
      try {
        await handler.fn(event);
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        console.error(`[EventBus] Handler "${handler.name}" failed for ${event.type}:`, err);

        // Add to dead letter queue
        const dlId = randomUUID();
        const dlEntry: FailedEventEntry = {
          id: dlId,
          event,
          handlerName: handler.name,
          error: errorMessage,
          retryCount: 0,
          maxRetries: this.maxRetries,
          nextRetryAt: new Date(Date.now() + this.retryIntervalMs),
          createdAt: new Date(),
        };
        this.deadLetterQueue.push(dlEntry);

        // Persist to database
        await this.persistFailedEvent(dlEntry).catch(dbErr => {
          console.error('[EventBus] Failed to persist dead letter entry:', dbErr);
        });
      }
    });
    await Promise.allSettled(results);
  }

  /** Persist a failed event to the failed_events table */
  private async persistFailedEvent(entry: FailedEventEntry): Promise<void> {
    await query(
      `INSERT INTO failed_events (id, event_type, payload, error_message, retry_count, max_retries, next_retry_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        entry.id,
        entry.event.type,
        JSON.stringify(entry.event),
        entry.error,
        entry.retryCount,
        entry.maxRetries,
        entry.nextRetryAt,
      ]
    );
  }

  /** Start the retry sweep — runs every retryIntervalMs */
  startRetrySweep(): void {
    if (this.retryTimer) return;
    this.retryTimer = setInterval(() => this.retryFailedEvents(), this.retryIntervalMs);
    console.log(`[EventBus] Retry sweep started (every ${this.retryIntervalMs / 1000}s)`);
  }

  /** Stop the retry sweep */
  stopRetrySweep(): void {
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /** Retry failed events from the in-memory dead letter queue */
  private async retryFailedEvents(): Promise<void> {
    if (this.retryInFlight) return;
    this.retryInFlight = true;

    try {
      const now = new Date();
      const ready = this.deadLetterQueue.filter(
        e => e.retryCount < e.maxRetries && e.nextRetryAt <= now
      );

      if (ready.length === 0) return;

      console.log(`[EventBus] Retrying ${ready.length} failed event(s)...`);

      const toRemove = new Set<FailedEventEntry>();

      for (const entry of ready) {
        const handlers = this.handlers.get(entry.event.type) || [];
        const handler = handlers.find(h => h.name === entry.handlerName);

        if (!handler) {
          // Handler no longer registered — mark as abandoned in DB then remove from queue
          try {
            await query(
              `UPDATE failed_events SET resolved_at = now(), error_message = 'Handler no longer registered'
               WHERE id = $1 AND resolved_at IS NULL`,
              [entry.id]
            );
          } catch (dbErr) {
            console.error(`[EventBus] Failed to mark orphaned entry ${entry.id} as resolved in DB:`, dbErr);
          }
          toRemove.add(entry);
          continue;
        }

        entry.retryCount++;

        try {
          await handler.fn(entry.event);
          // Success — remove from queue and mark resolved in DB
          toRemove.add(entry);
          await query(
            `UPDATE failed_events SET resolved_at = now()
             WHERE id = $1 AND resolved_at IS NULL`,
            [entry.id]
          ).catch((dbErr) => {
            console.error(`[EventBus] Failed to mark entry ${entry.id} as resolved in DB:`, dbErr);
          });
          console.log(`[EventBus] Retry succeeded for "${entry.handlerName}" (${entry.event.type})`);
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          entry.error = errorMessage;
          entry.nextRetryAt = new Date(
            Date.now() + this.retryIntervalMs * Math.pow(2, entry.retryCount) // exponential backoff
          );
          console.error(
            `[EventBus] Retry ${entry.retryCount}/${entry.maxRetries} failed for "${entry.handlerName}":`,
            errorMessage
          );

          if (entry.retryCount >= entry.maxRetries) {
            console.error(
              `[EventBus] ABANDONED: "${entry.handlerName}" for ${entry.event.type} after ${entry.maxRetries} retries`
            );
            // Keep in DB for forensics — mark retry_count = max_retries
            await query(
              `UPDATE failed_events SET retry_count = $1, error_message = $2
               WHERE id = $3 AND resolved_at IS NULL`,
              [entry.retryCount, errorMessage, entry.id]
            ).catch((dbErr) => {
              console.error(`[EventBus] Failed to update abandoned entry ${entry.id} in DB:`, dbErr);
            });
            toRemove.add(entry);
          }
        }
      }

      // Single filter pass to remove processed entries
      this.deadLetterQueue = this.deadLetterQueue.filter(e => !toRemove.has(e));
    } finally {
      this.retryInFlight = false;
    }
  }

  /** Get the current dead letter queue size */
  get deadLetterCount(): number {
    return this.deadLetterQueue.length;
  }

  /** Get dead letter entries (for metrics/debugging) */
  getDeadLetterEntries(): ReadonlyArray<FailedEventEntry> {
    return this.deadLetterQueue;
  }

  /** Remove all handlers (useful for testing) */
  clear(): void {
    this.handlers.clear();
    this.deadLetterQueue = [];
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryInFlight = false;
  }
}

// Singleton
export const eventBus = new EventBus();
