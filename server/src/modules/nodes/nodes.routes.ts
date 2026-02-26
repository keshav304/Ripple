import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  createNode,
  getNode,
  getNodesByProject,
  getChildNodes,
  updateNode,
  changeNodeStatus,
  getNodesByOwner,
  type NodeType,
  type NodeStatus,
} from './nodes.service.js';
import { createTeam, listTeams, getTeam, updateTeam } from './teams.service.js';
import { ConflictError, ForbiddenTransitionError } from '../../utils/errors.js';

const createNodeSchema = z.object({
  title: z.string().min(1).max(120),
  context: z.string().max(300).optional(),
  url: z.string().url().max(2048).optional(),
  nodeType: z.enum(['stream', 'task']),
  projectId: z.string().uuid(),
  parentId: z.string().uuid().optional(),
  ownerId: z.string().uuid().optional(),
  teamId: z.string().uuid().optional(),
});

const updateNodeSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  context: z.string().max(300).nullable().optional(),
  url: z.string().url().max(2048).nullable().optional(),
  ownerId: z.string().uuid().optional(),
  teamId: z.string().uuid().nullable().optional(),
});

const changeStatusSchema = z.object({
  status: z.enum(['not_started', 'in_progress', 'done']),
  // 'blocked' status is set via the edge module (blocking-as-creation flow)
  version: z.number().int().optional(), // optimistic concurrency — if provided, 409 on mismatch
});

const createTeamSchema = z.object({
  name: z.string().min(1).max(120),
  timezone: z.string().optional(),
});

const updateTeamSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  timezone: z.string().optional(),
});

export async function nodeRoutes(app: FastifyInstance) {
  app.addHook('onRequest', app.authenticate);

  // ─── Team Routes ────────────────────────────────────────────
  app.post('/api/teams', async (request: FastifyRequest, reply: FastifyReply) => {
    const body = createTeamSchema.parse(request.body);
    const team = await createTeam(body.name, body.timezone);
    return reply.status(201).send({ team });
  });

  app.get('/api/teams', async () => {
    return { teams: await listTeams() };
  });

  app.get('/api/teams/:id', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const team = await getTeam(request.params.id);
    if (!team) return reply.status(404).send({ error: 'Team not found' });
    return { team };
  });

  app.patch('/api/teams/:id', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const body = updateTeamSchema.parse(request.body);
    const team = await updateTeam(request.params.id, body);
    if (!team) return reply.status(404).send({ error: 'Team not found' });
    return { team };
  });

  // ─── Node Routes ───────────────────────────────────────────

  // Create node (stream or task)
  app.post('/api/nodes', async (request: FastifyRequest, reply: FastifyReply) => {
    const body = createNodeSchema.parse(request.body);
    const node = await createNode({
      ...body,
      ownerId: body.ownerId || request.user.id,
    });
    return reply.status(201).send({ node });
  });

  // Get single node
  app.get('/api/nodes/:id', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const node = await getNode(request.params.id);
    if (!node) return reply.status(404).send({ error: 'Node not found' });
    return { node };
  });

  // Get all nodes for a project
  app.get('/api/projects/:projectId/nodes', async (request: FastifyRequest<{ Params: { projectId: string } }>) => {
    const nodes = await getNodesByProject(request.params.projectId);
    return { nodes };
  });

  // Get children of a node
  app.get('/api/nodes/:id/children', async (request: FastifyRequest<{ Params: { id: string } }>) => {
    const children = await getChildNodes(request.params.id);
    return { children };
  });

  // Update node metadata
  app.patch('/api/nodes/:id', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const body = updateNodeSchema.parse(request.body);
    const node = await updateNode(request.params.id, body, request.user.id);
    if (!node) return reply.status(404).send({ error: 'Node not found' });
    return { node };
  });

  // Change node status (not_started, in_progress, done)
  // 'blocked' is handled by POST /api/edges/block
  app.patch('/api/nodes/:id/status', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const body = changeStatusSchema.parse(request.body);
    try {
      const node = await changeNodeStatus(request.params.id, body.status, request.user.id, body.version);
      if (!node) return reply.status(404).send({ error: 'Node not found' });
      return { node };
    } catch (err: any) {
      if (err instanceof ConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      if (err instanceof ForbiddenTransitionError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  // Get current user's nodes (across projects)
  app.get('/api/my/nodes', async (request: FastifyRequest) => {
    const nodes = await getNodesByOwner(request.user.id);
    return { nodes };
  });
}
