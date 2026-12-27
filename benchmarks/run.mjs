// Measures the built files. Every case runs several times; the median is printed.
// Usage: npm run build && npm run benchmark
import { cpus } from 'node:os';
import { createNullTracer, isNullish } from '../dist/index.js';
import { createNodeNullTracer } from '../dist/node.js';
import { monitor } from '../dist/proxy.js';

const ROUNDS = 7;
const TIME = 60; // Milliseconds per round
let sink;

const median = (values) => values.sort((a, b) => a - b)[values.length >> 1];
const show = (name, ns) => {
  const text = ns < 1000 ? `${ns.toFixed(1)} ns` : `${(ns / 1000).toFixed(1)} µs`;
  console.log(`${name.padEnd(48)} ${text.padStart(10)}`);
};

/** `run` executes the operation `n` times. */
async function bench(name, run) {
  let n = 1;
  for (;;) {
    const start = performance.now();
    await run(n);
    const time = performance.now() - start;
    if (time > TIME / 4) {
      n = Math.max(1, Math.ceil((n * TIME) / time));
      break;
    }
    n *= 4;
  }
  const results = [];
  for (let i = 0; i < ROUNDS; i++) {
    const start = performance.now();
    await run(n);
    results.push(((performance.now() - start) * 1e6) / n);
  }
  show(name, median(results));
}
const loop = (operation) => (n) => {
  for (let i = 0; i < n; i++) sink = operation(i);
};
const asyncLoop = (operation) => async (n) => {
  for (let i = 0; i < n; i++) sink = await operation(i);
};

console.log(`Node.js ${process.version}, ${cpus()[0].model.trim()}, time per operation\n`);
const user = { name: 'x', email: null };
const values = [user, 0, '', null];
const on = createNullTracer();
const off = createNullTracer({ enabled: false });
const trace = on.start('bench');
const offTrace = off.start('bench');
const getValue = (i) => values[i & 1];
const getNull = () => null;
const [wrapped, wrappedNull] = [on.wrap(getValue), on.wrap(getNull)];
const [offWrapped, offNull] = [off.wrap(getValue), off.wrap(getNull)];

await bench(
  'value === null || value === undefined',
  loop((i) => values[i & 3] === null || values[i & 3] === undefined),
);
await bench(
  'isNullish',
  loop((i) => isNullish(values[i & 3])),
);
await bench(
  'capture, value is not nullish',
  loop((i) => on.capture(values[i & 1], 'x')),
);
await bench(
  'capture, nullish (records an event)',
  loop(() => on.capture(null, 'x')),
);
await bench(
  'capture, nullish, disabled',
  loop(() => off.capture(null, 'x')),
);
const stacks = createNullTracer({ captureStack: true });
await bench(
  'capture, nullish, with stack',
  loop(() => stacks.capture(null, 'x')),
);
console.log();
await bench('function call', loop(getValue));
await bench('wrapped function, not nullish', loop(wrapped));
await bench('wrapped function, nullish', loop(wrappedNull));
await bench('wrapped function, not nullish, disabled', loop(offWrapped));
await bench('wrapped function, nullish, disabled', loop(offNull));
const load = async (i) => i;
await bench('await async function', asyncLoop(load));
await bench('await wrapped async function', asyncLoop(on.wrap(load)));
await bench(
  'await runAsync',
  asyncLoop((i) => trace.runAsync('x', () => load(i))),
);
console.log();
await bench(
  'object.key',
  loop(() => user.name),
);
await bench(
  'read, not nullish',
  loop(() => trace.read(user, 'name')),
);
await bench(
  'read, nullish',
  loop(() => trace.read(user, 'email')),
);
await bench(
  'read, nullish, disabled',
  loop(() => offTrace.read(user, 'email')),
);
const proxy = monitor(on, { child: { name: 'x', email: null } }, { deep: true });
await bench(
  'monitored object, deep read, not nullish',
  loop(() => proxy.child.name),
);
await bench(
  'monitored object, deep read, nullish',
  loop(() => proxy.child.email),
);
console.log();
const chain = (length) => {
  const target = createNullTracer({ maxEvents: length }).start('chain');
  let value = target.track(null, 'root');
  for (let i = 1; i < length; i++) value = value.read('next');
  return target;
};
await bench(
  'build a chain of 1000 events',
  loop(() => chain(1000)),
);
const [short, long] = [chain(1000), chain(10_000)];
await bench(
  'report, chain of 1000 events',
  loop(() => short.report()),
);
await bench(
  'report, chain of 10000 events',
  loop(() => long.report()),
);
await bench(
  'explain, chain of 1000 events',
  loop(() => short.explain()),
);
const many = createNullTracer({ maxTraces: 100 });
await bench(
  'start, 5 events, finish (100 traces stored)',
  loop(() => {
    const one = many.start('request');
    const value = one.track(null, 'user');
    value.read('a').read('b').read('c').expect('x');
    one.finish();
  }),
);
const node = createNodeNullTracer();
await bench('100 concurrent AsyncLocalStorage traces', async (n) => {
  for (let i = 0; i < n; i++) {
    await Promise.all(
      Array.from({ length: 100 }, () =>
        node.run('request', async () => {
          await null;
          node.capture(null, 'x');
        }),
      ),
    );
  }
});

console.log('\nMemory in use after garbage collection (default limits)');
const longRun = createNullTracer();
const heap = () => {
  gc();
  gc();
  return process.memoryUsage().heapUsed / 1024 / 1024;
};
let total = 0;
const base = heap();
for (const target of [10_000, 100_000, 1_000_000]) {
  for (; total < target; total += 5) {
    const one = longRun.start('request');
    const metadata = { id: total, items: [1, 2, 3] };
    const value = one.track(null, { label: `user ${total}`, metadata });
    value.read('a').read('b').read('c').expect('x');
    if (total % 2) one.finish();
  }
  const { events, traces } = longRun.report();
  console.log(
    `after ${String(total).padStart(7)} events: ${(heap() - base).toFixed(2)} MB more than at the start ` +
      `(${events.length} events and ${traces.length} traces stored)`,
  );
}
if (sink === values) console.log(); // Uses the results, so that no work is optimized away.
