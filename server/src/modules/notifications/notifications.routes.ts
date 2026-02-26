import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import {
  getUnreadNotifications,
  getRecentNotifications,
  markNotificationRead,
  markAllRead,
} from './notifications.service.js';

export async function notificationRoutes(app: FastifyInstance) {
  app.addHook('onRequest', app.authenticate);

  // Get unread notifications
  app.get('/api/notifications/unread', async (request: FastifyRequest) => {
    const notifications = await getUnreadNotifications(request.user.id);
    return { notifications, count: notifications.length };
  });

  // Get recent notifications (read + unread)
  app.get('/api/notifications', async (request: FastifyRequest) => {
    const notifications = await getRecentNotifications(request.user.id);
    return { notifications };
  });

  // Mark one notification as read
  app.patch('/api/notifications/:id/read', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const updated = await markNotificationRead(request.params.id, request.user.id);
    if (!updated) return reply.status(404).send({ error: 'Notification not found or not owned by you' });
    return { success: true };
  });

  // Mark all as read
  app.post('/api/notifications/read-all', async (request: FastifyRequest) => {
    await markAllRead(request.user.id);
    return { success: true };
  });
}
