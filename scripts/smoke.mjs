// Tests the built files as a user gets them: ESM, CommonJS and a browser bundle.
// Uses only features of the oldest supported Node.js version.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

// By package name, so that the "exports" of package.json are tested as well.
const require = createRequire(import.meta.url);
const API = 'NullTraceError assertNonNullish createNullTracer formatReport isNullish';
const load = {
  ESM: (name) => import(name),
  CommonJS: (name) => Promise.resolve(require(name)),
};
for (const [format, get] of Object.entries(load)) {
  const core = await get('wisen-nulltrace');
  assert.equal(Object.keys(core).sort().join(' '), API);
  const tracer = core.createNullTracer({
    captureStack: true,
    maxEvents: 20,
    maxTraces: 3,
    expectationMode: 'throw',
  });
  // The library hides its own stack lines.
  (function getUser() {
    tracer.capture(undefined, 'getUser');
  })();
  assert.match(tracer.report().events[0].stack, /^getUser \(smoke\.mjs:\d+\)/);

  const trace = tracer.start('t');
  const user = trace.track(undefined, 'getUser');
  user.read('name').fallback('Guest', 'default');
  assert.throws(() => user.expect('needed'), core.NullTraceError);
  assert.equal(trace.report().rootCauses[0].confidence, 'linked');
  assert.match(trace.explain('tree'), /RECOVERED/);
  assert.equal(await trace.runAsync('x', async () => null), null);
  assert.equal(await trace.recover(null, async () => 1), 1);
  assert.equal(await tracer.wrap(async () => null)(), null);
  trace.at([], 1);
  trace.find([], () => true);
  trace.mapGet(new Map(), 1);
  trace.read(null, 'x');
  trace.finish();
  for (let i = 0; i < 100; i++) tracer.start('many').capture(null, `n${i}`);
  assert.equal(tracer.report().traces.length, 3);
  assert.ok(tracer.stats().droppedEvents > 90);
  tracer.clear();
  assert.equal(tracer.report().events.length, 0);
  tracer.dispose();

  const { monitor } = await get('wisen-nulltrace/proxy');
  const { printReport, formatStats } = await get('wisen-nulltrace/console');
  const { createNodeNullTracer } = await get('wisen-nulltrace/node');
  const { scanNullish, explainError, formatMarkdown, groupEvents, assertNoNullishIssues } =
    await get('wisen-nulltrace/tools');
  const node = createNodeNullTracer();
  await node.run('request', async (current) => {
    await null;
    assert.equal(node.current(), current);
    monitor(node, { a: null }, { label: 'user' }).a;
  });
  assert.equal(node.report().events[0].label, 'user.a');
  const lines = [];
  const out = { group() {}, groupEnd() {}, log: (text) => lines.push(text) };
  printReport(node, { console: out });
  assert.match(lines[0], /user\.a/);
  assert.match(formatStats(node.stats()), /Null events: 1/);
  assert.equal(scanNullish({ a: null }).nullish[0].path, 'a');
  assert.deepEqual(groupEvents(node, 'trace'), { request: 1 });
  assert.match(formatMarkdown(node.report()), /^# Null trace report/);
  assertNoNullishIssues(node);
  try {
    null.x;
  } catch (error) {
    // Also shows that the message of this runtime is understood.
    assert.equal(explainError(error, node).candidates.length, 1);
  }
  console.log(`${format}: ok`);
}

// A context without any Node.js or browser globals, only the language itself.
const { build } = await import('esbuild').catch(() => ({}));
if (build) {
  const bundle = await build({
    stdin: {
      contents: `export * from './dist/index.js'; export * from './dist/proxy.js'; export * from './dist/tools.js'`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: 'iife',
    globalName: 'lib',
    platform: 'browser',
    write: false,
    logLevel: 'error',
  });
  const text = runInNewContext(
    `${bundle.outputFiles[0].text}; const t = lib.createNullTracer({ captureStack: true }); t.capture(null, 'x'); t.explain()`,
  );
  assert.match(text, /Origin: x/);
  console.log('Browser bundle: ok');
}
