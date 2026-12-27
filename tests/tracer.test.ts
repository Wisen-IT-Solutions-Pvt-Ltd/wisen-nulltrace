import { describe, expect, it, vi } from 'vitest';
import { createNullTracer, type NullTraceEvent, type NullTraceOptions } from '../src/index.js';
import { groupEvents, type EventGroup } from '../src/tools.js';
import { parseStack } from '../src/utils.js';

describe('options', () => {
  it('rejects invalid values', () => {
    const invalid: Record<string, unknown>[] = [
      { maxEvents: 0 },
      { maxTraces: 1.5 },
      { stackLimit: '8' },
      { maxMetadataSize: -1 },
      { expectationMode: 'warn' },
      { overflowPolicy: null },
    ];
    for (const options of invalid) expect(() => createNullTracer(options)).toThrow(TypeError);
  });

  it('ignores events by kind, label, path and filter', () => {
    const run = (options: NullTraceOptions) => {
      const trace = createNullTracer(options).start('t');
      trace.capture(null, 'n');
      trace.capture(undefined, 'u');
      trace.allowNullish(null, 'e');
      trace.fallback(null, 1, 'r');
      trace.readPath({ a: {} }, ['a', 'b']);
      return trace.report().events.map((e) => e.label ?? e.propertyPath!.join('.'));
    };
    expect(run({})).toEqual(['n', 'u', 'e', 'r', 'a.b']);
    expect(run({ trackNull: false })).toEqual(['u', 'a.b']);
    expect(run({ trackUndefined: false })).toEqual(['n', 'e', 'r']);
    expect(run({ trackExpected: false })).toEqual(['n', 'u', 'r', 'a.b']);
    expect(run({ trackRecovery: false })).toEqual(['n', 'u', 'e', 'a.b']);
    expect(run({ ignoreLabels: ['n'], ignorePaths: ['a.b'] })).toEqual(['u', 'e', 'r']);
    expect(run({ filter: (event) => event.label === 'u' })).toEqual(['u']);
  });

  it('can leave out timestamps and use an id prefix', () => {
    const tracer = createNullTracer({ includeTimestamps: false, idPrefix: 'api' });
    const trace = tracer.start('t');
    trace.capture(null);
    trace.finish();
    const [summary] = trace.report().traces;
    expect(summary).toMatchObject({ id: 'api-001', finished: true });
    expect(JSON.stringify(trace.report())).not.toMatch(/timestamp|startedAt|finishedAt/);
  });
});

describe('callbacks', () => {
  it('survives exceptions and does not recurse', () => {
    const events: NullTraceEvent[] = [];
    const tracer = createNullTracer({
      onEvent: (event) => {
        events.push(event);
        tracer.capture(null, 'inside');
        throw new Error('callback');
      },
      filter: () => {
        throw new Error('filter');
      },
    });
    expect(tracer.capture(null, 'outside')).toBeNull();
    expect(events.map((e) => e.label)).toEqual(['outside']);
    expect(tracer.stats()).toMatchObject({ events: 2, callbackErrors: 2 });
  });
});

describe('life cycle', () => {
  it('does nothing while disabled', async () => {
    const onEvent = vi.fn();
    const tracer = createNullTracer({ enabled: false, captureStack: true, onEvent });
    const trace = tracer.start('t');
    const wrapped = tracer.wrap(() => null);
    const promise = Promise.resolve(null);
    const asyncWrapped = tracer.wrap(() => promise);
    tracer.capture(null);
    expect(wrapped()).toBeNull();
    expect(asyncWrapped()).toBe(promise);
    expect(trace.read({ a: 1 }, 'a')).toBe(1);
    expect(trace.track(null).read('a').fallback(2).value).toBe(2);
    expect(trace.mapGet(new Map(), 1)).toBeUndefined();
    expect(await trace.runAsync('x', () => promise)).toBeNull();
    expect(tracer.report()).toMatchObject({ events: [], traces: [], status: 'clean' });
    expect(onEvent).not.toHaveBeenCalled();

    tracer.enable();
    expect(tracer.enabled).toBe(true);
    trace.capture(null);
    wrapped();
    expect(tracer.report().events).toHaveLength(2);
    tracer.disable();
    wrapped();
    expect(tracer.report().events).toHaveLength(2);
  });

  it('clears events but keeps open traces usable', () => {
    const tracer = createNullTracer();
    const [open, done] = [tracer.start('open'), tracer.start('done')];
    open.capture(null, 'old');
    done.finish();
    done.finish();
    tracer.clear();
    expect(tracer.report()).toMatchObject({ events: [], traces: [], droppedEvents: 0 });
    open.expect(null, 'new');
    done.capture(null, 'ignored');
    expect(tracer.report().events).toMatchObject([{ label: 'new', provenance: 'unknown' }]);
    tracer.dispose();
    tracer.enable();
    expect(tracer.enabled).toBe(false);
    expect(tracer.stats().events).toBe(0);
  });

  it('knows parent traces', () => {
    const tracer = createNullTracer();
    const parent = tracer.start('parent');
    const child = tracer.start('child', { parent });
    expect(child.parentId).toBe(parent.id);
    expect(tracer.start('x', { parent: 'other' }).parentId).toBe('other');
    expect(child.report().traces[0]!.parentId).toBe(parent.id);
  });

  it('returns snapshots that do not change', () => {
    const tracer = createNullTracer();
    tracer.capture(null, { metadata: { a: { b: 1 } } });
    const report = tracer.report();
    tracer.capture(null);
    expect(report.events).toHaveLength(1);
    const { metadata } = report.events[0]!;
    for (const part of [report, report.events, report.events[0], metadata, metadata!['a']]) {
      expect(Object.isFrozen(part)).toBe(true);
    }
  });
});

describe('stats', () => {
  it('counts every event once and groups stored events', () => {
    const tracer = createNullTracer();
    const trace = tracer.start('t');
    const user = trace.track({}, 'user').read('name');
    user.expect('needed');
    user.fallback('x', 'default');
    tracer.wrap(() => null, 'f')();
    trace.allowNullish(null, 'ok');
    expect(tracer.stats()).toMatchObject({
      traces: 2,
      events: 5,
      nullEvents: 2,
      undefinedEvents: 1,
      missingProperties: 1,
      functionReturns: 1,
      recoveredEvents: 1,
      expectedEvents: 1,
      failedExpectations: 1,
      rootCauses: 3,
    });
    const groups = (by: EventGroup) => groupEvents(tracer, by);
    expect(groups('trace')).toEqual({ t: 4, default: 1 });
    expect(groups('label')).toEqual({ '(none)': 1, needed: 1, default: 1, f: 1, ok: 1 });
    expect(groups('path')).toEqual({ name: 1, '(none)': 4 });
    expect(groups('category')).toMatchObject({ missing_property: 1, function_return: 1 });
    expect(groups('value')).toEqual({ undefined: 3, null: 2 });
    expect(groups('status')).toEqual({ unexpected: 3, unresolved: 1, expected: 1 });
  });
});

describe('concurrency', () => {
  it('keeps asynchronous traces apart', async () => {
    const tracer = createNullTracer();
    const request = async (id: number) => {
      const trace = tracer.start(`request ${id}`);
      const user = await trace.runAsync(`user ${id}`, async () => {
        await new Promise((resolve) => setTimeout(resolve, (id * 7) % 5));
        return id % 2 ? undefined : { id };
      });
      trace.expect(user, `needs ${id}`);
      return trace;
    };
    const traces = await Promise.all(Array.from({ length: 50 }, (_, id) => request(id)));
    traces.forEach((trace, id) => {
      const { rootCauses } = trace.report();
      if (id % 2) expect(rootCauses).toMatchObject([{ label: `user ${id}` }]);
      else expect(rootCauses).toEqual([]);
    });
  });

  it('does not guess between parallel operations of one trace', async () => {
    const trace = createNullTracer().start('t');
    const [a] = await Promise.all([
      trace.runAsync('a', () => Promise.resolve(null)),
      trace.runAsync('b', () => Promise.resolve(null)),
    ]);
    trace.expect(a, 'c');
    expect(trace.report().events.at(-1)!.provenance).toBe('unknown');
    const settled = await Promise.allSettled([
      trace.runAsync('d', () => Promise.reject(new Error('x'))),
      trace.runAsync('e', () => Promise.resolve(1)),
    ]);
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'fulfilled']);
  });
});

describe('privacy', () => {
  const metadataOf = (metadata: Record<string, unknown>, options: NullTraceOptions = {}) => {
    const tracer = createNullTracer(options);
    tracer.capture(null, { label: 'x', metadata });
    return tracer.report().events[0]!.metadata as Record<string, unknown>;
  };

  it('redacts sensitive keys everywhere', () => {
    const events: NullTraceEvent[] = [];
    const tracer = createNullTracer({
      redactPaths: ['iban', 'user.name'],
      expectationMode: 'throw',
      onEvent: (event) => events.push(event),
    });
    const keys = [
      'password',
      'token',
      'authorization',
      'apiKey',
      'api_key',
      'secret',
      'creditCard',
      'accessToken',
      'Refresh-Token',
      'iban',
    ];
    const metadata = {
      user: { name: 'HIDE', id: 'SHOW' },
      list: [Object.fromEntries(keys.map((key) => [key, 'HIDE']))],
    };
    const trace = tracer.start('t');
    let error: unknown;
    try {
      trace.expect(null, { label: 'x', metadata });
    } catch (caught) {
      error = caught;
    }
    const outputs = [
      JSON.stringify(events),
      JSON.stringify((error as { report: unknown }).report),
      trace.explain(),
      trace.explain('json'),
    ];
    for (const text of outputs) {
      expect(text).toContain('SHOW');
      expect(text).not.toContain('HIDE');
    }
  });

  it('applies redactText to all text, including errors', () => {
    const tracer = createNullTracer({
      redactText: (text) => text.replace(/\S+@\S+/g, '<mail>'),
      captureStack: true,
      expectationMode: 'throw',
    });
    const trace = tracer.start('for a@b.c');
    trace.capture(null, { label: 'a@b.c', message: 'a@b.c', metadata: { 'a@b.c': 'a@b.c' } });
    expect(() => trace.expect(null, 'a@b.c')).toThrow(/^<mail>: .*origin: <mail>/);
    expect(trace.explain('json')).not.toContain('a@b.c');
    const broken = createNullTracer({
      redactText: () => {
        throw new Error();
      },
    });
    broken.capture(null, 'private');
    expect(broken.report().events[0]!.label).toBe('[REDACTED]');
    expect(broken.stats().callbackErrors).toBeGreaterThan(0);
  });

  it('copies metadata safely', () => {
    const getter = vi.fn();
    const circular: Record<string, unknown> = { n: 1 };
    circular['self'] = circular;
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error();
        },
      },
    );
    let deep: unknown = 1;
    for (let i = 0; i < 20; i++) deep = [deep];
    const copy = metadataOf({
      circular,
      hostile,
      deep,
      getter: Object.defineProperty({}, 'x', { get: getter, enumerable: true }),
      map: new Map(),
      date: new Date(0),
      invalid: new Date(NaN),
      fn: () => 1,
      big: 1n,
      symbol: Symbol('s'),
      nan: NaN,
      flag: true,
      nothing: null,
    });
    expect(getter).not.toHaveBeenCalled();
    expect(copy).toMatchObject({
      circular: { n: 1, self: '[Circular]' },
      hostile: '[Unreadable]',
      getter: { x: '[Accessor]' },
      map: '[Object]',
      date: '1970-01-01T00:00:00.000Z',
      invalid: 'Invalid Date',
      fn: '[Function]',
      big: '1',
      symbol: 'Symbol(s)',
      nan: 'NaN',
      flag: true,
      nothing: null,
    });
    expect(JSON.stringify(copy['deep'])).toContain('[Truncated]');
  });

  it('prevents prototype pollution and limits sizes', () => {
    const copy = metadataOf(JSON.parse('{"__proto__":{"polluted":1}}') as Record<string, unknown>);
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    const big = metadataOf(
      { text: 'x'.repeat(1e6), list: Array.from({ length: 1e5 }, () => 'y') },
      { maxMetadataSize: 100 },
    );
    expect(JSON.stringify(big).length).toBeLessThan(400);
    const tracer = createNullTracer();
    tracer.capture(null, 'l'.repeat(1e5));
    expect(tracer.report().events[0]!.label!.length).toBeLessThan(210);
  });
});

describe('stacks', () => {
  it('captures readable stacks only if configured', () => {
    const run = (options: NullTraceOptions) => {
      const tracer = createNullTracer(options);
      (function getUser() {
        tracer.capture(null);
      })();
      return tracer.report().events[0]!.stack;
    };
    expect(run({})).toBeUndefined();
    const stack = run({ captureStack: true, stackLimit: 1 })!;
    expect(stack).toMatch(/^getUser \(tracer\.test\.ts:\d+\)$/);
    expect(run({ captureStack: true, rawStack: true })).toMatch(/[\\/]tests[\\/]tracer\.test\.ts/);
    const tracer = createNullTracer({ captureStack: true });
    tracer.capture(null);
    expect(tracer.explain()).toContain('Observed at:\n  ');
  });

  it('reads the formats of all engines', () => {
    const v8 =
      'Error\n    at getUser (C:\\app\\user.ts:42:7)\n    at file:///app/a.js?v=1:3:1\n' +
      '    at async load (http://localhost/b.js:5:2)\n    at run (node:internal/x:1:1)\n' +
      '    at record (/app/node_modules/wisen-nulltrace/dist/index.js:1:1)';
    expect(parseStack(v8, 8)).toBe(
      'getUser (user.ts:42)\n<anonymous> (a.js:3)\nasync load (b.js:5)',
    );
    expect(parseStack('getUser@http://x/user.js:42:7\n@http://x/a.js:1:2\n', 8)).toBe(
      'getUser (user.js:42)\n<anonymous> (a.js:1)',
    );
    expect(parseStack(undefined, 8)).toBeUndefined();
    expect(parseStack('something else', 8)).toBeUndefined();
  });
});
