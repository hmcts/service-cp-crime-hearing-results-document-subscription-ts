import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createService, type Cleanup, type ServiceParts } from '../../src/bootstrap.js';
import { runService } from '../../src/signals.js';
import { capturingLogger } from '../helpers/logging.js';

// The start-up and shutdown of src/server.ts, through createService() and runService() with a
// stand-in process: the order of the start-up steps, graceful shutdown, and the exit code.

class FakeProcess extends EventEmitter {
  readonly exited: Promise<number>;
  private resolveExit!: (code: number) => void;

  constructor() {
    super();
    this.exited = new Promise((resolve) => (this.resolveExit = resolve));
  }

  exit(code: number): void {
    this.resolveExit(code);
  }
}

interface Harness {
  steps: string[];
  proc: FakeProcess;
  lines: () => Record<string, unknown>[];
  messages: () => string[];
  run: () => Promise<void>;
}

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function harness(overrides: Partial<ServiceParts> = {}, app: FastifyInstance = Fastify()): Harness {
  apps.push(app);
  const steps: string[] = [];
  const { logger, lines } = capturingLogger();
  const step = (name: string) => () => (steps.push(name), Promise.resolve());
  const cleanup = (name: string): Cleanup => ({ name, close: step(`close ${name}`) });
  const service = createService({
    app,
    log: logger,
    migrate: step('migrate'),
    startServiceBus: step('service bus'),
    scheduleJobs: () => (steps.push('jobs'), [{ stop: () => steps.push('stop jobs') }]),
    listen: step('listen'),
    listeningMessage: 'listening',
    cleanups: [[cleanup('Service Bus'), cleanup('audit sender')], [cleanup('database pool')]],
    ...overrides,
  });
  const proc = new FakeProcess();
  return {
    steps,
    proc,
    lines,
    messages: () => lines().map((line) => String(line.message)),
    run: () => runService(service, { log: logger, flush: () => steps.push('flush'), process: proc }),
  };
}

describe('start-up', () => {
  it('migrates, then starts Service Bus, then the jobs, then listens', async () => {
    const h = harness();
    await h.run();
    expect(h.steps).toEqual(['migrate', 'service bus', 'jobs', 'listen']);
    expect(h.messages()).toEqual(['listening']);
  });

  it('does not start Service Bus or listen when a migration fails, and exits 1', async () => {
    const h = harness({ migrate: () => Promise.reject(new Error('Migration V1.001 failed')) });
    await h.run();
    expect(await h.proc.exited).toBe(1);
    expect(h.steps).toEqual(['close Service Bus', 'close audit sender', 'close database pool', 'flush']);
    expect(h.lines()[0]).toMatchObject({ level: 'FATAL', message: 'Failed to start' });
  });

  it('does not listen when Service Bus start-up throws', async () => {
    const h = harness({ startServiceBus: () => Promise.reject(new Error('no namespace')) });
    await h.run();
    expect(await h.proc.exited).toBe(1);
    expect(h.steps).not.toContain('listen');
  });
});

describe('shutdown', () => {
  it('on SIGTERM stops the jobs, lets an in-flight request finish, closes everything and exits 0', async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const requestStarted = new Promise<void>((resolve) => (started = resolve));
    const app = Fastify();
    app.get('/slow', async () => {
      started();
      await released;
      return { ok: true };
    });
    const h = harness({ listen: () => app.listen({ port: 0, host: '127.0.0.1' }) }, app);
    await h.run();
    const { port } = app.server.address() as { port: number };

    const response = fetch(`http://127.0.0.1:${port}/slow`);
    await requestStarted;
    h.proc.emit('SIGTERM');
    // The server is closing but waits for the request.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.steps).toContain('stop jobs');
    expect(h.steps).not.toContain('close database pool');

    release();
    const answered = await response;
    expect(answered.status).toBe(200);
    expect(answered.headers.get('connection')).toBe('close');
    expect(await h.proc.exited).toBe(0);
    expect(h.steps.slice(-5)).toEqual([
      'stop jobs',
      'close Service Bus',
      'close audit sender',
      'close database pool',
      'flush',
    ]);
    expect(h.messages()).toContain('Received SIGTERM, shutting down');
  });

  it('logs each cleanup that fails, still closes the rest, and exits 1', async () => {
    const h = harness({
      cleanups: [
        [
          { name: 'Service Bus', close: () => Promise.reject(new Error('link detached')) },
          { name: 'audit sender', close: () => Promise.resolve() },
        ],
        [{ name: 'database pool', close: () => Promise.reject(new Error('pool already ended')) }],
      ],
    });
    await h.run();
    h.proc.emit('SIGTERM');
    expect(await h.proc.exited).toBe(1);

    const errors = h.lines().filter((line) => line.level === 'ERROR');
    expect(errors.map((line) => line.message)).toEqual([
      'Shutdown: Service Bus failed to close',
      'Shutdown: database pool failed to close',
      'Shutdown: 2 cleanup(s) failed: Service Bus, database pool',
    ]);
    expect(errors[0]!.err).toMatchObject({ message: 'link detached' });
    expect(h.steps).toContain('flush');
  });

  it('exits 0 and logs no error when every cleanup succeeds', async () => {
    const h = harness();
    await h.run();
    h.proc.emit('SIGINT');
    expect(await h.proc.exited).toBe(0);
    expect(h.lines().filter((line) => line.level === 'ERROR')).toEqual([]);
  });

  it('exits 1 when the HTTP server fails to close', async () => {
    const app = Fastify();
    const h = harness({}, app);
    await h.run();
    const close = app.close.bind(app);
    app.close = (() => Promise.reject(new Error('close failed'))) as never;
    h.proc.emit('SIGTERM');
    expect(await h.proc.exited).toBe(1);
    expect(h.messages()).toContain('Error during shutdown');
    app.close = close;
  });

  it('logs an uncaught exception as fatal and exits 1', async () => {
    const h = harness();
    await h.run();
    h.proc.emit('uncaughtException', new Error('boom'));
    expect(await h.proc.exited).toBe(1);
    expect(h.lines().find((line) => line.level === 'FATAL')).toMatchObject({ message: 'uncaughtException' });
  });

  it('closes the resources once when SIGINT follows SIGTERM', async () => {
    const h = harness();
    await h.run();
    h.proc.emit('SIGTERM');
    h.proc.emit('SIGINT');
    expect(await h.proc.exited).toBe(0);
    expect(h.steps.filter((step) => step === 'close database pool')).toHaveLength(1);
  });

  it('exits 1, closing once, when an uncaught error arrives during a graceful shutdown', async () => {
    const h = harness();
    await h.run();
    h.proc.emit('SIGTERM');
    h.proc.emit('uncaughtException', new Error('during shutdown'));
    expect(await h.proc.exited).toBe(1);
    expect(h.steps.filter((step) => step === 'close database pool')).toHaveLength(1);
  });
});
