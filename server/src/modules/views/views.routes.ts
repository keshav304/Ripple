import { FastifyInstance, FastifyRequest } from 'fastify';
import { getMyBlockers, getWaitingOnMe, getProjectHealth } from './views.service.js';

const MAX_DEPTH = 100;

function parseMaxDepth(raw: string | undefined): number | undefined | 'invalid' {
  if (raw === undefined) return undefined;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0) return 'invalid';
  if (num > MAX_DEPTH) return 'invalid';
  return num;
}

export async function viewRoutes(app: FastifyInstance) {
  app.addHook('onRequest', app.authenticate);

  // "What am I waiting on?" — transitive root-blocker chain
  app.get('/api/views/my-blockers', async (request: FastifyRequest<{ Querystring: { maxDepth?: string } }>, reply) => {
    const maxDepth = parseMaxDepth(request.query.maxDepth);
    if (maxDepth === 'invalid') {
      return reply.status(400).send({ error: `maxDepth must be an integer between 0 and ${MAX_DEPTH}` });
    }
    const blockers = await getMyBlockers(request.user.id, maxDepth);
    return { blockers, count: blockers.length };
  });

  // "Who is blocked on my work?" — with downstream impact count
  app.get('/api/views/waiting-on-me', async (request: FastifyRequest<{ Querystring: { maxDepth?: string } }>, reply) => {
    const maxDepth = parseMaxDepth(request.query.maxDepth);
    if (maxDepth === 'invalid') {
      return reply.status(400).send({ error: `maxDepth must be an integer between 0 and ${MAX_DEPTH}` });
    }
    const waiting = await getWaitingOnMe(request.user.id, maxDepth);
    return { waiting, count: waiting.length };
  });

  // Project health — full tree with effective status + dependency overlay
  app.get('/api/views/project-health/:projectId', async (request: FastifyRequest<{ Params: { projectId: string } }>) => {
    const nodes = await getProjectHealth(request.params.projectId);
    
    // Compute summary stats
    const total = nodes.length;
    const blocked = nodes.filter(n => n.effectiveStatus === 'blocked').length;
    const done = nodes.filter(n => n.status === 'done').length;
    const inProgress = nodes.filter(n => n.status === 'in_progress').length;
    const discrepancies = nodes.filter(n => n.statusDiscrepancy).length;

    return {
      nodes,
      summary: { total, blocked, done, inProgress, discrepancies },
    };
  });
}
