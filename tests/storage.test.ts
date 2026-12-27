import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createNullTracer } from '../src/index.js';

// Compares the storage with a simple model: one plain list of events.
describe('storage', () => {
  const run = (policy: 'drop_oldest' | 'drop_newest') =>
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 12 }),
        fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 400 }),
        (maxEvents, maxEventsPerTrace, steps) => {
          const tracer = createNullTracer({ maxEvents, maxEventsPerTrace, overflowPolicy: policy });
          const traces = [0, 1, 2, 3].map((i) => tracer.start(`t${i}`));
          let model: { trace: number; label: string }[] = [];
          let dropped = 0;
          steps.forEach((trace, i) => {
            const own = model.filter((entry) => entry.trace === trace);
            const pool = own.length >= maxEventsPerTrace ? own : model;
            const isFull = pool === own || model.length >= maxEvents;
            if (isFull) dropped++;
            if (isFull && policy === 'drop_oldest') {
              model = model.filter((entry) => entry !== pool[0]);
            }
            const entry = { trace, label: String(i) };
            if (!isFull || policy === 'drop_oldest') model.push(entry);
            traces[trace]!.capture(null, entry.label);
          });
          const report = tracer.report();
          expect(report.events.map((e) => e.label)).toEqual(model.map((entry) => entry.label));
          expect(report.droppedEvents).toBe(dropped);
          expect(tracer.stats().events).toBe(
            policy === 'drop_oldest' ? steps.length : model.length,
          );
          traces.forEach((trace, i) => {
            const own = model.filter((entry) => entry.trace === i).map((entry) => entry.label);
            expect(trace.report().events.map((e) => e.label)).toEqual(own);
            expect(trace.report().traces[0]!.events).toBe(own.length);
          });
        },
      ),
      { numRuns: 300 },
    );
  it('drops the oldest events', () => run('drop_oldest'));
  it('drops the newest events', () => run('drop_newest'));
});
