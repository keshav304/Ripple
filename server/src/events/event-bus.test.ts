import { describe, it, expect, beforeEach, vi } from 'vitest';

// We need to mock the db module before importing event-bus
vi.mock('../db/index.js', () => ({
  query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
}));

// Dynamic import after mock setup
const { EventBus } = await (async () => {
  // Import the module — we'll create fresh instances instead of using the singleton
  const mod = await import('./event-bus.js');
  // EventBus is not exported directly, so we test via the singleton + clear
  return { EventBus: null, eventBus: mod.eventBus };
})();

import { eventBus } from './event-bus.js';
import type { DomainEvent, NodeStatusChangedEvent } from './event-bus.js';

function createTestEvent(overrides?: Partial<NodeStatusChangedEvent>): NodeStatusChangedEvent {
  return {
    type: 'node.status_changed',
    nodeId: 'node-1',
    projectId: 'proj-1',
    nodeVersion: 1,
    oldStatus: 'in_progress',
    newStatus: 'done',
    actorId: 'user-1',
    timestamp: new Date(),
    ...overrides,
  };
}

describe('EventBus', () => {
  beforeEach(() => {
    eventBus.clear();
  });

  it('calls registered handler when event is emitted', async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    eventBus.on('node.status_changed', handler, 'testHandler');

    const event = createTestEvent();
    await eventBus.emit(event);

    expect(handler).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledWith(event);
  });

  it('calls multiple handlers for the same event type', async () => {
    const handler1 = vi.fn().mockResolvedValue(undefined);
    const handler2 = vi.fn().mockResolvedValue(undefined);
    eventBus.on('node.status_changed', handler1, 'handler1');
    eventBus.on('node.status_changed', handler2, 'handler2');

    await eventBus.emit(createTestEvent());

    expect(handler1).toHaveBeenCalledOnce();
    expect(handler2).toHaveBeenCalledOnce();
  });

  it('does not call handlers for unrelated event types', async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    eventBus.on('dependency.created', handler, 'wrongType');

    await eventBus.emit(createTestEvent());

    expect(handler).not.toHaveBeenCalled();
  });

  it('catches handler errors without throwing', async () => {
    const failingHandler = vi.fn().mockRejectedValue(new Error('handler boom'));
    eventBus.on('node.status_changed', failingHandler, 'failHandler');

    // Should not throw
    await expect(eventBus.emit(createTestEvent())).resolves.toBeUndefined();
  });

  it('adds failed handler events to dead letter queue', async () => {
    const failingHandler = vi.fn().mockRejectedValue(new Error('handler boom'));
    eventBus.on('node.status_changed', failingHandler, 'failHandler');

    await eventBus.emit(createTestEvent());

    expect(eventBus.deadLetterCount).toBe(1);
    const entries = eventBus.getDeadLetterEntries();
    expect(entries[0].handlerName).toBe('failHandler');
    expect(entries[0].error).toBe('handler boom');
    expect(entries[0].retryCount).toBe(0);
  });

  it('clear() removes all handlers and dead letter entries', async () => {
    const handler = vi.fn().mockRejectedValue(new Error('fail'));
    eventBus.on('node.status_changed', handler, 'handler');
    await eventBus.emit(createTestEvent());

    expect(eventBus.deadLetterCount).toBe(1);

    eventBus.clear();

    expect(eventBus.deadLetterCount).toBe(0);
    // Emitting again should not call the cleared handler
    await eventBus.emit(createTestEvent());
    expect(handler).toHaveBeenCalledTimes(1); // only the call before clear
  });

  it('successful handlers do not enter dead letter queue', async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    eventBus.on('node.status_changed', handler, 'goodHandler');

    await eventBus.emit(createTestEvent());

    expect(eventBus.deadLetterCount).toBe(0);
  });
});
