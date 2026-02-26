import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { createUser, verifyCredentials, listUsers } from './auth.service.js';
import { z } from 'zod';

const registerSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(120),
  password: z.string().min(6),
  teamId: z.string().uuid().optional(),
  timezone: z.string().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

export async function authRoutes(app: FastifyInstance) {
  // Register
  app.post('/api/auth/register', async (request: FastifyRequest, reply: FastifyReply) => {
    const body = registerSchema.parse(request.body);
    try {
      const user = await createUser(body.email, body.name, body.password, body.teamId, body.timezone);
      const token = app.jwt.sign({ id: user.id, email: user.email });
      return reply.status(201).send({ user, token });
    } catch (err: any) {
      if (err.code === '23505') {
        return reply.status(409).send({ error: 'Email already registered' });
      }
      throw err;
    }
  });

  // Login
  app.post('/api/auth/login', async (request: FastifyRequest, reply: FastifyReply) => {
    const body = loginSchema.parse(request.body);
    const user = await verifyCredentials(body.email, body.password);
    if (!user) {
      return reply.status(401).send({ error: 'Invalid credentials' });
    }
    const token = app.jwt.sign({ id: user.id, email: user.email });
    return { user, token };
  });

  // Get current user
  app.get('/api/auth/me', {
    onRequest: [app.authenticate],
  }, async (request: FastifyRequest) => {
    return { user: request.user };
  });

  // List all users (for assignment dropdowns)
  app.get<{ Querystring: { limit?: string; offset?: string } }>('/api/users', {
    onRequest: [app.authenticate],
  }, async (request) => {
    const limit = request.query.limit ? parseInt(request.query.limit, 10) : undefined;
    const offset = request.query.offset ? parseInt(request.query.offset, 10) : undefined;
    const result = await listUsers(limit, offset);
    return { users: result.users, total: result.total };
  });
}
