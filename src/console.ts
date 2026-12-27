import { formatReport } from './index.js';
import type {
  ExplainFormat,
  NullTraceEvent,
  NullTraceReport,
  NullTraceStats,
  TraceStatus,
} from './types.js';

export interface ConsoleLike {
  log(text: string): void;
  warn(text: string): void;
  group(title: string): void;
  groupCollapsed(title: string): void;
  groupEnd(): void;
  table(rows: readonly object[]): void;
}

declare const console: ConsoleLike;

export interface PrintOptions {
  /** Default: `detailed`. `table` prints one row per root cause. */
  format?: ExplainFormat | 'table';
  collapsed?: boolean;
  /** Print nothing if the status is less serious than this. Default: print always. */
  minStatus?: TraceStatus;
  console?: ConsoleLike;
}

const SEVERITY: TraceStatus[] = ['clean', 'expected', 'recovered', 'unresolved', 'unexpected'];

/** Prints the report of a tracer or trace as a console group. */
export function printReport(
  source: { report(): NullTraceReport },
  options: PrintOptions = {},
): void {
  const { format = 'detailed', minStatus = 'clean', console: out = console } = options;
  const report = source.report();
  if (SEVERITY.indexOf(report.status) < SEVERITY.indexOf(minStatus)) return;
  const title = `wisen-nulltrace: ${report.status}, ${report.rootCauses.length} root causes`;
  if (options.collapsed) out.groupCollapsed(title);
  else out.group(title);
  try {
    if (format === 'table') {
      out.table(
        report.rootCauses.map(({ label, valueKind, kind, status, confidence, ...cause }) => ({
          label,
          value: valueKind,
          kind,
          status,
          confidence,
          failedExpectations: cause.affectedExpectations,
        })),
      );
    } else out.log(formatReport(report, format));
  } finally {
    out.groupEnd();
  }
}

/** Returns an `onEvent` callback that prints events. By default only failed expectations. */
export function consoleReporter(
  options: {
    filter?: (event: NullTraceEvent) => boolean;
    console?: Pick<ConsoleLike, 'warn'>;
  } = {},
): (event: NullTraceEvent) => void {
  const { filter = (event) => event.category === 'expectation_failed', console: out = console } =
    options;
  return (event) => {
    if (!filter(event)) return;
    const name = event.label ?? event.propertyPath?.join('.') ?? event.operation;
    out.warn(
      `[nulltrace] ${event.id} ${event.category}: ${name} (${event.valueKind})` +
        (event.stack ? `\n${event.stack}` : ''),
    );
  };
}

/** Writes statistics as text. */
export function formatStats(stats: NullTraceStats): string {
  return Object.entries(stats)
    .map(([name, value]) => {
      const words = name.replace(/[A-Z]/g, (char) => ` ${char.toLowerCase()}`);
      return `${words.charAt(0).toUpperCase()}${words.slice(1)}: ${value}`;
    })
    .join('\n');
}
