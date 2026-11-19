import { STATUS_CODES } from 'node:http';
import type { Readable } from 'node:stream';
import { Agent, request, type Dispatcher } from 'undici';
import { CORRELATION_ID_HEADER, currentCorrelationId } from '../context.js';
import { sanitize, type Logger } from '../logger.js';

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
// HttpURLConnection's http.maxRedirects default, which RestTemplate follows.
const MAX_REDIRECTS = 20;
// The JDK HttpClient's keep-alive timeout (HttpClientImpl.DEFAULT_KEEP_ALIVE_TIMEOUT, 30 s in JDK 25),
// which the Java fix branch's RestTemplates use.
const KEEP_ALIVE_TIMEOUT_MS = 30_000;
// Not from Java, whose JDK HttpClient has no limit (jdk.httpclient.connectionPoolSize 0): a cap on
// the connections to one Material or callback origin.
const MAX_CONNECTIONS_PER_ORIGIN = 128;

export interface HttpResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

// A 2xx response whose body has not been read yet.
export interface HttpStreamResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: Readable;
}

export class HttpClient {
  private readonly agent: Dispatcher;

  constructor(
    private readonly log: Logger,
    private readonly timeoutMs: number,
  ) {
    this.agent = new Agent({ keepAliveTimeout: KEEP_ALIVE_TIMEOUT_MS, connections: MAX_CONNECTIONS_PER_ORIGIN });
  }

  async send(
    method: 'GET' | 'POST',
    url: string,
    headers: Record<string, string> = {},
    body?: string,
    timeoutMs = this.timeoutMs,
  ): Promise<HttpResponse> {
    const response = await this.open(method, url, headers, body, timeoutMs);
    const responseBody = Buffer.from(await response.body.arrayBuffer());
    if (response.statusCode >= 400) {
      throw new HttpStatusError(response.statusCode, responseBody.toString('utf8'));
    }
    return { statusCode: response.statusCode, headers: response.headers, body: responseBody };
  }

  // A GET whose body is handed over unread, so that it can be streamed on. The timeout still covers
  // the whole call, body included. A 4xx or 5xx is read and thrown as send() does.
  async stream(
    url: string,
    headers: Record<string, string> = {},
    timeoutMs = this.timeoutMs,
  ): Promise<HttpStreamResponse> {
    const response = await this.open('GET', url, headers, undefined, timeoutMs);
    if (response.statusCode >= 400) {
      throw new HttpStatusError(response.statusCode, Buffer.from(await response.body.arrayBuffer()).toString('utf8'));
    }
    return { statusCode: response.statusCode, headers: response.headers, body: response.body };
  }

  private async open(
    method: 'GET' | 'POST',
    url: string,
    headers: Record<string, string>,
    body: string | undefined,
    timeoutMs: number,
  ): Promise<Dispatcher.ResponseData> {
    const correlationId = currentCorrelationId();
    // An empty correlation id is sent as an empty header, as RestTemplate does.
    const outboundHeaders =
      correlationId === undefined ? headers : { ...headers, [CORRELATION_ID_HEADER]: correlationId };
    // The correlation id is the caller's X-Correlation-Id as sent, so CR and LF are kept out of the line.
    this.log.info(`intercepted request:${url} with correlationId:${sanitize(String(correlationId))}`);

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
    return response;
  }

  close(): Promise<void> {
    return this.agent.close();
  }
}
