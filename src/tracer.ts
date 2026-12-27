import { expectationError } from './error.js';
import { format } from './format.js';
import { buildReport } from './report.js';
import type {
  AllowedNullish,
  AllowOptions,
  ArrayInput,
  CaptureMetadata,
  EventInput,
  ExplainFormat,
  ExplainOptions,
  LinkSource,
  MapLike,
  NullishKind,
  NullTraceEvent,
  NullTraceOptions,
  NullTracer,
  NullTraceReport,
  NullTraceStats,
  Provenance,
  ReadOptions,
  TraceContext,
  TraceSummary,
  TrackedValue,
  WrapOptions,
} from './types.js';
import {
  cleanText,
  createRedactor,
  formatPath,
  isNullish,
  kindOf,
  MAX_TEXT,
  now,
  parseStack,
  sanitize,
  type Redactor,
} from './utils.js';

type Kind = 'null' | 'undefined';
type Meta = CaptureMetadata | string | undefined;

const OUTSIDE = 'missing_array_element';

const toMeta = (meta: Meta): CaptureMetadata =>
  typeof meta === 'string' ? { label: meta } : (meta ?? {});

const allows = (allow: AllowedNullish | undefined, kind: Kind) =>
  allow === 'nullish' || allow === kind;

/** Accepted values: the smallest integer, or a list. */
const RULES: [keyof NullTraceOptions, number | string[]][] = [
  ['stackLimit', 1],
  ['maxEvents', 1],
  ['maxTraces', 1],
  ['maxEventsPerTrace', 1],
  ['maxMetadataSize', 0],
  ['expectationMode', ['report', 'throw']],
  ['linking', ['infer', 'explicit']],
  ['overflowPolicy', ['drop_oldest', 'drop_newest']],
];

function validate(options: NullTraceOptions): void {
  for (const [name, rule] of RULES) {
    const value = options[name] as never;
    const valid =
      typeof rule === 'number'
        ? Number.isSafeInteger(value) && value >= rule
        : rule.includes(value);
    if (value !== undefined && !valid) {
      throw new TypeError(
        `wisen-nulltrace: "${name}" must be ` +
          (typeof rule === 'number' ? `an integer >= ${rule}` : rule.join(' or ')),
      );
    }
  }
}

interface Entry {
  readonly event: NullTraceEvent;
  readonly trace: Trace;
  /** The origin of the chain, if there is only one. */
  readonly root: string | undefined;
  alive: boolean;
}

/** A list with fast removal at the front. */
class Queue {
  private items: Entry[] = [];
  private head = 0;

  push(entry: Entry): void {
    this.items.push(entry);
  }

  /** Removes and returns the oldest entry that is still in use. */
  shift(): Entry | undefined {
    let entry: Entry | undefined;
    do entry = this.items[this.head++];
    while (entry && !entry.alive);
    if (this.head > 32 && this.head * 2 > this.items.length) this.compact();
    return entry;
  }

  compact(): void {
    this.items = this.live();
    this.head = 0;
  }

  /** Forgets removed entries if there are more of them than entries in use. */
  trim(used: number): void {
    if (this.items.length - this.head > used * 2 + 64) this.compact();
  }

  live(): Entry[] {
    return this.items.slice(this.head).filter((entry) => entry.alive);
  }
}

class Core {
  readonly traces = new Map<string, Trace>();
  readonly index = new Map<string, Entry>();
  readonly queue = new Queue();
  readonly redact: Redactor;
  readonly ignoreLabels: ReadonlySet<string>;
  readonly ignorePaths: ReadonlySet<string>;
  counts: Record<string, number> = {};
  enabled: boolean;
  disposed = false;
  private lastTrace = 0;
  private inCallback = false;

  constructor(readonly options: NullTraceOptions) {
    validate(options);
    this.enabled = options.enabled ?? true;
    this.redact = createRedactor(options.redactPaths ?? []);
    this.ignoreLabels = new Set(options.ignoreLabels);
    this.ignorePaths = new Set(options.ignorePaths);
  }

  nextTraceId(): string {
    const prefix = this.options.idPrefix ?? 'nt';
    return `${prefix}-${String(++this.lastTrace).padStart(3, '0')}`;
  }

  count(name: string, by = 1): void {
    this.counts[name] = (this.counts[name] ?? 0) + by;
  }

  /** Runs a callback of the application. It must neither break the application nor recurse. */
  guard<T>(callback: () => T): T | undefined {
    if (this.inCallback) return undefined;
    this.inCallback = true;
    try {
      return callback();
    } catch {
      this.count('callbackErrors');
      return undefined;
    } finally {
      this.inCallback = false;
    }
  }

  readonly text = (value: string, max = MAX_TEXT): string => {
    const { redactText } = this.options;
    if (!redactText) return cleanText(value, max);
    try {
      return cleanText(String(redactText(value)), max);
    } catch {
      this.count('callbackErrors');
      return '[REDACTED]';
    }
  };

  register(trace: Trace): void {
    if (this.traces.size >= (this.options.maxTraces ?? 100)) {
      let victim: Trace | undefined;
      for (const candidate of this.traces.values()) {
        victim ??= candidate;
        if (candidate.finishedAt !== undefined) {
          victim = candidate;
          break;
        }
      }
      if (victim) {
        this.count('droppedEvents', victim.size);
        victim.evicted = true;
        victim.dropped += victim.size;
        this.remove(victim);
      }
    }
    this.traces.set(trace.id, trace);
    this.count('traces');
  }

  /** Removes a trace and its events. */
  remove(trace: Trace): void {
    for (const entry of trace.queue.live()) this.kill(entry);
    trace.queue.compact();
    this.traces.delete(trace.id);
  }

  private kill(entry: Entry): void {
    entry.alive = false;
    entry.trace.size--;
    this.index.delete(entry.event.id);
  }

  /** Returns false if there is no space for the event. */
  store(entry: Entry): boolean {
    const { trace } = entry;
    const { maxEvents = 1000, maxEventsPerTrace = maxEvents, overflowPolicy } = this.options;
    const full =
      trace.size >= maxEventsPerTrace
        ? trace.queue
        : this.index.size >= maxEvents
          ? this.queue
          : undefined;
    if (full) {
      const victim = overflowPolicy === 'drop_newest' ? entry : (full.shift() as Entry);
      victim.trace.dropped++;
      this.count('droppedEvents');
      if (victim === entry) return false;
      this.kill(victim);
    }
    trace.queue.push(entry);
    this.queue.push(entry);
    trace.size++;
    this.index.set(entry.event.id, entry);
    // An event that one list removed stays in the other list until then.
    this.queue.trim(this.index.size);
    trace.queue.trim(trace.size);
    return true;
  }
}

function linkIds(from: LinkSource | undefined): string[] {
  if (from === undefined) return [];
  if (typeof from === 'string') return [from];
  if ('length' in from) return [...new Set(from.flatMap(linkIds))];
  return from.eventId === undefined ? [] : [from.eventId];
}

/** Finds a property like normal JavaScript, but without running a getter unless allowed. */
function lookup(
  target: unknown,
  key: PropertyKey,
  { inherited = true, accessors = 'skip' }: ReadOptions,
): [value: unknown, category?: NullishKind] {
  const object = Object(target) as object;
  let holder: object | null = object;
  let property: PropertyDescriptor | undefined;
  do property = Reflect.getOwnPropertyDescriptor(holder, key);
  while (!property && inherited && (holder = Reflect.getPrototypeOf(holder)));

  if (accessors === 'invoke' && (property || inherited)) {
    const value: unknown = Reflect.get(object, key, target);
    if (!isNullish(value)) return [value];
    if (property?.get) return [value, 'function_return'];
    if (property) return [value];
  } else if (property) {
    return 'value' in property ? [property.value] : [undefined, 'accessor_skipped'];
  }
  if (!Array.isArray(target) || !/^\d+$/.test(String(key))) return [undefined, 'missing_property'];
  return [undefined, Number(key) < target.length ? 'array_hole' : OUTSIDE];
}

class Trace implements TraceContext {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | undefined;
  lastEventId?: string;
  readonly startedAt: number | undefined;
  finishedAt: number | undefined;
  readonly queue = new Queue();
  size = 0;
  dropped = 0;
  evicted = false;
  private sequence = 0;
  /** The only possible origin of a nullish value in this trace, or null if there are several. */
  private sources: { [K in Kind]?: { id: string; root: string | undefined } | null } = {};

  constructor(
    private readonly core: Core,
    name: string,
    parentId?: string,
  ) {
    this.id = core.nextTraceId();
    this.name = core.text(name);
    this.parentId = parentId;
    this.startedAt = this.time();
  }

  private time(): number | undefined {
    return this.core.options.includeTimestamps === false ? undefined : Date.now();
  }

  reset(): void {
    this.sources = {};
    this.dropped = 0;
  }

  record(input: EventInput): string | undefined {
    const { core } = this;
    if (!core.enabled) return undefined;
    const { options } = core;
    const { receivedKind: received, valueKind, category } = input;
    const id = `${this.id}:${++this.sequence}`;

    let parents = linkIds(input.from);
    let provenance: Provenance = parents.length ? 'linked' : received ? 'unknown' : 'origin';
    let root: string | undefined = id;
    if (parents.length) {
      const known = new Set(parents.map((parent) => core.index.get(parent)?.root));
      root = known.size === 1 ? [...known][0] : undefined;
    } else if (received) {
      const source = this.sources[received];
      if (source && !input.from && options.linking !== 'explicit') {
        parents = [source.id];
        provenance = 'inferred';
        root = source.root;
      } else {
        // There is a value of unknown origin now, so later links would be guesses.
        this.sources[received] = null;
        root = undefined;
      }
    }
    if (
      valueKind !== 'not_applicable' &&
      category !== 'expectation_failed' &&
      category !== 'recovered'
    ) {
      const source = this.sources[valueKind];
      if (source === undefined) this.sources[valueKind] = root === undefined ? null : { id, root };
      else if (source && (root === undefined || source.root !== root)) {
        this.sources[valueKind] = null;
      }
    }
    this.lastEventId = id;

    if (
      (valueKind === 'null' && options.trackNull === false) ||
      (valueKind === 'undefined' && options.trackUndefined === false) ||
      (input.expected && options.trackExpected === false) ||
      (category === 'recovered' && options.trackRecovery === false) ||
      (input.label !== undefined && core.ignoreLabels.has(input.label)) ||
      (input.propertyPath &&
        core.ignorePaths.size > 0 &&
        core.ignorePaths.has(formatPath(input.propertyPath)))
    ) {
      return id;
    }

    const event: { -readonly [K in keyof NullTraceEvent]: NullTraceEvent[K] } = {
      id,
      traceId: this.id,
      parentEventIds: Object.freeze(parents),
      provenance,
      category,
      operation: core.text(input.operation ?? 'custom'),
      valueKind,
    };
    for (const key of ['label', 'source', 'message'] as const) {
      const text = input[key];
      if (text !== undefined) event[key] = core.text(text);
    }
    if (received) event.receivedKind = received;
    if (input.propertyPath) {
      event.propertyPath = Object.freeze(
        input.propertyPath
          .slice(0, 100)
          .map((key) => (typeof key === 'number' ? key : core.text(String(key)))),
      );
    }
    const time = this.time();
    if (time !== undefined) event.timestamp = time;
    if (input.durationMs !== undefined) event.durationMs = input.durationMs;
    if (input.expected) event.expected = true;
    if (input.recovered) event.recovered = true;
    if (input.metadata) {
      event.metadata = sanitize(
        input.metadata,
        core.redact,
        core.text,
        options.maxMetadataSize ?? 2000,
      ) as Record<string, unknown>;
    }
    if (options.captureStack) {
      const { stack } = new Error();
      const text = options.rawStack
        ? stack?.slice(0, 8000)
        : parseStack(stack, options.stackLimit ?? 8);
      if (text) event.stack = options.redactText ? core.text(text, 8000) : text;
    }
    Object.freeze(event);

    const { filter, onEvent } = options;
    if (filter && core.guard(() => filter(event)) === false) return id;
    if (this.evicted) {
      core.count('droppedEvents');
      this.dropped++;
      return id;
    }
    if (!core.traces.has(this.id)) core.register(this);
    if (!core.store({ event, trace: this, root, alive: true })) return id;

    core.count('events');
    core.count(category);
    if (category !== 'expectation_failed' && category !== 'recovered') core.count(`:${valueKind}`);
    if (input.expected) core.count('expected');
    if (onEvent) core.guard(() => onEvent(event));
    return id;
  }

  /** Records a nullish result. */
  note(value: null | undefined, operation: string, meta: Meta, extra?: Partial<EventInput>) {
    const kind = kindOf(value);
    return this.record({ category: kind, operation, valueKind: kind, ...toMeta(meta), ...extra });
  }

  capture<T>(value: T, metadata?: Meta): T {
    if (isNullish(value)) this.note(value, 'capture', metadata);
    return value;
  }

  track<T>(value: T, metadata?: Meta): TrackedValue<T> {
    return this.wrapValue(
      value,
      isNullish(value) ? this.note(value, 'capture', metadata) : undefined,
    );
  }

  private wrapValue<T>(value: T, eventId: string | undefined): TrackedValue<T> {
    const kind = isNullish(value) ? kindOf(value) : undefined;
    const from = { eventId };
    const tracked: TrackedValue<T> = {
      value,
      traceId: this.id,
      eventId,
      read: (key, options) => {
        const before = this.lastEventId;
        const result = this.readPath(value, [key], { from, ...options });
        return this.wrapValue(
          result as never,
          isNullish(result) && this.lastEventId !== before ? this.lastEventId : undefined,
        );
      },
      map: (operation, label) => this.combine([tracked], operation, label),
      expect: (label) => this.expect(value, { from, ...toMeta(label) }),
      fallback: (fallback, label) => {
        const result = this.fallback(value, fallback, { from, label: label as string });
        return this.wrapValue(result, kind && isNullish(result) ? this.lastEventId : undefined);
      },
    };
    return Object.freeze(tracked);
  }

  combine<const T extends readonly TrackedValue<unknown>[], U>(
    values: T,
    operation: (...values: { [I in keyof T]: T[I]['value'] }) => U,
    label?: string,
  ): TrackedValue<U> {
    const nullish = values.find((tracked) => isNullish(tracked.value));
    const meta: Partial<EventInput> = {
      label: label ?? (operation.name || 'map'),
      from: values,
      ...(nullish && { receivedKind: kindOf(nullish.value as null | undefined) }),
    };
    let result: U;
    try {
      result = operation(...(values.map((tracked) => tracked.value) as never));
    } catch (error) {
      if (nullish) this.fail('error', 'map', meta);
      throw error;
    }
    return this.wrapValue(
      result,
      isNullish(result)
        ? this.note(result, 'map', undefined, { ...meta, category: 'function_return' })
        : undefined,
    );
  }

  /** Records an operation that threw. The error itself can contain private data. */
  private fail(category: 'error' | 'rejected', operation: string, extra: Partial<EventInput>) {
    this.record({ operation, ...extra, category, valueKind: 'not_applicable' });
  }

  read(target: unknown, key: PropertyKey, options?: ReadOptions | string): never {
    return this.readPath(target, [key], options) as never;
  }

  readPath(target: unknown, path: readonly PropertyKey[], options?: ReadOptions | string): unknown {
    const meta = toMeta(options) as ReadOptions;
    const details: CaptureMetadata = meta;
    let { from } = meta;
    let value = target;
    for (let i = 0; i < path.length; i++) {
      if (isNullish(value)) {
        this.note(undefined, 'property_read', details, {
          category: 'nullish_receiver',
          receivedKind: kindOf(value),
          propertyPath: path,
          from,
        });
        return undefined;
      }
      const propertyPath = path.slice(0, i + 1);
      let category: NullishKind | undefined;
      try {
        [value, category] = lookup(value, path[i] as PropertyKey, meta);
      } catch (error) {
        this.fail('error', 'property_read', { ...details, propertyPath });
        throw error;
      }
      if (isNullish(value)) {
        from = this.note(value, 'property_read', details, {
          ...(category && { category }),
          propertyPath,
          from: undefined,
        });
      }
    }
    return value;
  }

  private nullishReceiver(value: null | undefined, operation: string, metadata: Meta): undefined {
    this.note(undefined, operation, metadata, {
      category: 'nullish_receiver',
      receivedKind: kindOf(value),
    });
  }

  at<T>(array: ArrayInput<T>, index: number, metadata?: Meta): T | undefined {
    const meta = { label: `at(${index})`, ...toMeta(metadata) };
    if (isNullish(array)) return this.nullishReceiver(array, 'array_at', meta);
    let position = Math.trunc(index) || 0;
    if (position < 0) position += array.length;
    const value = array[position];
    if (isNullish(value)) {
      const exists = position in (Object(array) as object);
      const missing = array.length > position && position >= 0 ? 'array_hole' : OUTSIDE;
      this.note(value, 'array_at', meta, exists ? {} : { category: missing });
    }
    return value;
  }

  find<T>(
    array: ArrayInput<T>,
    predicate: (value: T, index: number, array: readonly T[]) => unknown,
    metadata?: Meta,
  ): never {
    const meta = { label: 'find', ...toMeta(metadata) };
    if (isNullish(array)) return this.nullishReceiver(array, 'array_find', meta) as never;
    let found = false;
    const value = Array.prototype.find.call(
      array,
      (item: T, index: number, items: T[]) => (found = Boolean(predicate(item, index, items))),
    ) as T | undefined;
    if (isNullish(value)) {
      this.note(value, 'array_find', meta, found ? {} : { category: 'no_match' });
    }
    return value as never;
  }

  mapGet<K, V>(map: MapLike<K, V> | null | undefined, key: K, metadata?: Meta): V | undefined {
    const meta = { label: 'Map.get', ...toMeta(metadata) };
    if (isNullish(map)) return this.nullishReceiver(map, 'map_get', meta);
    const value = map.get(key);
    if (isNullish(value) && this.core.enabled) {
      this.note(value, 'map_get', meta, map.has(key) ? {} : { category: 'missing_map_entry' });
    }
    return value;
  }

  expect<T>(value: T, metadata?: Meta): T {
    if (!isNullish(value)) return value;
    const id = this.note(value, 'expect', metadata, {
      category: 'expectation_failed',
      receivedKind: kindOf(value),
    });
    if (this.core.options.expectationMode === 'throw') {
      const label = this.core.text(toMeta(metadata).label ?? 'expect');
      throw expectationError(label, value, this, id);
    }
    return value;
  }

  allowNullish<T>(value: T, options?: AllowOptions | string): T {
    if (isNullish(value)) {
      const { allow = 'nullish', ...meta } = toMeta(options) as AllowOptions;
      this.note(value, 'allow', meta, { expected: allows(allow, kindOf(value)) });
    }
    return value;
  }

  fallback<T, F>(value: T, fallback: F, metadata?: Meta): NonNullable<T> | F {
    return isNullish(value)
      ? this.settle(value, fallback, 'fallback', toMeta(metadata))
      : (value as NonNullable<T>);
  }

  recover<T, F>(value: T, operation: () => F, metadata?: Meta): NonNullable<T> | F {
    if (!isNullish(value)) return value as NonNullable<T>;
    const meta = { ...toMeta(metadata) };
    meta.label ??= operation.name || 'recover';
    const failed = (error: unknown): never => {
      this.fail('error', 'recover', { ...meta, receivedKind: kindOf(value) });
      throw error;
    };
    let result: F;
    try {
      result = operation();
    } catch (error) {
      return failed(error);
    }
    return result instanceof Promise
      ? (result.then(
          (settled: unknown) => this.settle(value, settled, 'recover', meta),
          failed,
        ) as F)
      : this.settle(value, result, 'recover', meta);
  }

  private settle<F>(
    value: null | undefined,
    result: F,
    operation: string,
    meta: CaptureMetadata,
  ): F {
    const receivedKind = kindOf(value);
    // A nullish fallback solves nothing: the chain goes on with the new value.
    if (isNullish(result)) this.note(result, operation, meta, { receivedKind });
    else
      this.note(value, operation, meta, { category: 'recovered', recovered: true, receivedKind });
    return result;
  }

  async runAsync<T>(metadata: CaptureMetadata | string, operation: () => PromiseLike<T> | T) {
    const start = now();
    let value: T;
    try {
      value = await operation();
    } catch (error) {
      this.fail('rejected', 'async_call', { ...toMeta(metadata), durationMs: now() - start });
      throw error;
    }
    if (isNullish(value)) {
      this.note(value, 'async_call', metadata, {
        category: 'async_return',
        durationMs: now() - start,
      });
    }
    return value;
  }

  summary(): Omit<TraceSummary, 'status'> {
    return {
      id: this.id,
      name: this.name,
      parentId: this.parentId,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt || undefined,
      finished: this.finishedAt !== undefined,
      events: this.size,
      droppedEvents: this.dropped,
    };
  }

  report(): NullTraceReport {
    return buildReport(
      [this.summary()],
      this.queue.live().map((entry) => entry.event),
    );
  }

  explain(options?: ExplainOptions | ExplainFormat): string {
    return format(this.report(), options);
  }

  finish(): void {
    this.finishedAt ??= this.time() ?? 0;
  }
}

/** Creates a tracer. Tracers are independent of each other. */
export function createNullTracer(options: NullTraceOptions = {}): NullTracer {
  const core = new Core({ ...options });
  let main: Trace | undefined;
  const current = (): TraceContext => {
    const { resolveTrace } = core.options;
    return (
      (resolveTrace && core.guard(resolveTrace)) ??
      (main = !main || main.evicted ? new Trace(core, 'default') : main)
    );
  };
  const events = () => core.queue.live().map((entry) => entry.event);
  const report = () => {
    const traces = [...core.traces.values()].map((trace) => trace.summary());
    const kept = traces.reduce((sum, trace) => sum + trace.droppedEvents, 0);
    return buildReport(traces, events(), (core.counts['droppedEvents'] ?? 0) - kept);
  };
  const clear = () => {
    for (const trace of [...core.traces.values()]) {
      core.remove(trace);
      trace.reset();
      if (trace.finishedAt !== undefined) trace.evicted = true;
    }
    core.queue.compact();
    core.counts = {};
  };

  return {
    get enabled() {
      return core.enabled;
    },
    capture(value, metadata) {
      return core.enabled && isNullish(value) ? current().capture(value, metadata) : value;
    },
    start(name, { parent } = {}) {
      const trace = new Trace(core, name, typeof parent === 'object' ? parent.id : parent);
      if (core.enabled) core.register(trace);
      return trace;
    },
    current,
    wrap(fn, settings) {
      const { label, trace, allow, metadata }: WrapOptions =
        typeof settings === 'string' ? { label: settings } : (settings ?? {});
      const name = label ?? (typeof fn.name === 'string' && fn.name ? fn.name : 'anonymous');
      // Only the call is intercepted: name, length, properties and `new` work as before.
      return new Proxy(fn, {
        apply(target, self: unknown, args: never[]) {
          const start = core.enabled ? now() : 0;
          const result: unknown = Reflect.apply(target, self, args);
          if (!core.enabled || (!isNullish(result) && !(result instanceof Promise))) return result;
          const context = (typeof trace === 'function' ? core.guard(trace) : trace) ?? current();
          const note = (
            value: unknown,
            category: NullishKind,
            operation: string,
            durationMs?: number,
          ) =>
            context.record({
              category,
              operation,
              label: name,
              valueKind: isNullish(value) ? kindOf(value) : 'not_applicable',
              expected: isNullish(value) && allows(allow, kindOf(value)),
              metadata: core.options.includeArguments
                ? { ...metadata, arguments: args }
                : metadata!,
              ...(durationMs !== undefined && { durationMs }),
            });
          if (isNullish(result)) {
            note(result, 'function_return', 'call');
            return result;
          }
          return (result as Promise<unknown>).then(
            (value) => {
              if (isNullish(value)) note(value, 'async_return', 'async_call', now() - start);
              return value;
            },
            (error: unknown) => {
              note(error ?? 0, 'rejected', 'async_call', now() - start);
              throw error;
            },
          );
        },
      });
    },
    report,
    explain: (settings) => format(report(), settings),
    stats(): NullTraceStats {
      const n = (name: string) => core.counts[name] ?? 0;
      return Object.freeze({
        traces: n('traces'),
        events: n('events'),
        nullEvents: n(':null'),
        undefinedEvents: n(':undefined'),
        missingProperties: n('missing_property'),
        functionReturns: n('function_return'),
        asyncReturns: n('async_return'),
        recoveredEvents: n('recovered'),
        expectedEvents: n('expected'),
        failedExpectations: n('expectation_failed'),
        droppedEvents: n('droppedEvents'),
        callbackErrors: n('callbackErrors'),
        rootCauses: buildReport([], events()).rootCauses.length,
      });
    },
    clear,
    enable() {
      core.enabled = !core.disposed;
    },
    disable() {
      core.enabled = false;
    },
    dispose() {
      clear();
      core.disposed = true;
      core.enabled = false;
    },
  };
}
