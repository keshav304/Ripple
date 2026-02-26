import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  createProject,
  getProject,
  listProjects,
  updateProjectSettings,
  addProjectMember,
  getProjectMembers,
  isProjectMember,
  isProjectOwner,
} from './projects.service.js';

const createProjectSchema = z.object({
  name: z.string().min(1).max(120),
  context: z.string().max(300).optional(),
  requireDependentAck: z.boolean().optional(),
  preventPrematureStart: z.boolean().optional(),
  requireBlockerResolutionForDone: z.boolean().optional(),
  maxDependencyDepth: z.number().int().min(1).max(100).optional(),
});

const updateSettingsSchema = z.object({
  requireDependentAck: z.boolean().optional(),
  preventPrematureStart: z.boolean().optional(),
  requireBlockerResolutionForDone: z.boolean().optional(),
  maxDependencyDepth: z.number().int().min(1).max(100).optional(),
});

const addMemberSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(['admin', 'member']).optional(),
});

export async function projectRoutes(app: FastifyInstance) {
  // All project routes require auth
  app.addHook('onRequest', app.authenticate);

  // Create project
  app.post('/api/projects', async (request: FastifyRequest, reply: FastifyReply) => {
    const validation = createProjectSchema.safeParse(request.body);
    if (!validation.success) {
      return reply.status(400).send({ error: 'Validation error', details: validation.error.issues });
    }
    const result = await createProject({
      ...validation.data,
      ownerId: request.user.id,
    });
    return reply.status(201).send(result);
  });

  // List user's projects
  app.get('/api/projects', async (request: FastifyRequest) => {
    const projects = await listProjects(request.user.id);
    return { projects };
  });

  // Get single project
  app.get('/api/projects/:id', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    if (!(await isProjectMember(request.params.id, request.user.id))) {
      return reply.status(403).send({ error: 'Forbidden' });
    }
    const project = await getProject(request.params.id);
    if (!project) return reply.status(404).send({ error: 'Project not found' });
    return { project };
  });

  // Update project enforcement settings
  app.patch('/api/projects/:id/settings', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    if (!(await isProjectOwner(request.params.id, request.user.id))) {
      return reply.status(403).send({ error: 'Forbidden' });
    }
    const settingsValidation = updateSettingsSchema.safeParse(request.body);
    if (!settingsValidation.success) {
      return reply.status(400).send({ error: 'Validation error', details: settingsValidation.error.issues });
    }
    const project = await updateProjectSettings(request.params.id, settingsValidation.data);
    if (!project) return reply.status(404).send({ error: 'Project not found' });
    return { project };
  });

  // Add member to project
  app.post('/api/projects/:id/members', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    if (!(await isProjectOwner(request.params.id, request.user.id))) {
      return reply.status(403).send({ error: 'Forbidden' });
    }
    const memberValidation = addMemberSchema.safeParse(request.body);
    if (!memberValidation.success) {
      return reply.status(400).send({ error: 'Validation error', details: memberValidation.error.issues });
    }
    const body = memberValidation.data;
    const project = await getProject(request.params.id);
    if (!project) return reply.status(404).send({ error: 'Project not found' });
    await addProjectMember(request.params.id, body.userId, body.role);
    return reply.status(201).send({ success: true });
  });

  // List project members
  app.get('/api/projects/:id/members', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    if (!(await isProjectMember(request.params.id, request.user.id))) {
      return reply.status(403).send({ error: 'Forbidden' });
    }
    const members = await getProjectMembers(request.params.id);
    return { members };
  });
}
