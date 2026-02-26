import { describe, it, expect } from 'vitest';
import { z } from 'zod';

// Test the Zod schemas used in edge routes (re-declare here since they're module-scoped)
const createEdgeSchema = z.object({
  fromNodeId: z.string().uuid(),
  toNodeId: z.string().uuid(),
});

const blockSchema = z.object({
  blockedNodeId: z.string().uuid(),
  blockerNodeId: z.string().uuid(),
});

const changeBlockerSchema = z.object({
  newBlockerNodeId: z.string().uuid(),
});

const staleEdgesQuerySchema = z.object({
  projectId: z.string().uuid().optional(),
});

describe('Edge route schemas', () => {
  describe('createEdgeSchema', () => {
    it('accepts valid UUIDs', () => {
      const result = createEdgeSchema.safeParse({
        fromNodeId: '550e8400-e29b-41d4-a716-446655440000',
        toNodeId: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
      });
      expect(result.success).toBe(true);
    });

    it('rejects non-UUID strings', () => {
      const result = createEdgeSchema.safeParse({
        fromNodeId: 'not-a-uuid',
        toNodeId: '550e8400-e29b-41d4-a716-446655440000',
      });
      expect(result.success).toBe(false);
    });

    it('rejects missing fields', () => {
      const result = createEdgeSchema.safeParse({ fromNodeId: '550e8400-e29b-41d4-a716-446655440000' });
      expect(result.success).toBe(false);
    });
  });

  describe('blockSchema', () => {
    it('accepts valid UUIDs', () => {
      const result = blockSchema.safeParse({
        blockedNodeId: '550e8400-e29b-41d4-a716-446655440000',
        blockerNodeId: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
      });
      expect(result.success).toBe(true);
    });

    it('rejects non-UUID blockerNodeId', () => {
      const result = blockSchema.safeParse({
        blockedNodeId: '550e8400-e29b-41d4-a716-446655440000',
        blockerNodeId: '123',
      });
      expect(result.success).toBe(false);
    });
  });

  describe('changeBlockerSchema', () => {
    it('accepts a valid UUID', () => {
      const result = changeBlockerSchema.safeParse({
        newBlockerNodeId: '550e8400-e29b-41d4-a716-446655440000',
      });
      expect(result.success).toBe(true);
    });

    it('rejects missing newBlockerNodeId', () => {
      const result = changeBlockerSchema.safeParse({});
      expect(result.success).toBe(false);
    });
  });

  describe('staleEdgesQuerySchema', () => {
    it('accepts valid UUID projectId', () => {
      const result = staleEdgesQuerySchema.safeParse({
        projectId: '550e8400-e29b-41d4-a716-446655440000',
      });
      expect(result.success).toBe(true);
    });

    it('accepts empty object (projectId is optional)', () => {
      const result = staleEdgesQuerySchema.safeParse({});
      expect(result.success).toBe(true);
    });

    it('rejects invalid UUID projectId', () => {
      const result = staleEdgesQuerySchema.safeParse({ projectId: 'not-a-uuid' });
      expect(result.success).toBe(false);
    });
  });
});

// Test the edge state machine (valid transitions logic)
describe('Edge state machine transitions', () => {
  const VALID_TRANSITIONS: Record<string, Record<string, string[]>> = {
    pending: {
      unresolved: ['fulfilled'],
    },
    active_blocker: {
      unresolved: ['fulfilled', 'ack_pending'],
      ack_pending: ['acknowledged', 'unresolved'],
    },
  };

  function isValidTransition(mode: string, currentStatus: string, nextStatus: string): boolean {
    const allowed = VALID_TRANSITIONS[mode]?.[currentStatus];
    return !!allowed && allowed.includes(nextStatus);
  }

  describe('pending mode', () => {
    it('allows unresolved → fulfilled', () => {
      expect(isValidTransition('pending', 'unresolved', 'fulfilled')).toBe(true);
    });

    it('rejects unresolved → ack_pending', () => {
      expect(isValidTransition('pending', 'unresolved', 'ack_pending')).toBe(false);
    });

    it('rejects fulfilled → anything (terminal state)', () => {
      expect(isValidTransition('pending', 'fulfilled', 'unresolved')).toBe(false);
    });
  });

  describe('active_blocker mode', () => {
    it('allows unresolved → fulfilled', () => {
      expect(isValidTransition('active_blocker', 'unresolved', 'fulfilled')).toBe(true);
    });

    it('allows unresolved → ack_pending', () => {
      expect(isValidTransition('active_blocker', 'unresolved', 'ack_pending')).toBe(true);
    });

    it('allows ack_pending → acknowledged', () => {
      expect(isValidTransition('active_blocker', 'ack_pending', 'acknowledged')).toBe(true);
    });

    it('allows ack_pending → unresolved (rejection)', () => {
      expect(isValidTransition('active_blocker', 'ack_pending', 'unresolved')).toBe(true);
    });

    it('rejects unresolved → acknowledged (must go through ack_pending)', () => {
      expect(isValidTransition('active_blocker', 'unresolved', 'acknowledged')).toBe(false);
    });

    it('rejects acknowledged → anything (terminal state)', () => {
      expect(isValidTransition('active_blocker', 'acknowledged', 'unresolved')).toBe(false);
    });
  });

  describe('unknown mode', () => {
    it('rejects all transitions for invalid mode', () => {
      expect(isValidTransition('invalid_mode', 'unresolved', 'fulfilled')).toBe(false);
    });
  });
});
