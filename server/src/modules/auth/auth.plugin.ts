import { FastifyInstance, FastifyRequest } from 'fastify';
import fastifyJwt from '@fastify/jwt';
import fp from 'fastify-plugin';
import { config } from '../../config/index.js';
import { getUserById } from './auth.service.js';

/** Extend Fastify types for JWT + user */
declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: any) => Promise<void>;
  }
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { id: string; email: string };
    user: { id: string; email: string; name: string; teamId: string | null; timezone: string };
  }
}

export const authPlugin = fp(async function authPlugin(app: FastifyInstance) {
  await app.register(fastifyJwt, {
    secret: config.auth.jwtSecret,
    sign: { expiresIn: config.auth.jwtExpiresIn },
  });

  app.decorate('authenticate', async (request: FastifyRequest, reply: any) => {
    try {
      const payload = await request.jwtVerify() as { id: string; email: string };
      const user = await getUserById(payload.id);
      if (!user) {
        return reply.status(401).send({ error: 'User not found' });
      }
      request.user = user;
    } catch (err) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }
  });
});
