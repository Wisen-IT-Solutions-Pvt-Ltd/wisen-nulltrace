import { AsyncLocalStorage } from 'node:async_hooks';
import { createNullTracer } from './index.js';
import type { NullTraceOptions, NullTracer, TraceContext } from './types.js';

export interface NodeNullTracer extends NullTracer {
  /**
   * Runs the function in a new trace. `capture` and wrapped functions use this trace, also after
   * `await`, in timers and in callbacks. The trace is finished when the result is there.
   */
  run<T>(name: string, operation: (trace: TraceContext) => T): T;
}

/** A tracer that finds the current trace with AsyncLocalStorage. For Node.js, Bun and Deno. */
export function createNodeNullTracer(
  options: Omit<NullTraceOptions, 'resolveTrace'> = {},
): NodeNullTracer {
  const storage = new AsyncLocalStorage<TraceContext>();
  const tracer = createNullTracer({ ...options, resolveTrace: () => storage.getStore() });
  const run = <T>(name: string, operation: (trace: TraceContext) => T): T => {
    const parent = storage.getStore();
    const trace = tracer.start(name, parent && { parent });
    let result: T;
    try {
      result = storage.run(trace, operation, trace);
    } catch (error) {
      trace.finish();
      throw error;
    }
    if (result instanceof Promise) return result.finally(() => trace.finish()) as T;
    trace.finish();
    return result;
  };
  // Adds to the same object, because `enabled` is a getter.
  return Object.assign(tracer, { run });
}
