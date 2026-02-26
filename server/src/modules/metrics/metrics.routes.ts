import { FastifyInstance } from 'fastify';
import { getPlatformMetrics } from './metrics.service.js';

export async function metricsRoutes(app: FastifyInstance) {
  app.addHook('onRequest', app.authenticate);

  // Platform instrumentation — adoption, graph health, operational velocity
  app.get('/api/metrics', async () => {
    const metrics = await getPlatformMetrics();
    return { metrics };
  });
}
