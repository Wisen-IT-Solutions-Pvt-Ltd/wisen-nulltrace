import { describe, expect, it } from 'vitest';
import { createNullTracer, formatReport, type TrackedValue } from '../src/index.js';

const start = (options = {}) => createNullTracer(options).start('loadUserProfile');

describe('links between native values', () => {
  it('infers a link if there is exactly one possible origin', () => {
    const trace = start();
    const user = trace.capture(undefined, 'getUser');
    const profile = trace.read(user, 'profile');
    const email = trace.read(profile, 'email');
    trace.expect(email, 'sendEmail');
    const report = trace.report();
    expect(report.rootCauses).toMatchObject([
      { label: 'getUser', confidence: 'inferred', status: 'unexpected', affectedExpectations: 1 },
    ]);
    expect(report.events.slice(1).every((e) => e.provenance === 'inferred')).toBe(true);
    expect(trace.explain()).toBe(`NULL TRACE REPORT

Trace: loadUserProfile
Root cause: getUser returned undefined
Links: inferred, the only recorded origin in this trace (not proven)

Propagation:
  1. getUser
     Returned undefined

  2. profile
     Property access received undefined

  3. email
     Property access received undefined

  4. sendEmail
     Expected a non-nullish value

Final status: unexpected nullish value`);
  });

  it('does not guess between unrelated origins', () => {
    const trace = start();
    trace.capture(undefined, 'a');
    trace.capture(undefined, 'b');
    trace.expect(undefined, 'c');
    const { rootCauses } = trace.report();
    expect(rootCauses.map((c) => [c.label, c.kind, c.status, c.confidence])).toEqual([
      ['a', 'undefined', 'unresolved', 'observed'],
      ['b', 'undefined', 'unresolved', 'observed'],
      ['c', 'unknown', 'unexpected', 'unknown'],
    ]);
    expect(trace.explain()).toContain('Origin: unknown (no single recorded origin)');
  });

  it('does not connect null with undefined, or different traces', () => {
    const tracer = createNullTracer();
    const [a, b] = [tracer.start('a'), tracer.start('b')];
    a.capture(null, 'x');
    a.expect(undefined, 'y');
    b.expect(null, 'z');
    expect(tracer.report().rootCauses.map((c) => c.kind)).toEqual(['null', 'unknown', 'unknown']);
  });

  it('stops guessing after a value of unknown origin', () => {
    const trace = start();
    trace.read(undefined, 'a');
    trace.read(undefined, 'b');
    trace.capture(undefined, 'c');
    trace.expect(undefined, 'd');
    expect(trace.report().events.map((e) => e.provenance)).toEqual([
      'unknown',
      'unknown',
      'origin',
      'unknown',
    ]);
  });

  it('follows null that becomes undefined', () => {
    const trace = start();
    const name = trace.read(trace.capture(null, 'getUser'), 'name');
    trace.expect(name, 'x');
    expect(trace.report().rootCauses).toMatchObject([{ label: 'getUser', valueKind: 'null' }]);
  });

  it('can be limited to explicit links', () => {
    const trace = start({ linking: 'explicit' });
    trace.capture(undefined, 'a');
    trace.expect(undefined, 'b');
    trace.expect(undefined, { label: 'c', from: `${trace.id}:1` });
    expect(trace.report().events.map((e) => e.provenance)).toEqual(['origin', 'unknown', 'linked']);
  });
});

describe('tracked values', () => {
  it('follows branches and recoveries', () => {
    const trace = start();
    const user = trace.track(undefined as { name: string } | undefined, 'getUser');
    user.read('profile').read('email').expect('sendEmail');
    const name = user.read('name').fallback('Guest', 'default username');
    expect(name.value).toBe('Guest');
    expect(name.eventId).toBeUndefined();
    expect(trace.report().rootCauses).toMatchObject([
      { label: 'getUser', confidence: 'linked', status: 'unexpected', recoveries: 1 },
    ]);
    expect(trace.explain('tree')).toBe(`loadUserProfile
└── getUser
    └── undefined
        ├── profile
        │   └── undefined
        │       └── email
        │           └── undefined
        │               └── sendEmail
        │                   └── EXPECTATION FAILED
        └── name
            └── undefined
                └── fallback: default username
                    └── RECOVERED`);
    expect(trace.explain()).toContain('5. name (from step 1)');
    expect(trace.explain('compact')).toBe(
      '[unexpected] getUser returned undefined | then: profile, email, sendEmail, name, default username',
    );
  });

  it('keeps unrelated tracked values apart', () => {
    const trace = start();
    const [a, b] = [trace.track(undefined, 'a'), trace.track(undefined, 'b')];
    b.expect('needs b');
    a.fallback(1);
    expect(trace.report().rootCauses.map((c) => [c.label, c.status])).toEqual([
      ['a', 'recovered'],
      ['b', 'unexpected'],
    ]);
  });

  it('is unresolved if only one branch is recovered', () => {
    const trace = start();
    const user = trace.track(null, 'user');
    user.read('a').fallback(1);
    user.read('b');
    expect(trace.report().rootCauses[0]!.status).toBe('unresolved');
  });

  it('starts a new origin at a missing property', () => {
    const trace = start();
    const user = trace.track({ id: 1 }, 'getUser');
    const id = user.read('id');
    expect([id.value, id.eventId]).toEqual([1, undefined]);
    user.read('email').expect('x');
    expect(trace.report().rootCauses).toMatchObject([
      { label: 'email', kind: 'missing_property', confidence: 'linked' },
    ]);
  });

  it('maps and combines values', () => {
    const trace = start();
    const [a, b] = [trace.track(undefined as string | undefined, 'a'), trace.track(null, 'b')];
    expect(a.map((value) => value ?? 'x').value).toBe('x');
    const both = trace.combine([a, b], (x, y) => x ?? y, 'either');
    both.expect('needs either');
    const { rootCauses, events } = trace.report();
    expect(events.find((e) => e.label === 'either')!.parentEventIds).toHaveLength(2);
    expect(rootCauses.map((c) => c.affectedExpectations)).toEqual([1, 1]);
    expect(trace.explain('tree')).toContain('either (2 origins)');
    trace.expect(null, { label: 'later', from: [a, b, a] });
    expect(trace.report().events.at(-1)!.parentEventIds).toEqual([a.eventId, b.eventId]);
  });

  it('records operations that throw because of a nullish value', () => {
    const trace = start();
    const user = trace.track(undefined as unknown as { name: string }, 'getUser');
    expect(() => user.map((value) => value.name)).toThrow(TypeError);
    expect(trace.explain()).toContain('Threw an exception for undefined');
    const fine = trace.track({ name: 'x' });
    expect(() => fine.map(() => JSON.parse('{') as unknown)).toThrow(SyntaxError);
    expect(trace.report().events).toHaveLength(2);
    expect(fine.map(() => undefined).eventId).toBeDefined();
    expect(trace.report().events.at(-1)!.provenance).toBe('origin');
  });

  it('continues the chain after a nullish fallback', () => {
    const trace = start();
    const value = trace.track(undefined, 'cached').fallback(null, 'default');
    expect(value.eventId).toBe(trace.lastEventId);
    value.expect('needed');
    expect(trace.report().rootCauses).toMatchObject([{ label: 'cached', status: 'unexpected' }]);
  });
});

describe('limits', () => {
  it('marks a chain as incomplete if its origin was removed', () => {
    const trace = start({ maxEvents: 2 });
    trace.track(undefined, 'getUser').read('a').read('b').expect('c');
    const report = trace.report();
    expect(report).toMatchObject({ incomplete: true, droppedEvents: 2 });
    expect(report.rootCauses).toMatchObject([
      { kind: 'unknown', confidence: 'unknown', incomplete: true, status: 'unexpected' },
    ]);
    expect(trace.explain()).toContain('unknown (earlier events are missing)');
    expect(trace.explain()).toContain('Incomplete: 2 events were dropped.');
  });

  it('marks a combined value as incomplete if one of its origins was removed', () => {
    const trace = start({ maxEvents: 2 });
    const [a, b] = [trace.track(undefined, 'a'), trace.track(undefined, 'b')];
    trace.combine([a, b], () => undefined, 'both');
    expect(trace.report().rootCauses).toMatchObject([{ label: 'b', incomplete: true }]);
  });

  it('can keep the oldest events instead', () => {
    const trace = start({ maxEvents: 2, overflowPolicy: 'drop_newest' });
    trace.track(undefined, 'a').read('b').expect('c');
    expect(trace.report().events.map((e) => e.label ?? e.propertyPath![0])).toEqual(['a', 'b']);
    expect(trace.report().droppedEvents).toBe(1);
  });

  it('limits events per trace without touching other traces', () => {
    const tracer = createNullTracer({ maxEventsPerTrace: 3, maxEvents: 10 });
    const [quiet, busy] = [tracer.start('quiet'), tracer.start('busy')];
    quiet.capture(null, 'keep');
    for (let i = 0; i < 1000; i++) busy.capture(null, `n${i}`);
    expect(quiet.report().events).toHaveLength(1);
    expect(busy.report().events.map((e) => e.label)).toEqual(['n997', 'n998', 'n999']);
    expect(tracer.stats()).toMatchObject({ events: 1001, droppedEvents: 997 });
  });

  it('keeps the newest events in order when many traces are full', () => {
    const tracer = createNullTracer({ maxEvents: 5 });
    const traces = [tracer.start('a'), tracer.start('b'), tracer.start('c')];
    for (let i = 0; i < 500; i++) traces[i % 3]!.capture(null, String(i));
    expect(tracer.report().events.map((e) => e.label)).toEqual(['495', '496', '497', '498', '499']);
    expect(tracer.report().droppedEvents).toBe(495);
  });

  it('removes finished traces first', () => {
    const tracer = createNullTracer({ maxTraces: 2 });
    const first = tracer.start('first');
    const done = tracer.start('done');
    done.capture(null, 'x');
    done.finish();
    tracer.start('third');
    expect(tracer.report().traces.map((t) => t.name)).toEqual(['first', 'third']);
    expect(tracer.report().droppedEvents).toBe(1);
    done.capture(null, 'late');
    expect(done.report()).toMatchObject({ events: [], incomplete: true, droppedEvents: 2 });
    tracer.start('fourth');
    first.capture(null, 'x');
    expect(first.report().events).toHaveLength(0);
    expect(tracer.stats().droppedEvents).toBe(3);
  });

  it('starts a new default trace if the old one was removed', () => {
    const tracer = createNullTracer({ maxTraces: 1 });
    tracer.capture(null, 'a');
    tracer.start('other');
    tracer.capture(null, 'b');
    expect(tracer.report().events.map((e) => e.label)).toEqual(['b']);
  });

  it('limits long chains in the text', () => {
    const trace = start();
    let value: TrackedValue<unknown> = trace.track<unknown>(undefined, 'root');
    for (let i = 0; i < 900; i++) value = value.read('next');
    expect(trace.explain()).toContain('… 851 more');
    expect(trace.explain({ format: 'compact', limit: 1 })).toContain('… 899 more');
    expect(trace.explain({ format: 'tree', limit: 3 })).toContain('└── …');
    expect(trace.report().rootCauses).toHaveLength(1);
  });
});

describe('formats', () => {
  it('describes every category', () => {
    const trace = start();
    const items = [undefined, , 1];
    trace.at(items, 0);
    trace.at(items, 1);
    trace.at(items, 9);
    trace.find(items, () => false);
    trace.mapGet(new Map(), 1);
    trace.mapGet(new Map([[1, null]]), 1);
    trace.read({ a: null }, 'a');
    trace.read(new Map(), 'size');
    trace.record({ category: 'async_return', operation: 'async_call', valueKind: 'null' });
    trace.record({
      category: 'property_deleted',
      operation: 'delete',
      valueKind: 'not_applicable',
    });
    trace.fallback(null, null, { label: 'fb', from: trace.lastEventId });
    trace.expect(null, { label: 'exp', from: 'gone:1' });
    trace.record({ category: 'null', operation: 'own', valueKind: 'null', expected: true });
    trace.record({
      category: 'nullish_receiver',
      operation: 'own',
      valueKind: 'null',
      receivedKind: 'null',
    });
    const text = trace.explain();
    for (const part of [
      'Element exists with the value undefined',
      'Array has a hole',
      'out of bounds',
      'No element matches',
      'Key does not exist',
      'Key exists with the value null',
      'Property exists with the value null',
      'which was not called',
      'Resolved with null',
      'Property was deleted',
      'Fallback is also null',
      'Received null',
      'Status: expected nullish value',
      'Observed by: exp',
    ]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('not_applicable');
    expect(trace.explain('tree')).toContain('null (expected)');
    expect(trace.explain('tree')).toContain('(origin unknown)');
  });

  it('writes details, JSON and empty reports', () => {
    const trace = start();
    expect(trace.explain()).toBe('No nullish values recorded.');
    trace.record({
      category: 'null',
      operation: 'x',
      valueKind: 'null',
      durationMs: 5,
      message: 'm',
      source: 's',
      metadata: { a: 1 },
    });
    expect(trace.explain()).toContain('Message: m\nSource: s\nDuration: 5.0 ms\nMetadata: {"a":1}');
    expect(JSON.parse(trace.explain({ format: 'json' }))).toEqual(
      JSON.parse(JSON.stringify(trace.report())),
    );
    expect(() => formatReport(trace.report(), 'toString' as never)).toThrow('unknown format');
    expect(createNullTracer().explain('tree')).toBe('No nullish values recorded.');
  });
});
