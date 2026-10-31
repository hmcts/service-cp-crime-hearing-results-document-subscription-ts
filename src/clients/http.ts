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

const REDIRECTS = new Set([300, 301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 20;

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
    timeoutMs = this.timeoutMs,
  ): Promise<HttpResponse> {
    const correlationId = currentCorrelationId();
    // An empty correlation id is sent as an empty header, as RestTemplate does.
    const outboundHeaders =
      correlationId === undefined ? headers : { ...headers, [CORRELATION_ID_HEADER]: correlationId };
    this.log.info(`intercepted request:${url} with correlationId:${correlationId}`);

    const signal = AbortSignal.timeout(timeoutMs);
    let target = new URL(url);
    let response = await request(target, { method, headers: outboundHeaders, body, dispatcher: this.agent, signal });
    // RestTemplate's HttpURLConnection follows a GET's redirects, up to 20 and only within the same
    // protocol (http to https is not followed). A POST's are not followed.
    for (let hops = 0; method === 'GET' && REDIRECTS.has(response.statusCode) && hops < MAX_REDIRECTS; hops++) {
      const location = response.headers.location;
      const next = typeof location === 'string' ? new URL(location, target) : undefined;
      if (next?.protocol !== target.protocol) break;
      await response.body.dump();
      target = next;
      response = await request(target, { method, headers: outboundHeaders, dispatcher: this.agent, signal });
    }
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
