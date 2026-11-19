import type { FastifyInstance } from 'fastify';
import type { AppDependencies } from '../app.js';
import { actuatorRoutes } from '../routes/actuator.js';
import { mockCallbackRoutes } from '../routes/mock-callback.js';
import { notificationRoutes } from '../routes/notifications.js';
import { subscriptionRoutes } from '../routes/subscriptions.js';

// Every route the service serves: the deprecated root, the actuator, the API and, where the Java
// service registers it, the mock callback.
export function registerRoutes(app: FastifyInstance, deps: AppDependencies): void {
  const { config, logger } = deps;
  app.get('/', { config: { audit: 'exclude' } }, (_request, reply) =>
    reply.type('text/plain;charset=UTF-8').send('DEPRECATED root endpoint'),
  );
  actuatorRoutes(app, deps.health, deps.metrics);
  subscriptionRoutes(app, deps.subscriptions, deps.eventTypes, logger);
  notificationRoutes(app, config, deps.notifications, deps.subscriptions, deps.documents, deps.eventTypes, logger);
  if (config.mockCallbackEnabled) void app.register(mockCallbackRoutes(deps.secrets, logger));
}
