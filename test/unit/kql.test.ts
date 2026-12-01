import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { QUEUE_NAMES } from '../../src/platform/servicebus/queues.js';

// The KQL in support/kql is the Java repository's support/ rewritten for this branch's structured log
// events. Each query names events, queues and components; this checks that every one of them is
// something the service logs, so a renamed event fails here and not on a dashboard.
const ROOT = new URL('../../', import.meta.url).pathname;
const KQL_DIR = join(ROOT, 'support/kql');
const SRC_DIR = join(ROOT, 'src');

function files(dir: string, suffix: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path, suffix);
    return entry.name.endsWith(suffix) ? [path] : [];
  });
}

const source = files(SRC_DIR, '.ts')
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n');
const queries = files(KQL_DIR, '.kql').map((file) => ({
  name: relative(KQL_DIR, file),
  text: readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n'),
}));

// Double-quoted strings compared with LogJson.event, LogJson.queue or LogJson.component. The
// `LogMessage contains` lines are cheap pre-filters on a prefix of the event name, and are skipped.
const quoted = (text: string) =>
  text
    .split('\n')
    .filter((line) => !line.includes('LogMessage contains'))
    .flatMap((line) => [...line.matchAll(/"([a-z_.]+)"/g)].map((match) => match[1]!));
const DOTTED = /^[a-z_]+(\.[a-z_]+)+$/;

describe('support/kql', () => {
  it('has every query of the Java repository, rewritten', () => {
    // 3 alerts, 3 charts, 10 dashboard tiles, 10 log queries.
    expect(queries).toHaveLength(26);
    for (const { name, text } of queries) {
      expect(text, name).not.toMatch(/X-Correlation-Id|LogJson\.message|ResponseStatusException|failureCount:/);
    }
  });

  it.each(queries.map((query) => [query.name, query.text] as const))(
    '%s names only events the service logs',
    (_, text) => {
      const names = quoted(text).filter((value) => DOTTED.test(value) && !value.startsWith('hrds.'));
      for (const event of names) expect(source, event).toContain(`'${event}'`);
    },
  );

  it('names only queues the service reads and components it logs with', () => {
    const all = queries.map((query) => query.text).join('\n');
    const queues = quoted(all).filter((value) => value.startsWith('hrds.'));
    expect(queues.length).toBeGreaterThan(0);
    for (const queue of queues) expect(QUEUE_NAMES).toContain(queue);
    const components = [...all.matchAll(/LogJson\.component\) == "([a-z_.]+)"/g)].map((match) => match[1]!);
    expect(components.length).toBeGreaterThan(0);
    for (const component of components)
      expect(source).toMatch(new RegExp(`(named|componentLogger)\\([^)]*'${component}'\\)`));
  });
});
