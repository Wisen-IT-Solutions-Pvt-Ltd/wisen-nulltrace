import { describe, expect, it, vi } from 'vitest';
import {
  assertNonNullish,
  createNullTracer,
  isNullish,
  NullTraceError,
  type NullTraceEvent,
} from '../src/index.js';

const falsy = [false, 0, -0, 0n, '', NaN, Symbol('s')];
const last = (source: { report(): { events: readonly NullTraceEvent[] } }) =>
  source.report().events.at(-1)!;

describe('nullish values', () => {
  it('recognizes only null and undefined', () => {
    expect([null, undefined].every(isNullish)).toBe(true);
    expect(falsy.some(isNullish)).toBe(false);
  });

  it('returns every value unchanged and records only nullish ones', () => {
    const tracer = createNullTracer();
    const object = {};
    for (const value of [...falsy, object, null, undefined]) {
      expect(tracer.capture(value, 'x')).toBe(value);
      const trace = tracer.start('t');
      expect(trace.expect(value)).toBe(value);
      expect(trace.fallback(value, 'F')).toBe(isNullish(value) ? 'F' : value);
      expect(trace.recover(value, () => 'F')).toBe(isNullish(value) ? 'F' : value);
      expect(trace.allowNullish(value)).toBe(value);
      expect(trace.track(value).value).toBe(value);
      expect(trace.report().events).toHaveLength(isNullish(value) ? 5 : 0);
    }
    expect(
      tracer
        .current()
        .report()
        .events.map((e) => e.category),
    ).toEqual(['null', 'undefined']);
  });

  it('stores the supplied details', () => {
    const tracer = createNullTracer();
    tracer.capture(null, {
      label: 'API',
      operation: 'GET /users',
      source: 'api.ts:1',
      message: 'why',
      metadata: { id: 1 },
    });
    expect(last(tracer)).toMatchObject({
      id: 'nt-001:1',
      traceId: 'nt-001',
      category: 'null',
      valueKind: 'null',
      label: 'API',
      operation: 'GET /users',
      source: 'api.ts:1',
      message: 'why',
      metadata: { id: 1 },
      provenance: 'origin',
    });
  });
});

describe('read', () => {
  const setup = () => createNullTracer().start('t');

  it('distinguishes missing, undefined, null and inherited properties', () => {
    const trace = setup();
    const symbol = Symbol('key');
    const object = Object.create({ inherited: null, base: 1 }) as Record<PropertyKey, unknown>;
    Object.assign(object, { a: undefined, b: null, c: 0, [symbol]: null });
    const category = (key: PropertyKey, options = {}) => {
      trace.read(object, key, options);
      return last(trace).category;
    };
    expect(category('missing')).toBe('missing_property');
    expect(category('a')).toBe('undefined');
    expect(category('b')).toBe('null');
    expect(category('inherited')).toBe('null');
    expect(category('base', { inherited: false })).toBe('missing_property');
    expect(category(symbol)).toBe('null');
    expect(last(trace).propertyPath).toEqual(['Symbol(key)']);
    const before = trace.report().events.length;
    expect(trace.read(object, 'c')).toBe(0);
    expect(trace.read(object, 'base')).toBe(1);
    expect(trace.read('text', 'length')).toBe(4);
    expect(trace.report().events).toHaveLength(before);
  });

  it('supports objects without prototype and frozen, circular objects', () => {
    const trace = setup();
    const object = Object.assign(Object.create(null) as Record<string, unknown>, { a: null });
    object['self'] = object;
    Object.freeze(object);
    expect(trace.readPath(object, ['self', 'self', 'a'])).toBeNull();
    expect(last(trace).propertyPath).toEqual(['self', 'self', 'a']);
  });

  it('does not run getters unless allowed', () => {
    const trace = setup();
    const getter = vi.fn(() => undefined);
    const object = Object.defineProperty({ set only(_: number) {} }, 'x', { get: getter });
    expect(trace.read(object, 'x' as string)).toBeUndefined();
    expect(getter).not.toHaveBeenCalled();
    expect(last(trace).category).toBe('accessor_skipped');
    trace.read(object, 'x' as string, { accessors: 'invoke' });
    expect(getter).toHaveBeenCalledOnce();
    expect(last(trace).category).toBe('function_return');
    trace.read(object, 'only', { accessors: 'invoke' });
    expect(last(trace).category).toBe('undefined');
    trace.read(object, 'none' as string, { accessors: 'invoke' });
    expect(last(trace).category).toBe('missing_property');
    const list = new Map([[1, 1]]);
    expect(trace.read(list, 'size')).toBeUndefined(); // Documented: `size` is a getter.
    expect(trace.read(list, 'size', { accessors: 'invoke' })).toBe(1);
    expect(
      trace.read(new Map(), 'size', { accessors: 'invoke', inherited: false }),
    ).toBeUndefined();
  });

  it('passes on the exception of a getter', () => {
    const trace = setup();
    const object = {
      get bad(): string {
        throw new RangeError('private');
      },
    };
    expect(() => trace.read(object, 'bad', { accessors: 'invoke' })).toThrow(RangeError);
    expect(last(trace)).toMatchObject({ category: 'error', valueKind: 'not_applicable' });
    expect(JSON.stringify(trace.report())).not.toContain('private');
  });

  it('reads paths and names the first nullish step', () => {
    const trace = setup();
    const data = { data: { user: null, list: [1] } };
    expect(trace.readPath(data, ['data', 'user', 'address', 'city'])).toBeUndefined();
    const { events, rootCauses } = trace.report();
    expect(events.map((e) => [e.category, e.propertyPath?.join('.')])).toEqual([
      ['null', 'data.user'],
      ['nullish_receiver', 'data.user.address.city'],
    ]);
    expect(rootCauses).toMatchObject([
      { label: 'data.user', valueKind: 'null', confidence: 'linked' },
    ]);
    expect(trace.readPath(data, [])).toBe(data);
    expect(trace.readPath(data, ['data', 'list', 0])).toBe(1);
    trace.readPath(data, ['data', 'list', 5]);
    expect(last(trace).category).toBe('missing_array_element');
  });

  it('is not affected by dangerous keys', () => {
    const trace = setup();
    trace.read({}, '__proto__');
    trace.read({}, 'line\nbreak\u202e');
    expect(last(trace).propertyPath).toEqual(['line\\u000abreak\\u202e']);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
});

describe('arrays and maps', () => {
  it('distinguishes the reasons of at()', () => {
    const trace = createNullTracer().start('t');
    const items = [1, undefined, null, , 5];
    const reason = (index: number) => {
      expect(trace.at(items, index)).toBe(items.at(index));
      return last(trace).category;
    };
    expect(trace.at(items, -1)).toBe(5);
    expect(trace.at(items, NaN)).toBe(1);
    expect(trace.at(items, 4.9)).toBe(5);
    expect(trace.report().events).toHaveLength(0);
    expect(reason(1)).toBe('undefined');
    expect(reason(2)).toBe('null');
    expect(reason(3)).toBe('array_hole');
    expect(reason(10)).toBe('missing_array_element');
    expect(reason(-6)).toBe('missing_array_element');
    expect(trace.at('ab', 5)).toBeUndefined();
    expect(trace.at(null, 0)).toBeUndefined();
    expect(last(trace)).toMatchObject({ category: 'nullish_receiver', receivedKind: 'null' });
  });

  it('distinguishes the reasons of find()', () => {
    const trace = createNullTracer().start('t');
    const items = [1, undefined, null];
    const predicate = vi.fn((value: unknown) => value === 1);
    expect(trace.find(items, predicate)).toBe(1);
    expect(predicate.mock.calls).toEqual([[1, 0, items]]);
    trace.find(items, (value) => value === 9, 'user 9');
    expect(last(trace)).toMatchObject({ category: 'no_match', label: 'user 9' });
    trace.find(items, (value) => value === undefined);
    expect(last(trace).category).toBe('undefined');
    trace.find(items, (value) => value === null);
    expect(last(trace).category).toBe('null');
    trace.find(undefined, () => true);
    expect(last(trace).category).toBe('nullish_receiver');
    expect(() =>
      trace.find(items, () => {
        throw new RangeError();
      }),
    ).toThrow(RangeError);
  });

  it('distinguishes missing Map keys without recording the key', () => {
    const trace = createNullTracer().start('t');
    const map = new Map<string, unknown>([
      ['u', undefined],
      ['n', null],
      ['v', 1],
    ]);
    expect(trace.mapGet(map, 'v')).toBe(1);
    const reasons = ['u', 'n', 'secret-key'].map((key) => {
      trace.mapGet(map, key);
      return last(trace).category;
    });
    expect(reasons).toEqual(['undefined', 'null', 'missing_map_entry']);
    expect(trace.explain()).not.toContain('secret-key');
    expect(trace.mapGet(null, 'x')).toBeUndefined();
    expect(last(trace).category).toBe('nullish_receiver');
  });
});

describe('wrap', () => {
  it('keeps arguments, this, results, exceptions and properties', () => {
    const tracer = createNullTracer();
    const object = {
      base: 2,
      add: tracer.wrap(function add(this: { base: number }, a: number, b = 1) {
        return this.base + a + b;
      }),
    };
    expect([object.add(3), object.add(3, 4)]).toEqual([6, 9]);
    const error = new Error('x');
    const bad = tracer.wrap(() => {
      throw error;
    });
    expect(() => bad()).toThrow(error);
    class Point {
      static origin = 0;
      constructor(readonly x: number) {}
    }
    const Wrapped = tracer.wrap(Point as unknown as typeof Point & (() => void));
    expect(new Wrapped(1)).toBeInstanceOf(Point);
    expect([Wrapped.origin, Wrapped.name, Wrapped.length]).toEqual([0, 'Point', 1]);
    const result = {};
    expect(tracer.wrap(() => result)()).toBe(result);
    expect(tracer.report().events).toHaveLength(0);
  });

  it('records nullish results with a name', () => {
    const tracer = createNullTracer();
    tracer.wrap(function getUser() {
      return undefined;
    })();
    tracer.wrap(() => null)();
    tracer.wrap(() => null, 'label')();
    tracer.wrap(() => null, { label: 'ok', allow: 'null', metadata: { a: 1 } })();
    expect(tracer.report().events.map((e) => [e.label, e.valueKind, e.expected])).toEqual([
      ['getUser', 'undefined', undefined],
      ['anonymous', 'null', undefined],
      ['label', 'null', undefined],
      ['ok', 'null', true],
    ]);
    expect(last(tracer).metadata).toEqual({ a: 1 });
  });

  it('observes promises, but not other thenables', async () => {
    const tracer = createNullTracer();
    const error = new Error('x');
    const load = tracer.wrap(async function load(value: unknown) {
      await Promise.resolve();
      if (value === error) throw error;
      return value;
    });
    expect(await load(1)).toBe(1);
    expect(await load(null)).toBeNull();
    await expect(load(error)).rejects.toBe(error);
    const reject = tracer.wrap(() => Promise.reject(null as never)); // eslint-disable-line
    await expect(reject()).rejects.toBeNull();
    expect(tracer.report().events.map((e) => [e.category, e.valueKind])).toEqual([
      ['async_return', 'null'],
      ['rejected', 'not_applicable'],
      ['rejected', 'not_applicable'],
    ]);
    const then = vi.fn();
    const query = { then };
    expect(tracer.wrap(() => query)()).toBe(query);
    expect(then).not.toHaveBeenCalled();
  });

  it('records into a chosen trace', () => {
    const tracer = createNullTracer();
    const trace = tracer.start('chosen');
    tracer.wrap(() => null, { trace })();
    tracer.wrap(() => null, { trace: () => trace })();
    tracer.wrap(() => null, { trace: () => undefined })();
    expect(trace.report().events).toHaveLength(2);
    expect(tracer.current().report().events).toHaveLength(1);
  });

  it('stores arguments only if asked, and redacted', () => {
    const run = (includeArguments: boolean) => {
      const tracer = createNullTracer({ includeArguments });
      tracer.wrap((user: object) => ('none' in user ? user : null))({ id: 1, password: 'x' });
      return last(tracer).metadata;
    };
    expect(run(false)).toBeUndefined();
    expect(run(true)).toEqual({ arguments: [{ id: 1, password: '[REDACTED]' }] });
  });
});

describe('runAsync and recover', () => {
  it('separates nullish results from rejections', async () => {
    const trace = createNullTracer().start('t');
    expect(await trace.runAsync('a', () => Promise.resolve(1))).toBe(1);
    expect(await trace.runAsync('b', () => Promise.resolve(null))).toBeNull();
    const error = new Error('private');
    await expect(trace.runAsync('c', () => Promise.reject(error))).rejects.toBe(error);
    const sync = () => {
      throw error;
    };
    await expect(trace.runAsync({ label: 'd' }, sync)).rejects.toBe(error);
    const { events, rootCauses } = trace.report();
    expect(events.map((e) => e.category)).toEqual(['async_return', 'rejected', 'rejected']);
    expect(events[0]!.durationMs).toBeGreaterThanOrEqual(0);
    expect(rootCauses).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain('private');
  });

  it('evaluates the fallback only if needed', () => {
    const trace = createNullTracer().start('t');
    const load = vi.fn(function loadDefault() {
      return 1;
    });
    expect(trace.recover(0, load)).toBe(0);
    expect(load).not.toHaveBeenCalled();
    trace.capture(undefined, 'cached');
    expect(trace.recover(undefined, load, 'defaults')).toBe(1);
    expect(trace.report().rootCauses).toMatchObject([
      { label: 'cached', status: 'recovered', recoveries: 1, confidence: 'inferred' },
    ]);
  });

  it('reports fallbacks that are nullish, throw or are asynchronous', async () => {
    const trace = createNullTracer().start('t');
    expect(trace.fallback(undefined, null, 'f')).toBeNull();
    expect(last(trace)).toMatchObject({ category: 'null', receivedKind: 'undefined' });
    const error = new Error('x');
    const bad = () => {
      throw error;
    };
    expect(() => trace.recover(null, bad)).toThrow(error);
    expect(last(trace)).toMatchObject({ category: 'error', label: 'bad' });
    expect(await trace.recover(null, () => Promise.resolve(2))).toBe(2);
    expect(last(trace)).toMatchObject({ category: 'recovered', label: 'recover' });
    expect(await trace.recover(null, () => Promise.resolve(null))).toBeNull();
    expect(last(trace).category).toBe('null');
    await expect(trace.recover(null, () => Promise.reject(error))).rejects.toBe(error);
    expect(last(trace).category).toBe('error');
  });
});

describe('expectations', () => {
  it('reports by default and throws if configured, also when disabled', () => {
    for (const enabled of [true, false]) {
      const report = createNullTracer({ enabled }).start('t');
      expect(report.expect(undefined, 'x')).toBeUndefined();
      expect(report.report().failedExpectations).toBe(enabled ? 1 : 0);

      const trace = createNullTracer({ enabled, expectationMode: 'throw' }).start('t');
      const value = trace.capture(null, 'getUser');
      let error: unknown;
      try {
        trace.expect(value, 'sendEmail');
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(NullTraceError);
      const failure = error as NullTraceError;
      expect(failure.name).toBe('NullTraceError');
      expect(failure.traceId).toBe(trace.id);
      expect(failure.eventId).toBe(enabled ? `${trace.id}:2` : '');
      expect(failure.message).toBe(
        'sendEmail: expected a non-nullish value, received null' +
          (enabled ? ' (origin: getUser, inferred)' : ''),
      );
      expect(failure.report.events).toHaveLength(enabled ? 2 : 0);
      expect(Object.keys(failure)).not.toContain('report');
      expect(() => trace.expect(null)).toThrow('expect: expected');
      expect(() => trace.expect(0)).not.toThrow();
    }
  });

  it('assertNonNullish always throws', () => {
    expect(() => assertNonNullish(0)).not.toThrow();
    expect(() => assertNonNullish(null)).toThrow('Assertion failed: expected');
    expect(() => assertNonNullish(undefined, 'User')).toThrow(NullTraceError);
    const trace = createNullTracer().start('t');
    const user = trace.track(undefined, 'getUser');
    expect(() => assertNonNullish(user.value, 'User', trace)).toThrow('origin: getUser, inferred');
    expect(trace.report().failedExpectations).toBe(1);
  });

  it('separates expected from unexpected values', () => {
    const trace = createNullTracer().start('t');
    trace.allowNullish(undefined, 'middleName');
    expect(trace.report()).toMatchObject({ status: 'expected', recoveredEvents: 0 });
    trace.allowNullish(undefined, { allow: 'null', label: 'x' });
    expect(last(trace).expected).toBeUndefined();
    expect(trace.report().status).toBe('unresolved');
  });
});
