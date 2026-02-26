import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  createProactiveEdge,
  markBlockedBy,
  acknowledgeDependency,
  rejectCompletion,
  changeBlocker,
  findStaleEdges,
  getOutgoingEdges,
  getIncomingEdges,
  removeEdge,
} from './edges.service.js';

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

export async function edgeRoutes(app: FastifyInstance) {
  app.addHook('onRequest', app.authenticate);

  // Create proactive (planned) dependency
  app.post('/api/edges', async (request: FastifyRequest, reply: FastifyReply) => {
    const body = createEdgeSchema.parse(request.body);
    try {
      const edge = await createProactiveEdge(body.fromNodeId, body.toNodeId, request.user.id);
      return reply.status(201).send({ edge });
    } catch (err: any) {
      if (err.message?.includes('circular')) {
        return reply.status(422).send({ error: err.message });
      }
      throw err;
    }
  });

  // Blocking-as-creation: mark blocked + create/promote edge
  app.post('/api/edges/block', async (request: FastifyRequest, reply: FastifyReply) => {
    const body = blockSchema.parse(request.body);
    try {
      const result = await markBlockedBy(body.blockedNodeId, body.blockerNodeId, request.user.id);
      return reply.status(201).send(result);
    } catch (err: any) {
      if (err.message?.includes('circular')) {
        return reply.status(422).send({ error: err.message });
      }
      throw err;
    }
  });

  // Acknowledge dependency (one-click "Got it")
  app.post('/api/edges/:id/ack', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const edge = await acknowledgeDependency(request.params.id, request.user.id);
    if (!edge) return reply.status(404).send({ error: 'Edge not found or not awaiting acknowledgment' });
    return { edge };
  });

  // Reject completion ("Still blocked")
  app.post('/api/edges/:id/reject', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const edge = await rejectCompletion(request.params.id, request.user.id);
    if (!edge) return reply.status(404).send({ error: 'Edge not found or not awaiting acknowledgment' });
    return { edge };
  });

  // Get edges for a node (outgoing = I depend on, incoming = depends on me)
  app.get('/api/nodes/:id/edges/outgoing', async (request: FastifyRequest<{ Params: { id: string } }>) => {
    const edges = await getOutgoingEdges(request.params.id);
    return { edges };
  });

  app.get('/api/nodes/:id/edges/incoming', async (request: FastifyRequest<{ Params: { id: string } }>) => {
    const edges = await getIncomingEdges(request.params.id);
    return { edges };
  });

  // Remove an edge
  app.delete('/api/edges/:id', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const removed = await removeEdge(request.params.id);
    if (!removed) return reply.status(404).send({ error: 'Edge not found' });
    return { success: true };
  });

  // Change blocker: reassign edge to a different blocker node
  app.patch('/api/edges/:id/blocker', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const body = changeBlockerSchema.parse(request.body);
    try {
      const edge = await changeBlocker(request.params.id, body.newBlockerNodeId, request.user.id);
      if (!edge) return reply.status(404).send({ error: 'Edge not found' });
      return { edge };
    } catch (err: any) {
      if (err.message?.includes('cycle') || err.message?.includes('itself') || err.message?.includes('only change')) {
        return reply.status(422).send({ error: err.message });
      }
      throw err;
    }
  });

  // Get stale edges (pending edges that may no longer be relevant)
  app.get('/api/edges/stale', async (request: FastifyRequest<{ Querystring: { projectId?: string } }>, reply: FastifyReply) => {
    const validation = staleEdgesQuerySchema.safeParse(request.query);
    if (!validation.success) {
      return reply.status(400).send({ error: 'Invalid query parameters', details: validation.error.issues });
    }
    const edges = await findStaleEdges(validation.data.projectId);
    return { edges };
  });
}
