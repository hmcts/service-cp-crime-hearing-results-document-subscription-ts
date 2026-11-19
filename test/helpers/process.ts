import { EventEmitter } from 'node:events';

// Stands in for the Node process in runService(): signals and errors are emitted on it, and
// `exited` resolves with the exit code instead of the test runner exiting.
export class FakeProcess extends EventEmitter {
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
