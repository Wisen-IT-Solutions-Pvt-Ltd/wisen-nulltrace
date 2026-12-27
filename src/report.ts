import type {
  Confidence,
  NullTraceEvent,
  NullTraceReport,
  RootCause,
  TraceStatus,
  TraceSummary,
} from './types.js';
import { formatPath } from './utils.js';

export const labelOf = (event: NullTraceEvent): string =>
  event.label ?? (event.propertyPath ? formatPath(event.propertyPath) : event.operation);

type Writable<T> = { -readonly [K in keyof T]: T[K] };

interface Root extends Omit<Writable<RootCause>, 'failedExpectationIds'> {
  failedExpectationIds: string[];
  /** Ends of chains that are neither recovered nor expected. */
  open: number;
  expected: boolean | undefined;
}

export interface Analysis {
  /** The origins of every event. Events of one chain share the same array. */
  roots: Map<string, readonly Root[]>;
  causes: Root[];
}

const WEAKNESS: Record<Confidence, number> = { observed: 0, linked: 1, inferred: 2, unknown: 3 };

/** Follows the recorded links from the oldest to the newest event. */
export function analyze(events: readonly NullTraceEvent[]): Analysis {
  const roots = new Map<string, readonly Root[]>();
  const causes: Root[] = [];
  const parents = new Set<string>(); // Only events with explicit children.
  for (const event of events) {
    if (event.provenance === 'linked') event.parentEventIds.forEach((id) => parents.add(id));
  }

  for (const event of events) {
    const known = event.parentEventIds.filter((id) => roots.has(id));
    const incomplete = known.length < event.parentEventIds.length;
    let own: readonly Root[];
    if (known.length) {
      own =
        known.length === 1
          ? (roots.get(known[0] as string) as Root[])
          : [...new Set(known.flatMap((id) => roots.get(id) as Root[]))];
      for (const root of own) {
        const link: Confidence = event.provenance === 'inferred' ? 'inferred' : 'linked';
        if (WEAKNESS[link] > WEAKNESS[root.confidence]) root.confidence = link;
        if (incomplete) root.incomplete = true;
      }
    } else {
      const unknown = incomplete || event.provenance === 'unknown';
      const root: Root = {
        eventId: event.id,
        traceId: event.traceId,
        kind: unknown ? 'unknown' : event.category,
        label: labelOf(event),
        valueKind: event.valueKind,
        propertyPath: event.propertyPath,
        confidence: unknown ? 'unknown' : 'observed',
        status: 'unresolved',
        affectedExpectations: 0,
        failedExpectationIds: [],
        recoveries: 0,
        incomplete,
        open: 0,
        expected: event.expected,
      };
      causes.push(root);
      own = [root];
    }
    roots.set(event.id, own);

    const isOpen =
      event.category !== 'expectation_failed' &&
      !event.recovered &&
      !event.expected &&
      !parents.has(event.id) &&
      event.valueKind !== 'not_applicable';
    for (const root of own) {
      if (event.category === 'expectation_failed') {
        root.affectedExpectations = root.failedExpectationIds.push(event.id);
      } else if (event.recovered) root.recoveries++;
      // The value of an inferred chain can have been used in any order, so its order says nothing.
      else if (isOpen && event.id !== root.eventId && event.provenance === 'linked') root.open++;
    }
  }

  for (const root of causes) {
    root.status = root.affectedExpectations
      ? 'unexpected'
      : root.open
        ? 'unresolved'
        : root.recoveries
          ? 'recovered'
          : root.expected
            ? 'expected'
            : 'unresolved';
  }
  return { roots, causes };
}

/** A rejection or a deleted property is a cause only if something nullish follows from it. */
const isCause = (root: Root) =>
  root.valueKind !== 'not_applicable' || root.confidence !== 'observed';

const SEVERITY: TraceStatus[] = ['clean', 'expected', 'recovered', 'unresolved', 'unexpected'];
export const worst = (causes: readonly Root[]): TraceStatus =>
  causes.reduce<TraceStatus>(
    (status, cause) =>
      SEVERITY.indexOf(cause.status) > SEVERITY.indexOf(status) ? cause.status : status,
    'clean',
  );

export function buildReport(
  traces: readonly Omit<TraceSummary, 'status'>[],
  events: readonly NullTraceEvent[],
  droppedElsewhere = 0,
): NullTraceReport {
  const { causes: all } = analyze(events);
  const causes = all.filter(isCause);
  const byTrace = new Map<string, Root[]>();
  for (const cause of causes) {
    const list = byTrace.get(cause.traceId);
    if (list) list.push(cause);
    else byTrace.set(cause.traceId, [cause]);
  }
  const dropped = traces.reduce((sum, trace) => sum + trace.droppedEvents, droppedElsewhere);
  return Object.freeze({
    schemaVersion: 1,
    status: worst(causes),
    traces: Object.freeze(
      traces.map((trace) =>
        Object.freeze({ ...trace, status: worst(byTrace.get(trace.id) ?? []) }),
      ),
    ),
    events: Object.freeze([...events]),
    rootCauses: Object.freeze(
      causes.map((root) => {
        const { open, expected, ...cause } = root;
        void [open, expected]; // Only needed for the status.
        Object.freeze(cause.failedExpectationIds);
        return Object.freeze(cause);
      }),
    ),
    failedExpectations: events.filter((event) => event.category === 'expectation_failed').length,
    recoveredEvents: events.filter((event) => event.recovered).length,
    droppedEvents: dropped,
    incomplete: dropped > 0 || causes.some((cause) => cause.incomplete),
  });
}
