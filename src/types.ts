/** The nullish value itself. `not_applicable` is used for events without one, e.g. a rejection. */
export type ValueKind = 'null' | 'undefined' | 'not_applicable';

/**
 * Why a value is nullish, or what happened to it. `null` and `undefined` mean that the value was
 * really there: a captured value, an existing property, a Map entry or an array element.
 */
export type NullishKind =
  | 'null'
  | 'undefined'
  | 'missing_property'
  | 'missing_array_element'
  | 'array_hole'
  | 'no_match'
  | 'function_return'
  | 'async_return'
  | 'missing_map_entry'
  | 'nullish_receiver'
  | 'accessor_skipped'
  | 'property_deleted'
  | 'expectation_failed'
  | 'recovered'
  | 'rejected'
  | 'error'
  | 'unknown';

/**
 * How an event is connected to earlier events:
 *
 * - `origin`: the value was first seen here.
 * - `linked`: connected by the code itself (tracked value, `from`, one `readPath` call).
 * - `inferred`: the trace had exactly one possible origin for this value. Not a proof.
 * - `unknown`: the value came from somewhere that was not recorded, or from one of several places.
 */
export type Provenance = 'origin' | 'linked' | 'inferred' | 'unknown';

export type Confidence = 'observed' | 'linked' | 'inferred' | 'unknown';

export type TraceStatus = 'clean' | 'expected' | 'recovered' | 'unresolved' | 'unexpected';

export type AllowedNullish = 'null' | 'undefined' | 'nullish';

export interface NullTraceEvent {
  readonly id: string;
  readonly traceId: string;
  readonly parentEventIds: readonly string[];
  readonly provenance: Provenance;
  readonly category: NullishKind;
  /** The operation that recorded the event, e.g. `property_read`. */
  readonly operation: string;
  readonly label?: string;
  readonly valueKind: ValueKind;
  /** The nullish value that the operation received, e.g. the object of a property access. */
  readonly receivedKind?: 'null' | 'undefined';
  /** Symbols are stored as text, so that events can always be written as JSON. */
  readonly propertyPath?: readonly (string | number)[];
  /** Milliseconds since 1970. Missing if `includeTimestamps` is false. */
  readonly timestamp?: number;
  readonly durationMs?: number;
  /** Where the value was observed. This is not necessarily where it was created. */
  readonly stack?: string;
  /** Source information that the caller supplied. */
  readonly source?: string;
  readonly message?: string;
  readonly expected?: boolean;
  readonly recovered?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** Earlier events that a value comes from: a tracked value, an event id, or several of them. */
export type LinkSource =
  | string
  | { readonly eventId?: string | undefined }
  | readonly (string | { readonly eventId?: string | undefined })[];

export interface CaptureMetadata {
  label?: string;
  /** Free text such as `GET /users`. */
  operation?: string;
  /** Free text such as `user-service.ts:42`. */
  source?: string;
  message?: string;
  /** Connects the event to earlier events. Without it, the library may infer a link. */
  from?: LinkSource | undefined;
  /** Copied, limited in size and redacted. The object itself is not kept. */
  metadata?: Record<string, unknown>;
}

export interface EventInput extends CaptureMetadata {
  category: NullishKind;
  valueKind: ValueKind;
  receivedKind?: 'null' | 'undefined';
  propertyPath?: readonly PropertyKey[];
  durationMs?: number;
  expected?: boolean;
  recovered?: boolean;
}

export interface ReadOptions extends CaptureMetadata {
  /** Look at the prototype chain, like normal JavaScript. Default: true. */
  inherited?: boolean;
  /**
   * `skip` (default) never runs a getter: the result is `undefined` and an `accessor_skipped`
   * event. `invoke` reads the property like normal JavaScript.
   */
  accessors?: 'skip' | 'invoke';
}

export interface AllowOptions extends CaptureMetadata {
  /** Which values are expected. Default: `nullish` (both). */
  allow?: AllowedNullish;
}

export interface WrapOptions {
  /** Default: the name of the function. */
  label?: string;
  /** Record into this trace instead of the default trace of the tracer. */
  trace?: TraceContext | (() => TraceContext | undefined);
  /** Return values that are normal for this function. */
  allow?: AllowedNullish;
  metadata?: Record<string, unknown>;
}

export interface StartOptions {
  parent?: TraceContext | string;
}

export type ExplainFormat = 'detailed' | 'compact' | 'tree' | 'json';

export interface ExplainOptions {
  /** Default: `detailed`. */
  format?: ExplainFormat;
  /** The largest number of events per root cause, and the largest depth of a tree. Default: 50. */
  limit?: number;
}

export interface RootCause {
  readonly eventId: string;
  readonly traceId: string;
  /** `unknown` if the origin was not recorded. */
  readonly kind: NullishKind;
  readonly label: string;
  readonly valueKind: ValueKind;
  readonly propertyPath?: readonly (string | number)[];
  /** The weakest link between this origin and the events that follow from it. */
  readonly confidence: Confidence;
  readonly status: TraceStatus;
  readonly affectedExpectations: number;
  readonly failedExpectationIds: readonly string[];
  readonly recoveries: number;
  /** True if earlier events of this chain are no longer available. */
  readonly incomplete: boolean;
}

export interface TraceSummary {
  readonly id: string;
  readonly name: string;
  readonly parentId?: string;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  readonly finished: boolean;
  readonly status: TraceStatus;
  readonly events: number;
  readonly droppedEvents: number;
}

export interface NullTraceReport {
  readonly schemaVersion: 1;
  readonly status: TraceStatus;
  readonly traces: readonly TraceSummary[];
  readonly events: readonly NullTraceEvent[];
  readonly rootCauses: readonly RootCause[];
  readonly failedExpectations: number;
  readonly recoveredEvents: number;
  readonly droppedEvents: number;
  /** True if events were dropped or an event refers to one that is not in this report. */
  readonly incomplete: boolean;
}

export interface NullTraceStats {
  /** Traces started since creation or `clear()`. The default trace counts once it has events. */
  readonly traces: number;
  /** All recorded events, including events that were removed later to save memory. */
  readonly events: number;
  /** Events that produced `null`. Failed expectations and recoveries are not counted again. */
  readonly nullEvents: number;
  /** Events that produced `undefined`. Failed expectations and recoveries are not counted again. */
  readonly undefinedEvents: number;
  readonly missingProperties: number;
  readonly functionReturns: number;
  readonly asyncReturns: number;
  readonly recoveredEvents: number;
  readonly expectedEvents: number;
  readonly failedExpectations: number;
  readonly droppedEvents: number;
  /** Exceptions thrown by `onEvent`, `filter`, `redactText` or `resolveTrace`. */
  readonly callbackErrors: number;
  /** Different origins among the events that are still stored. */
  readonly rootCauses: number;
}

export interface NullTraceOptions {
  /** Default: true. */
  enabled?: boolean;
  /** Default: false. */
  captureStack?: boolean;
  /** Default: 8. The JavaScript engine has its own limit, usually 10 including library frames. */
  stackLimit?: number;
  /** Keep the unchanged stack text, including full file paths. Default: false. */
  rawStack?: boolean;
  /** Default: 1000. */
  maxEvents?: number;
  /** Default: 100. */
  maxTraces?: number;
  /** Default: the value of `maxEvents`. */
  maxEventsPerTrace?: number;
  /** Approximate number of characters of metadata per event. Default: 2000. */
  maxMetadataSize?: number;
  /** What `expect` does with a nullish value. Default: `report`. */
  expectationMode?: 'report' | 'throw';
  /** `infer` (default) links a value if the trace has exactly one possible origin. */
  linking?: 'infer' | 'explicit';
  trackNull?: boolean;
  trackUndefined?: boolean;
  trackExpected?: boolean;
  trackRecovery?: boolean;
  /** Default: true. */
  includeTimestamps?: boolean;
  /** Store a limited copy of the arguments of wrapped functions. Default: false. */
  includeArguments?: boolean;
  /** More metadata keys (`iban`) or full paths (`user.name`) to redact. */
  redactPaths?: readonly string[];
  /** Called for every label, message, name, property key and metadata text before it is stored. */
  redactText?: (text: string) => string;
  ignoreLabels?: readonly string[];
  /** Property paths to ignore, e.g. `user.middleName`. */
  ignorePaths?: readonly string[];
  /** Return false to not store an event. */
  filter?: (event: NullTraceEvent) => boolean;
  /** Which events to remove if there are too many. Default: `drop_oldest`. */
  overflowPolicy?: 'drop_oldest' | 'drop_newest';
  /** Default: `nt`. Choose another one if the events of several tracers are combined. */
  idPrefix?: string;
  /** Finds the trace for `tracer.capture` and wrapped functions, e.g. with AsyncLocalStorage. */
  resolveTrace?: () => TraceContext | undefined;
  /** Exceptions of the callback are counted, not thrown. */
  onEvent?: (event: NullTraceEvent) => void;
}

type Read<T, K> = K extends keyof NonNullable<T> ? NonNullable<T>[K] | undefined : unknown;

/**
 * A value together with its history. It is an ordinary object, so it is always truthy, even if it
 * holds `undefined`. Use `.value` where the real value is needed.
 */
export interface TrackedValue<T> {
  readonly value: T;
  readonly traceId: string;
  /** The event that recorded the value. Missing if the value is not nullish. */
  readonly eventId?: string;
  read<K extends PropertyKey>(key: K, options?: ReadOptions): TrackedValue<Read<T, K>>;
  /** Always calls the operation, also with a nullish value. */
  map<U>(operation: (value: T) => U, label?: string): TrackedValue<U>;
  /** Like `trace.expect`. Returns the real value. */
  expect(label?: string | CaptureMetadata): T;
  fallback<F>(fallback: F, label?: string): TrackedValue<NonNullable<T> | F>;
}

export type ArrayInput<T> = ArrayLike<T> | null | undefined;

export interface MapLike<K, V> {
  get(key: K): V | undefined;
  has(key: K): boolean;
}

export interface TraceContext {
  readonly id: string;
  readonly name: string;
  readonly parentId?: string;
  /** The id of the latest event of this trace, for the `from` option. */
  readonly lastEventId?: string;

  /** Records the value if it is nullish and returns it unchanged. */
  capture<T>(value: T, metadata?: CaptureMetadata | string): T;
  /** Like `capture`, but returns a wrapper that remembers where the value comes from. */
  track<T>(value: T, metadata?: CaptureMetadata | string): TrackedValue<T>;
  /** Calls the operation with the real values. Its result has all the values as its parents. */
  combine<const T extends readonly TrackedValue<unknown>[], U>(
    values: T,
    operation: (...values: { [I in keyof T]: T[I]['value'] }) => U,
    label?: string,
  ): TrackedValue<U>;

  /** Reads a property. A nullish target gives `undefined`, like `target?.[key]`. */
  read<T, K extends keyof NonNullable<T>>(
    target: T,
    key: K,
    options?: ReadOptions | string,
  ): NonNullable<T>[K] | undefined;
  read(target: unknown, key: PropertyKey, options?: ReadOptions | string): unknown;
  readPath(target: unknown, path: readonly PropertyKey[], options?: ReadOptions | string): unknown;

  /** Like `array.at(index)`. */
  at<T>(array: ArrayInput<T>, index: number, metadata?: CaptureMetadata | string): T | undefined;
  /** Like `array.find(predicate)`. */
  find<T, S extends T>(
    array: ArrayInput<T>,
    predicate: (value: T, index: number, array: readonly T[]) => value is S,
    metadata?: CaptureMetadata | string,
  ): S | undefined;
  find<T>(
    array: ArrayInput<T>,
    predicate: (value: T, index: number, array: readonly T[]) => unknown,
    metadata?: CaptureMetadata | string,
  ): T | undefined;
  /** Like `map.get(key)`. The key is not recorded. */
  mapGet<K, V>(
    map: MapLike<K, V> | null | undefined,
    key: K,
    metadata?: CaptureMetadata | string,
  ): V | undefined;

  /** Records a problem if the value is nullish. Throws only if `expectationMode` is `throw`. */
  expect<T>(value: T, metadata?: CaptureMetadata | string): T;
  /** Records a nullish value as intended. */
  allowNullish<T>(value: T, options?: AllowOptions | string): T;
  /** Like `value ?? fallback`. */
  fallback<T, F>(value: T, fallback: F, metadata?: CaptureMetadata | string): NonNullable<T> | F;
  /** Like `value ?? operation()`. */
  recover<T, F>(
    value: T,
    operation: () => F,
    metadata?: CaptureMetadata | string,
  ): NonNullable<T> | F;

  runAsync<T>(metadata: CaptureMetadata | string, operation: () => PromiseLike<T> | T): Promise<T>;

  /** Records an event of your own, for integrations. Returns its id, or nothing if disabled. */
  record(event: EventInput): string | undefined;
  report(): NullTraceReport;
  explain(options?: ExplainOptions | ExplainFormat): string;
  /** Marks the trace as complete. Operations that are still running can add events later. */
  finish(): void;
}

export interface NullTracer {
  readonly enabled: boolean;
  capture<T>(value: T, metadata?: CaptureMetadata | string): T;
  start(name: string, options?: StartOptions): TraceContext;
  /** The trace that `capture` and wrapped functions use. */
  current(): TraceContext;
  /** Returns a function that behaves the same and records nullish results. */
  wrap<F extends (...args: never[]) => unknown>(fn: F, options?: WrapOptions | string): F;
  report(): NullTraceReport;
  explain(options?: ExplainOptions | ExplainFormat): string;
  stats(): NullTraceStats;
  /** Removes all events and finished traces, and resets the statistics. */
  clear(): void;
  enable(): void;
  disable(): void;
  /** Clears everything and disables the tracer for good. */
  dispose(): void;
}
