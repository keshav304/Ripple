import Fastify from 'fastify';
import cors from '@fastify/cors';
import { config } from './config/index.js';
import { authPlugin, authRoutes } from './modules/auth/index.js';
import { nodeRoutes } from './modules/nodes/index.js';
import { projectRoutes } from './modules/projects/index.js';
import { edgeRoutes, registerEdgeEventHandlers, archiveFulfilledEdges } from './modules/edges/index.js';
import { viewRoutes } from './modules/views/index.js';
import { notificationRoutes, registerNotificationHandlers, runDailyDigestCron } from './modules/notifications/index.js';
import { metricsRoutes } from './modules/metrics/index.js';
import { CronJob } from 'cron';
import { closePool } from './db/index.js';
import { eventBus } from './events/index.js';

async function main() {
  const app = Fastify({
    logger: {
      level: config.server.nodeEnv === 'development' ? 'info' : 'warn',
    },
  });

  // ─── Plugins ─────────────────────────────────────────────────
  await app.register(cors, {
    origin: config.server.nodeEnv === 'development' ? true : false,
    credentials: true,
  });

  await app.register(authPlugin);

  // ─── Error handling ──────────────────────────────────────────
  app.setErrorHandler((error: any, request, reply) => {
    // Zod validation errors
    if (error.name === 'ZodError') {
      return reply.status(400).send({
        error: 'Validation error',
        details: error.issues || error.errors || [],
      });
    }

    // Known application errors
    if (error.message?.includes('circular') ||
        error.message?.includes('must be direct children') ||
        error.message?.includes('Only project_root')) {
      return reply.status(422).send({ error: error.message });
    }

    // Optimistic concurrency conflicts
    if ((error as any).statusCode === 409) {
      return reply.status(409).send({ error: error.message });
    }

    // Unexpected errors
    app.log.error(error);
    return reply.status(500).send({ error: 'Internal server error' });
  });

  // ─── Routes ──────────────────────────────────────────────────
  await app.register(authRoutes);
  await app.register(projectRoutes);
  await app.register(nodeRoutes);
  await app.register(edgeRoutes);
  await app.register(viewRoutes);
  await app.register(notificationRoutes);
  await app.register(metricsRoutes);

  // Health check
  app.get('/api/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));

  // ─── Event Handlers ──────────────────────────────────────────
  registerEdgeEventHandlers();
  registerNotificationHandlers();

  // ─── Cron Jobs ───────────────────────────────────────────────
  const digestJob = new CronJob(
    config.notifications.digestCron,
    async () => {
      try {
        await runDailyDigestCron();
      } catch (err) {
        console.error('[Cron] Digest job failed:', err);
      }
    },
    null,
    true,
    'UTC'
  );

  app.log.info(`Digest cron scheduled: ${config.notifications.digestCron}`);

  // Archive fulfilled pending edges daily (02:00 UTC)
  const archiveJob = new CronJob(
    '0 2 * * *',
    async () => {
      try {
        const archived = await archiveFulfilledEdges(30);
        if (archived > 0) {
          app.log.info(`[Cron] Archived ${archived} fulfilled pending edges`);
        }
      } catch (err) {
        console.error('[Cron] Archive job failed:', err);
      }
    },
    null,
    true,
    'UTC'
  );

  app.log.info('Archive cron scheduled: 0 2 * * * (daily 02:00 UTC)');

  // ─── Event Bus Retry Sweep ─────────────────────────────────
  eventBus.startRetrySweep();

  // ─── Start Server ────────────────────────────────────────────
  try {
    await app.listen({ port: config.server.port, host: config.server.host });
    console.log(`\n🚀 Ripple server running on http://localhost:${config.server.port}\n`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }

  // ─── Graceful Shutdown ───────────────────────────────────────
  const shutdown = async () => {
    console.log('\nShutting down...');

    // Hard timeout to guarantee exit if cleanup stalls
    const forceExitTimer = setTimeout(() => {
      console.error('Shutdown timed out after 5s, forcing exit.');
      process.exit(1);
    }, 5000);
    forceExitTimer.unref();

    try {
      digestJob.stop();
      archiveJob.stop();
      eventBus.stopRetrySweep();
      const results = await Promise.allSettled([app.close(), closePool()]);
      let hasFailure = false;
      for (const r of results) {
        if (r.status === 'rejected') {
          hasFailure = true;
          console.error('Shutdown task failed:', r.reason);
        }
      }
      process.exit(hasFailure ? 1 : 0);
    } catch (err) {
      console.error('Error during shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
