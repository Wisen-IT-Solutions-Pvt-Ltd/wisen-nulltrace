import { chainsOf, describe, format, originText, STATUS, steps } from './format.js';
import { analyze, labelOf, worst } from './report.js';
import type { NullTraceEvent, NullTraceReport, TraceStatus } from './types.js';
import { cleanText, formatPath, isNullish } from './utils.js';

export interface NullishPath {
  /** For example `users.0.email`. */
  readonly path: string;
  readonly keys: readonly (string | number)[];
  readonly kind: 'null' | 'undefined' | 'array_hole' | 'missing';
}

export interface ScanOptions {
  /** Paths that must have a value, e.g. `user.email`. `*` stands for every array element. */
  required?: readonly string[];
  /** Default: 20. */
  maxDepth?: number;
  /** The largest number of visited values. Default: 10000. */
  maxNodes?: number;
}

export interface ScanResult {
  readonly nullish: readonly NullishPath[];
  /** The required paths that are missing or nullish. */
  readonly missing: readonly NullishPath[];
  /** True if a limit ended the search. */
  readonly truncated: boolean;
}

const isContainer = (value: unknown): value is object =>
  typeof value === 'object' && value !== null;

const isScannable = (value: unknown): value is object => {
  if (!isContainer(value)) return false;
  if (Array.isArray(value)) return true;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
};

/** Reads an own property without running a getter. */
const property = (object: object, key: string): PropertyDescriptor | undefined =>
  Object.getOwnPropertyDescriptor(object, key);

const result = (keys: readonly (string | number)[], kind: NullishPath['kind']): NullishPath => ({
  path: keys.map((key) => cleanText(String(key))).join('.'),
  keys,
  kind,
});

/**
 * Lists every nullish value in plain data such as an API response, without changing or recording
 * anything. Getters and class instances are not opened.
 */
export function scanNullish(data: unknown, options: ScanOptions = {}): ScanResult {
  const { required = [], maxDepth = 20, maxNodes = 10_000 } = options;
  const nullish: NullishPath[] = [];
  let truncated = false;
  let nodes = 0;

  const parents = new Set<object>();
  const visit = (value: unknown, keys: (string | number)[]): void => {
    if (++nodes > maxNodes) {
      truncated = true;
      return;
    }
    if (isNullish(value)) nullish.push(result(keys, value === null ? 'null' : 'undefined'));
    if (!isScannable(value) || parents.has(value)) return;
    if (keys.length >= maxDepth) {
      truncated = true;
      return;
    }
    parents.add(value);
    const isArray = Array.isArray(value);
    const names = isArray ? undefined : Object.keys(value);
    const length = isArray ? value.length : (names as string[]).length;
    for (let i = 0; i < length && nodes <= maxNodes; i++) {
      const key = names ? (names[i] as string) : i;
      const found = property(value, String(key));
      if (!found) {
        nodes++;
        nullish.push(result([...keys, key], 'array_hole'));
      } else if ('value' in found) visit(found.value, [...keys, key]);
    }
    if (nodes > maxNodes) truncated = true;
    parents.delete(value);
  };
  visit(data, []);

  const missing: NullishPath[] = [];
  const check = (value: unknown, rest: readonly string[], keys: (string | number)[]): void => {
    if (isNullish(value)) {
      const kind = value === null ? 'null' : keys.length ? 'missing' : 'undefined';
      missing.push(result(keys, kind));
      return;
    }
    const [key, ...next] = rest;
    if (key === undefined) return;
    if (key === '*' && Array.isArray(value)) {
      value.forEach((item, i) => check(item, next, [...keys, i]));
      return;
    }
    const found = isContainer(value) ? property(value, key) : undefined;
    // A getter counts as present: its value is not known without running it.
    if (found && !('value' in found)) return;
    if (found && found.value === undefined) {
      missing.push(result([...keys, key], 'undefined'));
    } else check(found?.value, next, [...keys, key]);
  };
  for (const path of required) check(data, path.split('.'), []);
  return { nullish, missing, truncated };
}

export interface ErrorExplanation {
  /** The nullish value in the error message, if the message has a known format. */
  readonly valueKind?: 'null' | 'undefined';
  /** The property that was read or written. */
  readonly property?: string;
  /** Recorded origins of such a value, newest first. They are candidates, not proven causes. */
  readonly candidates: readonly NullTraceEvent[];
  readonly text: string;
}

/**
 * Reads errors such as "Cannot read properties of undefined (reading 'email')" and lists recorded
 * events that produced this value and could therefore be the cause.
 */
export function explainError(
  error: unknown,
  source: { report(): NullTraceReport },
): ErrorExplanation {
  const message = error instanceof Error ? error.message.slice(0, 1000) : '';
  // V8, Firefox, Safari
  const kind =
    /(?:properties of|property '[^']*' of|convert) (undefined|null)\b/.exec(message) ??
    /\b(undefined|null) (?:has no properties|to object)/.exec(message) ??
    /\bis (undefined|null)\.?$/.exec(message) ??
    /\b(undefined|null) is not (?:an object|iterable|a function)/.exec(message);
  if (!(error instanceof TypeError) || !kind) {
    return { candidates: [], text: 'This is not a known error about a nullish value.' };
  }
  const valueKind = kind[1] as 'null' | 'undefined';
  const name = (/\((?:reading|setting) '([^']*)'\)/.exec(message) ??
    /access property "([^"]*)"/.exec(message) ??
    /evaluating '[^']*\.([\w$]+)'/.exec(message))?.[1];
  const candidates = source
    .report()
    .events.filter(
      (event) =>
        event.valueKind === valueKind &&
        event.category !== 'expectation_failed' &&
        event.category !== 'recovered',
    )
    .reverse()
    .slice(0, 10);
  const property = name === undefined ? undefined : cleanText(name);
  const lines = [
    `The code used ${valueKind} as an object` +
      (property === undefined ? '.' : `, at the property "${property}".`),
    candidates.length
      ? `Recorded events that produced ${valueKind}, newest first (candidates, not proven):`
      : `No recorded event produced ${valueKind}, so its origin is not instrumented.`,
    ...candidates.map(
      (event) =>
        `  - ${event.label ?? event.propertyPath?.join('.') ?? event.operation}` +
        ` (${event.category}, ${event.id})`,
    ),
  ];
  return {
    valueKind,
    ...(property !== undefined && { property }),
    candidates,
    text: lines.join('\n'),
  };
}

/**
 * For tests: throws an error with the full report if unexpected nullish values were recorded.
 * With `allowUnresolved: false`, values that nobody expected or recovered are a problem too.
 */
export function assertNoNullishIssues(
  source: { report(): NullTraceReport },
  { allowUnresolved = true }: { allowUnresolved?: boolean } = {},
): void {
  const report = source.report();
  const problems: TraceStatus[] = allowUnresolved ? ['unexpected'] : ['unexpected', 'unresolved'];
  if (problems.includes(report.status)) {
    throw new Error(`Nullish values were not handled:\n\n${format(report)}`);
  }
}

/** Escapes everything that Markdown, HTML and automatic links could react to. */
const escape = (text: string) => text.replace(/[\\`*_{}[\]()<>#+\-.!|~&:@$=]/g, '\\$&');

/** Writes a report as Markdown, e.g. for an issue. Recorded text is escaped. */
export function formatMarkdown(report: NullTraceReport, limit = 50): string {
  const lines = ['# Null trace report'];
  for (const { cause, events } of chainsOf(report)) {
    lines.push(
      '',
      `## ${escape(originText(cause, events[0]))}`,
      '',
      `- Trace: ${escape(cause.traceId)}`,
      `- Status: **${STATUS[cause.status]}**`,
      `- Confidence: ${cause.confidence}`,
      '',
      '| Step | Name | Result |',
      '| ---: | --- | --- |',
      ...steps(
        events,
        limit,
        (event, i) => `| ${i + 1} | ${escape(labelOf(event))} | ${escape(describe(event))} |`,
      ).map((line) => (line.startsWith('|') ? line : `\n${line.trim()}`)),
    );
  }
  return lines.join('\n');
}

export type EventGroup = 'trace' | 'label' | 'path' | 'category' | 'value' | 'status';

/** Counts the stored events per trace name, label, property path, category, value or status. */
export function groupEvents(
  source: { report(): NullTraceReport },
  by: EventGroup,
): Record<string, number> {
  const { events, traces } = source.report();
  const names = new Map(traces.map((trace) => [trace.id, trace.name]));
  const { roots } = analyze(events);
  const keyOf: Record<EventGroup, (event: NullTraceEvent) => string | undefined> = {
    trace: (event) => names.get(event.traceId),
    label: (event) => event.label,
    path: (event) => event.propertyPath && formatPath(event.propertyPath),
    category: (event) => event.category,
    value: (event) => event.valueKind,
    status: (event) => worst(roots.get(event.id) ?? []),
  };
  const groups = new Map<string, number>();
  for (const event of events) {
    const key = keyOf[by](event) ?? '(none)';
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return Object.fromEntries(groups);
}
