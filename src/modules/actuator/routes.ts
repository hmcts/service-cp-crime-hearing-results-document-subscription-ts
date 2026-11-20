import type { FastifyInstance } from 'fastify';
import type { Metrics } from '../../platform/metrics.js';

// Health (with the database check), the liveness and readiness probes, info and Prometheus metrics,
// on the paths the deployment's probes and scrape configuration already use.

export type HealthCheck = () => Promise<boolean>;

export function actuatorRoutes(app: FastifyInstance, health: HealthCheck, metrics: Metrics): void {
  const options = { config: { audit: 'exclude' as const } };

  app.get('/actuator/health', options, async (_request, reply) => {
    const up = await health().catch(() => false);
    return reply.status(up ? 200 : 503).send({ groups: ['liveness', 'readiness'], status: up ? 'UP' : 'DOWN' });
  });

  // Liveness and readiness do not include the database check; while shutting down Fastify answers
  // 503 for every route.
  for (const group of ['liveness', 'readiness']) {
    app.get(`/actuator/health/${group}`, options, () => ({ status: 'UP' }));
  }

  app.get('/actuator/info', options, () => ({}));

  app.get('/actuator/prometheus', options, async (_request, reply) =>
    reply.type(metrics.registry.contentType).send(await metrics.registry.metrics()),
  );
}
