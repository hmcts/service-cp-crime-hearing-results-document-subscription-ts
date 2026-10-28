import type { FastifyInstance } from 'fastify';
import type { Metrics } from '../metrics.js';

// Spring Boot Actuator: health (with the database check), info and prometheus.

export type HealthCheck = () => Promise<boolean>;

const ACTUATOR_JSON = 'application/vnd.spring-boot.actuator.v3+json';

export function actuatorRoutes(app: FastifyInstance, health: HealthCheck, metrics: Metrics): void {
  app.get('/actuator/health', { config: { audit: 'exclude' } }, async (_request, reply) => {
    const up = await health().catch(() => false);
    return reply
      .status(up ? 200 : 503)
      .type(ACTUATOR_JSON)
      .send({ groups: ['liveness', 'readiness'], status: up ? 'UP' : 'DOWN' });
  });

  // The probe groups the health response lists. Spring's liveness and readiness states do not
  // include the database check; while shutting down Fastify answers 503 for every route.
  for (const group of ['liveness', 'readiness']) {
    app.get(`/actuator/health/${group}`, { config: { audit: 'exclude' } }, async (_request, reply) =>
      reply.type(ACTUATOR_JSON).send({ status: 'UP' }),
    );
  }

  app.get('/actuator/info', { config: { audit: 'exclude' } }, async (_request, reply) =>
    reply.type(ACTUATOR_JSON).send({}),
  );

  app.get('/actuator/prometheus', { config: { audit: 'exclude' } }, async (_request, reply) =>
    reply.type(metrics.registry.contentType).send(await metrics.registry.metrics()),
  );
}
