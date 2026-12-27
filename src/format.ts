import { analyze, labelOf } from './report.js';
import type {
  ExplainFormat,
  ExplainOptions,
  NullTraceEvent,
  NullTraceReport,
  RootCause,
  TraceStatus,
} from './types.js';

export const STATUS: Record<TraceStatus, string> = {
  clean: 'no nullish values recorded',
  expected: 'expected nullish value',
  recovered: 'recovered',
  unresolved: 'unresolved',
  unexpected: 'unexpected nullish value',
};

const SOURCE: Record<string, string> = {
  capture: 'explicit capture',
  allow: 'expected nullish value',
  call: 'function call',
  async_call: 'asynchronous operation',
  property_read: 'property access',
  assignment: 'property assignment',
  delete: 'property deletion',
  array_at: 'array.at()',
  array_find: 'array.find()',
  map_get: 'Map.get()',
};

const REASON: { [K in NullTraceEvent['category']]?: string } = {
  missing_property: 'Property does not exist',
  missing_array_element: 'Index is out of bounds',
  array_hole: 'Array has a hole at this index',
  no_match: 'No element matches',
  missing_map_entry: 'Key does not exist',
  accessor_skipped: 'Property has a getter, which was not called',
  property_deleted: 'Property was deleted',
  rejected: 'Promise was rejected',
  expectation_failed: 'Expected a non-nullish value',
};

const CONTAINER: Record<string, string> = {
  property_read: 'Property',
  map_get: 'Key',
  array_at: 'Element',
  array_find: 'Element',
};

/** What happened, in words. */
export function describe(event: NullTraceEvent): string {
  const { category, valueKind, receivedKind, operation } = event;
  const reason = REASON[category];
  if (reason) return reason;
  if (category === 'nullish_receiver') {
    return `${operation === 'property_read' ? 'Property access received' : 'Received'} ${receivedKind}`;
  }
  if (category === 'error')
    return `Threw an exception${receivedKind ? ` for ${receivedKind}` : ''}`;
  if (category === 'recovered') return `Recovered from ${valueKind}`;
  if (category === 'async_return') return `Resolved with ${valueKind}`;
  if (category !== 'function_return') {
    if (receivedKind) return `Fallback is also ${valueKind}`;
    if (CONTAINER[operation]) return `${CONTAINER[operation]} exists with the value ${valueKind}`;
    if (operation === 'assignment') return `Assigned ${valueKind}`;
  }
  return `Returned ${valueKind}`;
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

export function originText(cause: RootCause, event: NullTraceEvent | undefined): string {
  if (!event || cause.kind === 'unknown') {
    return `unknown (${cause.incomplete ? 'earlier events are missing' : 'no single recorded origin'})`;
  }
  const text = lowerFirst(describe(event));
  if (/^(returned|resolved|assigned)/.test(text)) return `${cause.label} ${text}`;
  const value = cause.valueKind === 'not_applicable' ? '' : ` is ${cause.valueKind}`;
  return `${cause.label}${value}: ${text}`;
}

const LINKS: Record<string, string> = {
  inferred: 'inferred, the only recorded origin in this trace (not proven)',
  linked: 'explicit',
};

const indent = (text: string, spaces: number) => text.replace(/^/gm, ' '.repeat(spaces));

interface Chain {
  cause: RootCause;
  events: NullTraceEvent[];
}

export function chainsOf(report: NullTraceReport): Chain[] {
  const { roots } = analyze(report.events);
  const chains = new Map<string, Chain>(
    report.rootCauses.map((cause) => [cause.eventId, { cause, events: [] }]),
  );
  for (const event of report.events) {
    for (const root of roots.get(event.id) ?? []) chains.get(root.eventId)?.events.push(event);
  }
  return [...chains.values()];
}

export const steps = (
  events: NullTraceEvent[],
  limit: number,
  line: (e: NullTraceEvent, i: number) => string,
) =>
  events
    .slice(0, limit)
    .map(line)
    .concat(events.length > limit ? [`  … ${events.length - limit} more`] : []);

function detail(event: NullTraceEvent, spaces: number): string[] {
  const lines: string[] = [];
  if (event.message !== undefined) lines.push(`Message: ${event.message}`);
  if (event.source !== undefined) lines.push(`Source: ${event.source}`);
  if (event.durationMs !== undefined) lines.push(`Duration: ${event.durationMs.toFixed(1)} ms`);
  if (event.metadata) lines.push(`Metadata: ${JSON.stringify(event.metadata)}`);
  if (event.stack !== undefined) lines.push('Observed at:', indent(event.stack, 2));
  return lines.map((line) => indent(line, spaces));
}

/** The single event of a chain that has no further steps. */
function single({ cause, events: [event] }: { cause: RootCause; events: NullTraceEvent[] }) {
  const first = event as NullTraceEvent;
  return [
    'NULLISH VALUE DETECTED',
    '',
    `Trace ID: ${cause.traceId}`,
    `Value: ${cause.valueKind}`,
    `Origin: ${cause.kind === 'unknown' ? originText(cause, first) : cause.label}`,
    ...(cause.kind === 'unknown' ? [`Observed by: ${cause.label}`] : []),
    `Source: ${SOURCE[first.operation] ?? first.operation}`,
    `Reason: ${describe(first)}`,
    `Category: ${first.category}`,
    ...detail(first, 0),
    '',
    `Status: ${STATUS[cause.status]}`,
  ].join('\n');
}

function detailed(report: NullTraceReport, limit: number): string {
  const blocks = chainsOf(report).map((chain) => {
    const { cause, events } = chain;
    if (events.length === 1) return single(chain);
    // The steps are a list, so a branch has to say where it starts.
    const branch = (event: NullTraceEvent, i: number) => {
      const from = events.findIndex(({ id }) => event.parentEventIds.includes(id));
      return event.provenance === 'linked' && from >= 0 && from !== i - 1
        ? ` (from step ${from + 1})`
        : '';
    };
    const trace = report.traces.find(({ id }) => id === cause.traceId);
    return [
      'NULL TRACE REPORT',
      '',
      `Trace: ${trace?.name ?? cause.traceId}`,
      `Root cause: ${originText(
        cause,
        events.find(({ id }) => id === cause.eventId),
      )}`,
      ...(LINKS[cause.confidence] ? [`Links: ${LINKS[cause.confidence]}`] : []),
      '',
      'Propagation:',
      steps(events, limit, (event, i) =>
        [
          `  ${i + 1}. ${labelOf(event)}${branch(event, i)}`,
          `     ${describe(event)}`,
          ...detail(event, 5),
        ].join('\n'),
      ).join('\n\n'),
      '',
      `Final status: ${STATUS[cause.status]}`,
    ].join('\n');
  });
  return blocks.join('\n\n');
}

function compact(report: NullTraceReport, limit: number): string {
  return chainsOf(report)
    .map(({ cause, events }) => {
      const path = steps(events.slice(1), limit, (event) => labelOf(event).trim());
      return (
        `[${cause.status}] ${originText(cause, events[0])}` +
        (path.length ? ` | then: ${path.map((label) => label.trim()).join(', ')}` : '') +
        (cause.confidence === 'inferred' ? ' (inferred)' : '')
      );
    })
    .join('\n');
}

interface Node {
  text: string;
  children: Node[];
}

const RESULT: { [K in NullTraceEvent['category']]?: string } = {
  expectation_failed: 'EXPECTATION FAILED',
  recovered: 'RECOVERED',
  error: 'EXCEPTION',
  rejected: 'REJECTED',
  property_deleted: 'DELETED',
};

function tree(report: NullTraceReport, limit: number): string {
  const top = new Map<string, Node>(
    report.traces.map((trace) => [trace.id, { text: trace.name, children: [] }]),
  );
  const results = new Map<string, Node>();
  for (const event of report.events) {
    const result: Node = { text: RESULT[event.category] ?? event.valueKind, children: [] };
    if (event.expected) result.text += ' (expected)';
    const unknown = event.provenance === 'unknown' ? ' (origin unknown)' : '';
    const recovery = event.operation === 'fallback' || event.operation === 'recover';
    const node: Node = {
      text: `${recovery ? `${event.operation}: ` : ''}${labelOf(event)}${unknown}`,
      children: [result],
    };
    const parents = event.parentEventIds.flatMap((id) => results.get(id) ?? []);
    if (parents.length > 1) node.text += ` (${parents.length} origins)`;
    (parents[0] ?? top.get(event.traceId))?.children.push(node);
    results.set(event.id, result);
  }

  const lines: string[] = [];
  const draw = (node: Node, prefix: string, depth: number) => {
    node.children.forEach((child, i) => {
      const last = i === node.children.length - 1;
      const inner = prefix + (last ? '    ' : '│   ');
      lines.push(`${prefix}${last ? '└── ' : '├── '}${child.text}`);
      if (depth < limit * 2) draw(child, inner, depth + 1);
      else if (child.children.length) lines.push(`${inner}└── …`);
    });
  };
  for (const node of top.values()) {
    if (!node.children.length) continue;
    lines.push(node.text);
    draw(node, '', 1);
  }
  return lines.join('\n');
}

const FORMATS: Record<ExplainFormat, (report: NullTraceReport, limit: number) => string> = {
  detailed,
  compact,
  tree,
  json: (report) => JSON.stringify(report, null, 2),
};

/** Writes a report as text. */
export function format(
  report: NullTraceReport,
  options: ExplainOptions | ExplainFormat = {},
): string {
  const { format: name = 'detailed', limit = 50 } =
    typeof options === 'string' ? { format: options } : options;
  if (!Object.prototype.hasOwnProperty.call(FORMATS, name)) {
    throw new TypeError(`wisen-nulltrace: unknown format "${name}"`);
  }
  if (name === 'json') return FORMATS.json(report, limit);
  const text = report.events.length ? FORMATS[name](report, limit) : 'No nullish values recorded.';
  return report.droppedEvents
    ? `${text}\n\nIncomplete: ${report.droppedEvents} events were dropped.`
    : text;
}
