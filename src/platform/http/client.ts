import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { Agent, request, type Dispatcher } from 'undici';
import { CORRELATION_ID_HEADER, currentCorrelationId } from '../context.js';
import type { Logger } from '../logging.js';

// Outbound HTTP for the Material and callback clients: pooled keep-alive connections, a whole-call
// timeout, and the caller's correlation id on every request.

// A 4xx or 5xx response. The start of the body is kept for the log (see readErrorBody); it is never
// passed on to a client. Retries are decided on statusCode alone (see isRetryable).
export class HttpStatusError extends Error {
  constructor(
    readonly statusCode: number,
    readonly body: string,
    readonly target: string,
  ) {
    super(`${target} answered ${statusCode}`);
    this.name = 'HttpStatusError';
  }
}

const REDIRECTS = new Set([300, 301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const KEEP_ALIVE_TIMEOUT_MS = 30_000;
// Per Material or callback origin.
const MAX_CONNECTIONS_PER_ORIGIN = 128;
// How many bytes of an error response's body are read and kept for the log; the rest is not read.
export const ERROR_BODY_LIMIT = 2_048;

export interface HttpStreamResponse {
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

  // A GET whose (small) body is read as text, for JSON or a URL.
  async getText(url: string, headers: Record<string, string> = {}): Promise<string> {
    const response = await this.open('GET', url, headers, undefined, this.timeoutMs);
    return response.body.text();
  }

  // A POST whose response body is not needed: it is discarded, not buffered.
  async post(url: string, headers: Record<string, string>, body: string): Promise<number> {
    const response = await this.open('POST', url, headers, body, this.timeoutMs);
    await response.body.dump();
    return response.statusCode;
  }

  // A GET whose body is handed over unread, so that it can be streamed on. The timeout covers the
  // whole call, body included.
  async stream(
    url: string,
    headers: Record<string, string> = {},
    timeoutMs = this.timeoutMs,
  ): Promise<HttpStreamResponse> {
    const response = await this.open('GET', url, headers, undefined, timeoutMs);
    return { headers: response.headers, body: response.body };
  }

  // Sends the request, following a GET's redirects within the same protocol, and throws
  // HttpStatusError for a 4xx or 5xx.
  private async open(
    method: 'GET' | 'POST',
    url: string,
    headers: Record<string, string>,
    body: string | undefined,
    timeoutMs: number,
  ): Promise<Dispatcher.ResponseData> {
    const correlationId = currentCorrelationId();
    const outboundHeaders =
      correlationId === undefined ? headers : { ...headers, [CORRELATION_ID_HEADER]: correlationId };
    let target = new URL(url);
    // Origin and path only: a pre-signed document URL carries its signature in the query.
    this.log.debug({ event: 'http.outbound.request', method, target: describe(target) });

    const signal = AbortSignal.timeout(timeoutMs);
    let response = await request(target, { method, headers: outboundHeaders, body, dispatcher: this.agent, signal });
    for (let hops = 0; method === 'GET' && REDIRECTS.has(response.statusCode) && hops < MAX_REDIRECTS; hops++) {
      const location = response.headers.location;
      const next = typeof location === 'string' ? new URL(location, target) : undefined;
      if (next?.protocol !== target.protocol) break;
      await response.body.dump();
      target = next;
      response = await request(target, { method, headers: outboundHeaders, dispatcher: this.agent, signal });
    }
    if (response.statusCode >= 400) {
      throw new HttpStatusError(response.statusCode, await readErrorBody(response.body), describe(target));
    }
    return response;
  }

  close(): Promise<void> {
    return this.agent.close();
  }
}

// Reads at most ERROR_BODY_LIMIT bytes of an error body, then destroys the stream: the rest is never
// received into memory (undici closes the connection instead of draining it). A character cut by the
// limit is dropped, not replaced. A body that fails part way keeps what arrived, so the status still
// decides the retry.
export async function readErrorBody(body: Readable, limit = ERROR_BODY_LIMIT): Promise<string> {
  const decoder = new StringDecoder('utf8');
  let text = '';
  let remaining = limit;
  try {
    for await (const chunk of body) {
      const bytes = chunk as Buffer;
      text += decoder.write(bytes.length > remaining ? bytes.subarray(0, remaining) : bytes);
      remaining -= Math.min(bytes.length, remaining);
      if (remaining === 0) break;
    }
  } catch {
    // An aborted or reset body: the status is what matters.
  } finally {
    body.destroy();
  }
  return text;
}

function describe(url: URL): string {
  return `${url.origin}${url.pathname}`;
}
