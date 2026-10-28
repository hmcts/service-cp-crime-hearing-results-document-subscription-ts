import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// A tiny HTTP server standing in for Material and subscriber callback endpoints.

export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface StubResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
  delayMs?: number;
}

export type Route = (request: RecordedRequest) => StubResponse | undefined;

export interface StubServer {
  url: string;
  requests: RecordedRequest[];
  routes: Route[];
  close(): Promise<void>;
}

export async function startStubServer(): Promise<StubServer> {
  const requests: RecordedRequest[] = [];
  const routes: Route[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const recorded = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(recorded);
      const response = routes.map((route) => route(recorded)).find(Boolean) ?? { status: 404 };
      setTimeout(() => {
        res.writeHead(response.status ?? 200, response.headers);
        res.end(response.body);
      }, response.delayMs ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    routes,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
