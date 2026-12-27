import { buildReport } from './report.js';
import type { NullTraceReport, TraceContext } from './types.js';
import { cleanText, isNullish, kindOf } from './utils.js';

/** Thrown by `assertNonNullish`, and by `expect` if `expectationMode` is `throw`. */
export class NullTraceError extends Error {
  override readonly name = 'NullTraceError';
  /** Empty if the assertion was used without a trace. */
  readonly traceId: string;
  /** Empty if no event was recorded, e.g. because tracing is disabled. */
  readonly eventId: string;
  /** Not enumerable, so that logging the error does not print the whole report. */
  declare readonly report: NullTraceReport;

  constructor(message: string, traceId: string, eventId: string, report: NullTraceReport) {
    super(message);
    this.traceId = traceId;
    this.eventId = eventId;
    Object.defineProperty(this, 'report', { value: report });
  }
}

export function expectationError(
  label: string,
  value: null | undefined,
  trace?: TraceContext,
  eventId = '',
): NullTraceError {
  const report = trace?.report() ?? buildReport([], []);
  // The recorded label is redacted already.
  const text = report.events.find((event) => event.id === eventId)?.label ?? label;
  const origins = report.rootCauses
    .filter((cause) => cause.kind !== 'unknown' && cause.failedExpectationIds.includes(eventId))
    .map((cause) => `${cause.label}${cause.confidence === 'inferred' ? ', inferred' : ''}`);
  return new NullTraceError(
    `${text}: expected a non-nullish value, received ${kindOf(value)}` +
      (origins.length ? ` (origin: ${origins.join('; ')})` : ''),
    trace?.id ?? '',
    eventId,
    report,
  );
}

/**
 * Throws a NullTraceError if the value is nullish, also if tracing is disabled. TypeScript knows
 * afterwards that the value is not nullish. With a trace, the error names the known origin.
 */
export function assertNonNullish<T>(
  value: T,
  message = 'Assertion failed',
  trace?: TraceContext,
): asserts value is NonNullable<T> {
  if (!isNullish(value)) return;
  const kind = kindOf(value);
  const id = trace?.record({
    category: 'expectation_failed',
    operation: 'assert',
    label: message,
    valueKind: kind,
    receivedKind: kind,
  });
  throw expectationError(cleanText(message), value, trace, id);
}
