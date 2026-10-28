import { STATUS_CODES } from 'node:http';
import { Agent, request, type Dispatcher } from 'undici';
import { CORRELATION_ID_HEADER, currentCorrelationId } from '../context.js';
import type { Logger } from '../logger.js';

// Outbound HTTP shared by the Material and callback clients: pooled keep-alive connections, a
// whole-call timeout, and the caller's correlation id on every request (OutboundTracingInterceptor).

// Spring's HttpClientErrorException/HttpServerErrorException: a non-2xx response, with the same
// "404 Not Found: "body"" message format.
export class HttpStatusError extends Error {
  constructor(
    readonly statusCode: number,
    readonly body: string,
  ) {
    super(`${statusCode} ${STATUS_CODES[statusCode] ?? ''}: ${body ? `"${body}"` : '[no body]'}`);
    this.name = 'HttpStatusError';
  }
}

export interface HttpResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

export class HttpClient {
  private readonly agent: Dispatcher;

  constructor(
    private readonly log: Logger,
    private readonly timeoutMs: number,
  ) {
    this.agent = new Agent({ keepAliveTimeout: 30_000, connections: 128 });
  }

  async send(
    method: 'GET' | 'POST',
    url: string,
    headers: Record<string, string> = {},
    body?: string,
  ): Promise<HttpResponse> {
    const correlationId = currentCorrelationId();
    const outboundHeaders = correlationId ? { ...headers, [CORRELATION_ID_HEADER]: correlationId } : headers;
    this.log.info(`intercepted request:${url} with correlationId:${correlationId}`);

    const response = await request(url, {
      method,
      headers: outboundHeaders,
      body,
      dispatcher: this.agent,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const responseBody = Buffer.from(await response.body.arrayBuffer());
    if (response.statusCode >= 400) {
      throw new HttpStatusError(response.statusCode, responseBody.toString('utf8'));
    }
    return { statusCode: response.statusCode, headers: response.headers, body: responseBody };
  }

  close(): Promise<void> {
    return this.agent.close();
  }
}
