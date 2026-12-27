import { describe, expect, it, vi } from 'vitest';
import { consoleReporter, formatStats, printReport } from '../src/console.js';
import { createNullTracer } from '../src/index.js';
import { createNodeNullTracer } from '../src/node.js';
import { monitor } from '../src/proxy.js';
import { assertNoNullishIssues, explainError, formatMarkdown, scanNullish } from '../src/tools.js';

describe('monitor', () => {
  const setup = <T extends object>(target: T, options = {}) => {
    const tracer = createNullTracer();
    const proxy = monitor(tracer, target, { label: 'user', deep: true, ...options });
    const log = () => tracer.report().events.map((e) => `${e.operation} ${e.label} ${e.category}`);
    return { tracer, proxy, log };
  };

  it('records reads, assignments and deletions', () => {
    const target: Record<string, unknown> = { a: null, b: undefined, c: 1, profile: {} };
    const { proxy, log } = setup(target);
    void [proxy['a'], proxy['b'], proxy['c'], proxy['x']];
    void (proxy['profile'] as Record<string, unknown>)['name'];
    proxy['email'] = undefined;
    proxy['c'] = null;
    proxy['c'] = 2;
    delete proxy['c'];
    delete proxy['never'];
    expect(log()).toEqual([
      'property_read user.a null',
      'property_read user.b undefined',
      'property_read user.x missing_property',
      'property_read user.profile.name missing_property',
      'assignment user.email undefined',
      'assignment user.c null',
      'delete user.c property_deleted',
    ]);
    expect(Object.keys(target)).toEqual(['a', 'b', 'profile', 'email']);
  });

  it('links a read to the assignment or deletion that caused it', () => {
    const { proxy, tracer } = setup<Record<string, unknown>>({ email: 'x', name: 'y' });
    proxy['email'] = undefined;
    void proxy['email'];
    delete proxy['name'];
    void proxy['name'];
    const { events, rootCauses } = tracer.report();
    expect(events[1]!.parentEventIds).toEqual([events[0]!.id]);
    expect(rootCauses.map((c) => c.kind)).toEqual(['undefined', 'property_deleted']);
    expect(tracer.explain()).toContain('user.name: property was deleted');
    proxy['email'] = 'again';
    delete (proxy as { zzz?: 1 }).zzz;
    expect(proxy['email']).toBe('again');
  });

  it('keeps identity, cycles and originals', () => {
    const target: Record<string, unknown> = { child: {}, date: new Date(0), other: null };
    target['self'] = target;
    const { proxy } = setup(target);
    expect(proxy['child']).toBe(proxy['child']);
    expect(proxy['self']).toBe(proxy);
    expect((proxy['date'] as Date).getTime()).toBe(0);
    proxy['other'] = proxy['child'];
    expect(target['other']).toBe(target['child']);
    const nested = monitor(createNullTracer(), { inner: proxy });
    expect(nested.inner).toBe(proxy);
  });

  it('respects the rules for proxies', () => {
    const frozen = Object.freeze({ child: {}, missing: undefined });
    const { proxy } = setup(frozen);
    expect(proxy.child).toBe(frozen.child);
    expect(proxy.missing).toBeUndefined();
    expect(() => {
      (proxy as { child: unknown }).child = null;
    }).toThrow(TypeError);
    expect(() => {
      delete (proxy as { child?: unknown }).child;
    }).toThrow(TypeError);
  });

  it('works with arrays, classes, getters and inheriting objects', () => {
    class User {
      #name = 'x';
      child = { deep: null };
      custom = new (class Other {
        a = null;
      })();
      get name() {
        return this.#name;
      }
    }
    const { proxy, log } = setup(new User());
    expect(proxy.name).toBe('x');
    void proxy.child.deep;
    void proxy.custom.a; // Class instances inside are not monitored.
    const heir = Object.create(proxy) as Record<string, unknown>;
    heir['own'] = null;
    expect(Object.keys(heir)).toEqual(['own']);
    expect(log()).toEqual(['property_read user.child.deep null']);
    const list = setup([1, , null]);
    void [list.proxy[1], list.proxy[2], list.proxy[7]];
    expect(list.log().map((line) => line.split(' ')[2])).toEqual([
      'array_hole',
      'null',
      'missing_array_element',
    ]);
  });

  it('ignores the noise of the language and follows its options', async () => {
    const { proxy, log } = setup({});
    await proxy; // eslint-disable-line @typescript-eslint/await-thenable
    void `${JSON.stringify(proxy)}${proxy}`; // eslint-disable-line
    expect(log()).toEqual([]);
    const tracer = createNullTracer();
    const trace = tracer.start('t');
    const quiet = monitor<Record<string, unknown>>(
      trace,
      { a: null },
      {
        reads: false,
        writes: false,
      },
    );
    void quiet['a'];
    quiet['b'] = null;
    delete quiet['b'];
    expect(trace.report().events).toHaveLength(0);
    const plain = monitor(trace, { a: { b: null } });
    void plain.a.b;
    expect(trace.report().events).toHaveLength(0);
  });

  it('rejects unsupported targets', () => {
    const tracer = createNullTracer();
    for (const target of [new Map(), new Date(), new Uint8Array(1), null, 1]) {
      expect(() => monitor(tracer, target as object)).toThrow(TypeError);
    }
    expect(monitor(tracer, () => 1)()).toBe(1);
  });
});

describe('node', () => {
  it('finds the trace of concurrent operations', async () => {
    const tracer = createNodeNullTracer();
    const find = tracer.wrap(async function find(id: number) {
      await new Promise((resolve) => setTimeout(resolve, id % 3));
      return id % 2 ? undefined : id;
    });
    await Promise.all(
      Array.from({ length: 20 }, (_, id) =>
        tracer.run(`r${id}`, async (trace) => {
          expect(tracer.current()).toBe(trace);
          await find(id);
          tracer.capture(null, `c${id}`);
          await tracer.run('inner', (inner) => {
            expect(inner.parentId).toBe(trace.id);
            return Promise.resolve();
          });
          expect(trace.report().events.map((e) => e.label)).toEqual(
            id % 2 ? ['find', `c${id}`] : [`c${id}`],
          );
        }),
      ),
    );
    expect(tracer.report().traces.every((trace) => trace.finished)).toBe(true);
    expect(tracer.enabled).toBe(true);
    tracer.disable();
    expect(tracer.enabled).toBe(false);
  });

  it('keeps results and exceptions', async () => {
    const tracer = createNodeNullTracer();
    expect(tracer.run('a', () => 1)).toBe(1);
    expect(() =>
      tracer.run('b', () => {
        throw new RangeError();
      }),
    ).toThrow(RangeError);
    await expect(tracer.run('c', () => Promise.reject(new RangeError()))).rejects.toThrow(
      RangeError,
    );
    expect(tracer.report().traces.map((t) => t.finished)).toEqual([true, true, true]);
    expect(tracer.current().name).toBe('default');
  });
});

describe('console', () => {
  const fake = () => ({
    log: vi.fn(),
    warn: vi.fn(),
    group: vi.fn(),
    groupCollapsed: vi.fn(),
    groupEnd: vi.fn(),
    table: vi.fn(),
  });

  it('prints reports', () => {
    const trace = createNullTracer().start('t');
    trace.capture(null, 'x');
    const out = fake();
    printReport(trace, { console: out });
    printReport(trace, { console: out, collapsed: true, format: 'table' });
    printReport(trace, { console: out, minStatus: 'unexpected' });
    expect(out.group).toHaveBeenCalledWith('wisen-nulltrace: unresolved, 1 root causes');
    expect(out.log).toHaveBeenCalledOnce();
    expect(out.table.mock.calls[0]![0]).toMatchObject([{ label: 'x', value: 'null' }]);
    expect(out.groupEnd).toHaveBeenCalledTimes(2);
    const log = vi.spyOn(console, 'group').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    printReport(trace);
    expect(log).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });

  it('prints events and statistics', () => {
    const out = fake();
    const tracer = createNullTracer({ onEvent: consoleReporter({ console: out }) });
    tracer.current().read({}, 'quiet');
    tracer.current().expect(null, 'loud');
    expect(out.warn.mock.calls).toEqual([['[nulltrace] nt-001:2 expectation_failed: loud (null)']]);
    const all = createNullTracer({
      captureStack: true,
      onEvent: consoleReporter({ console: out, filter: () => true }),
    });
    all.current().read({}, 'a');
    all.capture(null);
    expect(out.warn.mock.calls[1]![0]).toMatch(/missing_property: a \(undefined\)\n/);
    expect(out.warn.mock.calls[2]![0]).toContain('null: capture');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    createNullTracer({ onEvent: consoleReporter() }).current().expect(null);
    expect(warn).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
    expect(formatStats(tracer.stats())).toMatch(/^Traces: 1\nEvents: 2\nNull events: 0\n/);
    expect(formatStats(tracer.stats())).toContain('Failed expectations: 1');
  });
});

describe('tools', () => {
  it('scans data', () => {
    const data: Record<string, unknown> = {
      users: [{ name: 'a', email: null }, { name: undefined }],
      list: [1, , 2],
      get secret(): null {
        throw new Error();
      },
      map: new Map(),
      zero: 0,
    };
    data['self'] = data;
    const result = scanNullish(data, {
      required: [
        'users.*.email',
        'users.0.name',
        'none.deep',
        'users.1.name',
        'zero.x',
        'secret.x',
      ],
    });
    expect(result.nullish.map((n) => `${n.path} ${n.kind}`)).toEqual([
      'users.0.email null',
      'users.1.name undefined',
      'list.1 array_hole',
    ]);
    expect(result.missing.map((n) => `${n.path} ${n.kind}`)).toEqual([
      'users.0.email null',
      'users.1.email missing',
      'none missing',
      'users.1.name undefined',
      'zero.x missing',
    ]);
    expect(result.truncated).toBe(false);
    expect(scanNullish(undefined, { required: ['a'] }).missing).toMatchObject([
      { kind: 'undefined' },
    ]);
    expect(scanNullish(null).nullish).toHaveLength(1);
    expect(scanNullish([[[null]]], { maxDepth: 1 }).truncated).toBe(true);
    expect(scanNullish(new Array(1e9), { maxNodes: 50 })).toMatchObject({ truncated: true });
    expect(scanNullish(Object.assign(Object.create(null), { a: null })).nullish).toHaveLength(1);
    expect(scanNullish([1, 2, 3], { maxNodes: 4 }).truncated).toBe(false);
  });

  it('explains errors with candidates', () => {
    const tracer = createNullTracer();
    tracer.capture(undefined, 'getUser');
    tracer.capture(null, 'other');
    let error: unknown;
    try {
      void (undefined as unknown as { email: string }).email;
    } catch (caught) {
      error = caught;
    }
    const result = explainError(error, tracer);
    expect(result).toMatchObject({ valueKind: 'undefined', property: 'email' });
    expect(result.candidates.map((e) => e.label)).toEqual(['getUser']);
    expect(result.text).toContain('candidates, not proven');
    const messages: [string, string | undefined, string | undefined][] = [
      ["Cannot set properties of null (setting 'a')", 'null', 'a'],
      ['can\'t access property "b", x is undefined', 'undefined', 'b'],
      ["undefined is not an object (evaluating 'x.c')", 'undefined', 'c'],
      ['Cannot convert undefined or null to object', 'undefined', undefined],
      ["Cannot destructure property 'd' of 'x' as it is undefined.", 'undefined', undefined],
      ['x is null', 'null', undefined],
      ['x has no properties', undefined, undefined],
    ];
    for (const [message, kind, property] of messages) {
      const { valueKind, property: name } = explainError(new TypeError(message), tracer);
      expect([message, valueKind, name]).toEqual([message, kind, property]);
    }
    expect(explainError('text', tracer).candidates).toEqual([]);
    expect(explainError(new RangeError('x is null'), tracer).valueKind).toBeUndefined();
    tracer.clear();
    expect(explainError(error, tracer).text).toContain('not instrumented');
    tracer.current().read({}, 'p');
    tracer.current().record({ category: 'undefined', operation: 'own', valueKind: 'undefined' });
    expect(explainError(error, tracer).text).toMatch(/- own [^]*- p /);
  });

  it('fails tests with a report', () => {
    const trace = createNullTracer().start('t');
    expect(() => assertNoNullishIssues(trace)).not.toThrow();
    trace.capture(null, 'x');
    expect(() => assertNoNullishIssues(trace)).not.toThrow();
    expect(() => assertNoNullishIssues(trace, { allowUnresolved: false })).toThrow('Origin: x');
    trace.expect(null, 'y');
    expect(() => assertNoNullishIssues(trace)).toThrow('Expected a non-nullish value');
  });

  it('escapes Markdown', () => {
    const trace = createNullTracer().start('t');
    const user = trace.track(null, '<img src=x> | [a](http://b) @team `c`\n# d');
    user.read('a');
    user.read('b');
    const text = formatMarkdown(trace.report(), 2);
    expect(text).toContain('\\<img src\\=x\\> \\| \\[a\\]\\(http\\://b\\) \\@team \\`c\\`');
    expect(text).not.toMatch(/\n# d/);
    expect(text).toContain('\n… 1 more');
    expect(text).toContain('Confidence: linked');
  });
});
