import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import { currentClientId } from '../../platform/context.js';
import { ForbiddenError } from '../../platform/errors.js';
import { Uuid } from '../../platform/http/schemas.js';
import { componentLogger, type Logger } from '../../platform/logging.js';
import type { SubscriptionService } from '../subscriptions/service.js';
import type { DocumentService } from './service.js';

const DocumentParams = Type.Object({ clientSubscriptionId: Uuid, documentId: Uuid });

export function documentRoutes(
  fastify: FastifyInstance,
  documents: DocumentService,
  subscriptions: SubscriptionService,
  logger: Logger,
): void {
  const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
  const log = componentLogger(logger, 'documents');

  app.get(
    '/client-subscriptions/:clientSubscriptionId/documents/:documentId',
    {
      schema: { params: DocumentParams },
      config: { audit: 'exclude' },
    },
    async (request, reply) => {
      const { clientSubscriptionId, documentId } = request.params;
      // Set by the auth hook, which this route is not exempt from.
      const clientId = currentClientId()!;
      log.info({ event: 'document.requested', subscriptionId: clientSubscriptionId, documentId });

      await subscriptions.assertClientOwnsSubscription(clientId, clientSubscriptionId);
      const eventType = await documents.getEventTypeForDocument(documentId);
      if (!(await subscriptions.hasAccess(clientSubscriptionId, eventType))) {
        throw new ForbiddenError('Subscription does not have access to this document');
      }
      const content = await documents.getDocumentContent(documentId);
      // Streamed as Material sends it. If the transfer fails part way, the connection is closed
      // short of the end.
      reply
        .type('application/pdf')
        .header('content-disposition', `attachment; filename="${formUrlEncode(content.fileName)}"`);
      if (content.length !== undefined) reply.header('content-length', content.length);
      return reply.send(content.body);
    },
  );
}

// Form encoding with spaces kept as spaces: the file name subscribers already receive.
function formUrlEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, ' ');
}
