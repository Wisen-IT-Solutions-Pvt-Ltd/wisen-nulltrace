# wisen-nulltrace

**Finds out where a `null` or `undefined` comes from.** An error message shows where your code failed. This library shows where the value was created in the code you instrument, which steps it went through, and whether a fallback handled it.

```ts
import { createNullTracer } from 'wisen-nulltrace';

const tracer = createNullTracer();
const trace = tracer.start('loadUserProfile');

const user = trace.track(getUser(101), 'getUser');
user.read('profile').read('email').expect('sendEmail');
user.read('name').fallback('Guest', 'default name');

console.log(trace.explain('tree'));
```

```text
loadUserProfile
└── getUser
    └── undefined
        ├── profile
        │   └── undefined
        │       └── email
        │           └── undefined
        │               └── sendEmail
        │                   └── EXPECTATION FAILED
        └── name
            └── undefined
                └── fallback: default name
                    └── RECOVERED
```

- No runtime dependencies. The core is under 8 KB (minified and gzipped).
- TypeScript types, ESM and CommonJS. Runs in browsers, Node.js, Bun and Deno.
- Changes no global objects and sends nothing anywhere.

## Contents

[What it can and cannot see](#what-it-can-and-cannot-see) · [Installation](#installation) · [Quick start](#quick-start) · [How values are linked](#how-values-are-linked) · [Functions](#functions) · [Properties](#properties) · [Arrays and Maps](#arrays-and-maps) · [Async](#asynchronous-code) · [Expectations](#expectations) · [Fallbacks](#fallbacks-and-expected-values) · [Reports](#reports) · [Monitored objects](#monitored-objects) · [Node.js](#nodejs-one-trace-per-request) · [Console](#console) · [Tools](#tools) · [API](#api) · [Options](#options) · [Frameworks](#frameworks) · [Production](#production) · [Privacy](#privacy) · [Memory](#memory) · [Size and speed](#size-and-speed) · [Alternatives](#alternatives) · [Limitations](#known-limitations)

## What it can and cannot see

`null` and `undefined` are primitive values. They have no identity and cannot carry information, so two `undefined` values are the same thing to JavaScript. The language also has no hook that runs when such a value is created. **No library can trace every nullish value of a program automatically**, and this one does not try.

It sees what you route through it: a captured value, a wrapped function, a read with `trace.read`, a monitored object. Everything else is unknown to it, and reports say `unknown` instead of naming a likely culprit.

This makes nullish bugs easier in three ways:

- **Missing is not the same as `undefined`.** Reports tell a missing property from an existing one that holds `undefined`, and an array hole from an index out of bounds.
- **The cause is often far away.** `user.profile.email` fails in one file because a query in another file found nothing.
- **Not every `null` is a bug.** Values that you expect or replace are reported separately from real problems.

## Installation

```bash
npm install wisen-nulltrace
pnpm add wisen-nulltrace
yarn add wisen-nulltrace
bun add wisen-nulltrace
```

## Quick start

Capture one value:

```ts
const tracer = createNullTracer();
const user = tracer.capture(getUser(101), 'getUser'); // Returns the value unchanged.
console.log(tracer.explain());
```

```text
NULLISH VALUE DETECTED

Trace ID: nt-001
Value: undefined
Origin: getUser
Source: explicit capture
Reason: Returned undefined
Category: undefined

Status: unresolved
```

Follow ordinary values through several steps:

```ts
const trace = tracer.start('loadUserProfile');
const user = trace.capture(getUser(101), 'getUser');
const profile = trace.read(user, 'profile');
const email = trace.read(profile, 'email');
trace.expect(email, 'sendEmail');
console.log(trace.explain());
```

```text
NULL TRACE REPORT

Trace: loadUserProfile
Root cause: getUser returned undefined
Links: inferred, the only recorded origin in this trace (not proven)

Propagation:
  1. getUser
     Returned undefined

  2. profile
     Property access received undefined

  3. email
     Property access received undefined

  4. sendEmail
     Expected a non-nullish value

Final status: unexpected nullish value
```

## How values are linked

Every event says how it is connected to earlier events (`provenance`), and every root cause says how sure the whole chain is (`confidence`).

| Level      | Meaning                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------- |
| `observed` | The value was seen here. Nothing else is connected to it.                                                           |
| `linked`   | Your code made the connection: a tracked value, the `from` option, or one `readPath` call.                          |
| `inferred` | An ordinary value was used, and the trace had recorded exactly one possible origin for it. Likely, but not a proof. |
| `unknown`  | The value came from code without instrumentation, there were several possible origins, or old events were removed.  |

An inferred link can be wrong: if your code creates another `undefined` without telling the trace, the library cannot notice. There are three ways to avoid this:

```ts
// 1. Tracked values
const user = trace.track(getUser(), 'getUser');
sendEmail(user.read('email').value);

// 2. The `from` option
const user = trace.capture(getUser(), 'getUser');
const origin = trace.lastEventId;
trace.expect(user, { label: 'needs user', from: origin });

// 3. No guesses at all
const tracer = createNullTracer({ linking: 'explicit' });
```

Record each value once: if a wrapped function returns `undefined` and you also `capture` its result in the same trace, there are two possible origins. Use one short trace per operation, such as one request. With several unrelated values in one trace, links between ordinary values become `unknown`.

### Tracked values

`trace.track(value, label)` returns an object with `value`, `traceId`, `eventId`, and the methods `read`, `map`, `expect` and `fallback`. **It is an object, so it is always truthy, even if it holds `undefined`.** Use `.value` where you need the real value.

```ts
const total = trace.track(cart, 'cart').read('total');
const text = total.map((value) => value?.toFixed(2), 'format');

// Several origins
const contact = trace.combine([email, phone], (e, p) => e ?? p, 'contact');
```

`map` and `combine` always call your function, also with nullish values. If it throws because of one, the trace records that before the exception continues.

## Functions

```ts
const getUser = tracer.wrap(function getUser(id: number) {
  return users.find((user) => user.id === id);
});
const findCache = tracer.wrap(readCache, { label: 'cache', allow: 'undefined' });
```

- Arguments, `this`, results and exceptions are unchanged. Synchronous functions stay synchronous.
- The wrapped function is a Proxy: name, length, own properties, `new`, overloads and generics still work. It is not `===` to the original, and calls with `new` are not recorded.
- A function without a `return` returns `undefined`, and this is recorded. Set `allow: 'undefined'`, or do not wrap it.
- If a function returns a native Promise, you get a new Promise that settles the same way, a little later. An unhandled rejection is still reported. Other objects with a `then` method, such as query builders, are returned as they are and not observed.
- Generators return an iterator. Their single values are not observed.

Events go to the default trace of the tracer. Use the `trace` option, or [the Node.js entry point](#nodejs-one-trace-per-request), to choose another one.

## Properties

```ts
const email = trace.read(user, 'email');
const city = trace.readPath(response, ['data', 'user', 'address', 'city']);
```

Both behave like `user?.email`: a nullish object gives `undefined` and does not throw. `readPath` records the first nullish step.

| Category            | Meaning                                                  |
| ------------------- | -------------------------------------------------------- |
| `missing_property`  | The property does not exist, also not on the prototype   |
| `undefined`, `null` | The property exists and holds this value                 |
| `nullish_receiver`  | The object itself was nullish                            |
| `accessor_skipped`  | The property has a getter, which was not called          |
| `function_return`   | A getter was called and returned a nullish value         |
| `error`             | A getter threw. The exception reaches your code as usual |

> **Getters are not called by default.** `trace.read(map, 'size')` gives `undefined` and an `accessor_skipped` event, although `map.size` is a number. Set `accessors: 'invoke'` to read exactly like JavaScript. You also need it for objects that are Proxies with a `get` trap, such as reactive state in Vue.

`inherited: false` looks only at own properties.

## Arrays and Maps

```ts
trace.at(items, -1); // Like items.at(-1)
trace.find(users, (user) => user.id === 999, 'user 999'); // Like users.find()
trace.mapGet(usersById, id, 'usersById'); // Like usersById.get(id)
```

Reports distinguish `missing_array_element`, `array_hole`, `no_match`, `missing_map_entry`, and elements or entries that exist and hold `null` or `undefined`. The key of a Map is not recorded.

## Asynchronous code

```ts
const user = await trace.runAsync('fetchUser', () => fetchUser(101));
```

A Promise that resolves with a nullish value is an `async_return`. A rejection is a separate `rejected` event, and your code gets the same error. Both contain the duration.

Every trace is an object of its own and there is no global "current trace", so parallel operations cannot mix their events. If two parallel operations of the _same_ trace both give `undefined`, later links between ordinary values are `unknown`.

## Expectations

```ts
trace.expect(user.email, 'sendEmail'); // Records a problem and returns the value.
```

With `expectationMode: 'throw'`, it throws a `NullTraceError` that has the `traceId`, the `eventId` and the full `report`. Because the default only reports, the TypeScript type stays nullable.

`assertNonNullish` always throws, also if tracing is disabled, and narrows the type. With a trace, the message names the origin:

```ts
import { assertNonNullish } from 'wisen-nulltrace';

assertNonNullish(user, 'User is required', trace);
// NullTraceError: User is required: expected a non-nullish value, received undefined
// (origin: getUser, inferred)
user.name; // TypeScript knows that user exists.
```

## Fallbacks and expected values

```ts
const name = trace.fallback(user.name, 'Guest', 'default name'); // Like ??
const config = trace.recover(cachedConfig, () => loadDefaultConfig()); // Only called if needed
trace.allowNullish(user.middleName, 'middleName'); // This is fine.
```

`0`, `''`, `false` and `NaN` are never replaced. A fallback that is nullish itself does not count as a recovery, and one that throws is recorded as an `error`.

## Reports

`trace.report()` and `tracer.report()` return a frozen snapshot:

```ts
const { status, rootCauses, events, incomplete } = trace.report();
```

```json
{
  "eventId": "nt-001:1",
  "traceId": "nt-001",
  "kind": "function_return",
  "label": "getUser",
  "valueKind": "undefined",
  "confidence": "linked",
  "status": "unexpected",
  "affectedExpectations": 3,
  "failedExpectationIds": ["nt-001:4", "nt-001:6", "nt-001:7"],
  "recoveries": 0,
  "incomplete": false
}
```

| Status       | Meaning                                                                 |
| ------------ | ----------------------------------------------------------------------- |
| `unexpected` | At least one expectation failed                                         |
| `unresolved` | Nullish, and neither expected nor replaced. Not necessarily a problem   |
| `recovered`  | Replaced by a fallback. With explicit links, this includes every branch |
| `expected`   | Recorded with `allowNullish` or `allow`                                 |
| `clean`      | Nothing nullish was recorded                                            |

A report with several root causes has the most serious status of them.

`explain(format)` writes the same information as text: `detailed` (default), `compact` (one line per root cause), `tree` or `json`. `formatReport(report, format)` does it for a stored report, and [`formatMarkdown`](#tools) writes Markdown.

`tracer.stats()` returns counters since the start or the last `clear()`. Each event has one category, so nothing is counted twice there: `nullEvents` and `undefinedEvents` do not include failed expectations and recoveries. `rootCauses` is different: it counts origins among the events that are still stored.

## Monitored objects

```ts
import { monitor } from 'wisen-nulltrace/proxy';

const user = monitor(tracer, data.user, { label: 'user', deep: true });
user.email = undefined; // Recorded
user.email; // Recorded, and linked to the assignment above
delete user.name; // Recorded
```

This is useful to find out _who_ sets a property to `undefined`. Combine it with `captureStack: true`.

- Only access through the returned Proxy is seen. The original object stays free of tracing data, and `monitored !== original`.
- Reading the same nested object twice gives the same Proxy. Circular data works.
- `deep` includes plain objects and arrays. Class instances, Maps, Sets, Dates and binary data inside are returned as they are; `monitor` rejects Map, Set, Date, Promise, RegExp and binary data as the main object.
- Getters run as usual, with the original object as `this`. Methods get the Proxy as `this`, so methods that use private `#fields` fail.
- Nested objects of frozen objects are not monitored, because JavaScript does not allow a Proxy to replace them.
- `array.includes(originalObject)` is false in a deep monitored array, because its elements are Proxies.
- An object that appears in two places has the name of the place that was read first.

It cannot see local variables: no Proxy can.

## Node.js: one trace per request

```ts
import { createNodeNullTracer } from 'wisen-nulltrace/node';

const tracer = createNodeNullTracer();
const findUser = tracer.wrap(async function findUser(id: string) {
  return db.users.get(id);
});

await tracer.run('GET /users/7', async (trace) => {
  const user = await findUser('7'); // Recorded in this trace
  trace.expect(user, 'user of the request');
});
```

It uses `AsyncLocalStorage`, so wrapped functions and `tracer.capture` find the right trace also after `await`. It works in Node.js, Bun and Deno. The core does not depend on it: for other environments, pass your own `resolveTrace`.

## Console

```ts
import { consoleReporter, formatStats, printReport } from 'wisen-nulltrace/console';

const tracer = createNullTracer({ onEvent: consoleReporter() }); // Warns about failed expectations
printReport(tracer, { collapsed: true, format: 'table', minStatus: 'unresolved' });
console.log(formatStats(tracer.stats()));
```

Nothing is printed unless you call these functions.

## Tools

```ts
import {
  assertNoNullishIssues,
  explainError,
  formatMarkdown,
  groupEvents,
  scanNullish,
} from 'wisen-nulltrace/tools';
```

**`scanNullish(data, { required })`** lists the empty fields of plain data such as an API response, without any instrumentation:

```ts
const { nullish, missing } = scanNullish(response, {
  required: ['users.*.email'],
});
// nullish: [{ path: 'users.0.phone', kind: 'null', … }]
// missing: [{ path: 'users.3.email', kind: 'missing', … }]
```

**`explainError(error, tracer)`** reads errors such as `Cannot read properties of undefined (reading 'email')` in the wording of Chrome, Node.js, Firefox and Safari, and lists the recorded events that produced this value. These are candidates, not proven causes.

**`assertNoNullishIssues(tracer)`** throws an error with the full report if an expectation failed. Use it at the end of a test. With `{ allowUnresolved: false }`, values that nobody expected or replaced are problems too.

**`groupEvents(tracer, by)`** counts the stored events by `trace`, `label`, `path`, `category`, `value` or `status`.

**`formatMarkdown(report)`** writes a report for an issue or a pull request, with all recorded text escaped.

## API

| Function                                        | Task                                                    |
| ----------------------------------------------- | ------------------------------------------------------- |
| `createNullTracer(options?)`                    | Creates an independent tracer                           |
| `isNullish(value)`                              | True only for `null` and `undefined`                    |
| `assertNonNullish(value, message?, trace?)`     | Throws and narrows the type                             |
| `formatReport(report, format?)`                 | Writes a report as text                                 |
| `NullTraceError`                                | `traceId`, `eventId`, `report`                          |
| **Tracer**                                      |                                                         |
| `capture(value, label?)`                        | Records a nullish value, returns it unchanged           |
| `start(name, { parent }?)`                      | Starts a trace                                          |
| `current()`                                     | The trace that `capture` and wrapped functions use      |
| `wrap(fn, options?)`                            | Records nullish results of a function                   |
| `report()`, `explain(format?)`, `stats()`       | Results of all stored traces                            |
| `enable()`, `disable()`, `clear()`, `dispose()` | `dispose` clears and disables for good                  |
| **Trace**                                       |                                                         |
| `capture`, `track`, `combine`                   | Record values                                           |
| `read`, `readPath`, `at`, `find`, `mapGet`      | Read and record why a result is nullish                 |
| `expect`, `allowNullish`, `fallback`, `recover` | Say what should happen with a nullish value             |
| `runAsync(label, operation)`                    | Records the result of an asynchronous operation         |
| `record(event)`                                 | Adds an event of your own, for integrations             |
| `report()`, `explain(format?)`, `finish()`      | Operations that still run can add events after `finish` |

Instead of a label, you can pass an object: `{ label, operation, source, message, from, metadata }`. All types are exported and documented in your editor.

## Options

| Option                                                          | Default         | Meaning                                                             |
| --------------------------------------------------------------- | --------------- | ------------------------------------------------------------------- |
| `enabled`                                                       | `true`          |                                                                     |
| `linking`                                                       | `'infer'`       | `'explicit'` never links ordinary values by itself                  |
| `expectationMode`                                               | `'report'`      | `'throw'` makes `expect` throw                                      |
| `captureStack`                                                  | `false`         | Store where a value was observed                                    |
| `stackLimit`                                                    | `8`             | Lines per stack                                                     |
| `rawStack`                                                      | `false`         | Keep the original stack text with full paths                        |
| `maxEvents`                                                     | `1000`          |                                                                     |
| `maxTraces`                                                     | `100`           | Finished traces are removed first                                   |
| `maxEventsPerTrace`                                             | `maxEvents`     |                                                                     |
| `overflowPolicy`                                                | `'drop_oldest'` | Or `'drop_newest'`                                                  |
| `maxMetadataSize`                                               | `2000`          | Approximate characters per event                                    |
| `trackNull`, `trackUndefined`, `trackExpected`, `trackRecovery` | `true`          | What to store                                                       |
| `includeTimestamps`                                             | `true`          |                                                                     |
| `includeArguments`                                              | `false`         | Store a limited copy of the arguments of wrapped functions          |
| `redactPaths`                                                   | `[]`            | More metadata keys (`'iban'`) or full paths (`'user.name'`)         |
| `redactText`                                                    |                 | `(text) => text`, for all labels, names, messages and metadata text |
| `ignoreLabels`, `ignorePaths`                                   | `[]`            | Exact labels, and property paths such as `'user.middleName'`        |
| `filter`                                                        |                 | Return `false` to not store an event                                |
| `onEvent`                                                       |                 | Called for every stored event                                       |
| `resolveTrace`                                                  |                 | Finds the current trace                                             |
| `idPrefix`                                                      | `'nt'`          | Choose another one if you combine events of several tracers         |

Invalid numbers and modes throw a `TypeError`. Exceptions of your callbacks are counted in `stats().callbackErrors` and never reach the application. The engine limits stacks as well (`Error.stackTraceLimit`, usually 10 lines including those of this library).

## Frameworks

The library has no framework code. These are sketches of where it fits; they are not part of the automated tests.

**React**: one tracer per app, one trace per load.

```tsx
const [user, setUser] = useState<User | null>(null);
useEffect(() => {
  const trace = tracer.start('UserPage');
  void trace
    .runAsync('fetchUser', () => fetchUser(id))
    .then((loaded) => setUser(trace.expect(loaded, 'UserPage needs user') ?? null))
    .finally(() => trace.finish());
}, [id]);
```

**Angular**: provide the tracer with an `InjectionToken`.

```ts
export const NULL_TRACER = new InjectionToken('tracer', { factory: () => createNullTracer() });

@Injectable({ providedIn: 'root' })
export class UserService {
  private readonly tracer = inject(NULL_TRACER);
  readonly find = this.tracer.wrap((id: number) => this.cache.get(id), 'UserService.find');
  private readonly cache = new Map<number, User>();
}
```

**Vue**: reactive objects are Proxies, so read them with `accessors: 'invoke'`.

```ts
const email = computed(() => trace.read(props.user, 'email', { accessors: 'invoke' }));
```

**Express**

```ts
app.get('/users/:id', (req, res, next) => {
  tracer
    .run(`GET ${req.path}`, async (trace) => {
      const user = await findUser(req.params.id);
      if (trace.expect(user, 'user of the request')) res.json(user);
      else res.sendStatus(404);
    })
    .catch(next);
});
```

**Fastify**

```ts
fastify.get('/users/:id', (request) =>
  tracer.run(request.url, (trace) =>
    trace.runAsync('loadUser', () => db.loadUser(request.params.id)),
  ),
);
```

Programs that run are in [examples](https://github.com/Wisen-IT-Solutions-Pvt-Ltd/wisen-nulltrace/tree/main/examples): a quick start, a Node.js server and an API response.

## Production

```ts
const tracer = createNullTracer({ enabled: process.env.NODE_ENV !== 'production' });
```

While disabled, no events, stacks or callbacks are created. Values, reads, fallbacks and wrapped functions work the same, and wrapped functions return the original Promise. `assertNonNullish` still throws, and so does `expect` with `expectationMode: 'throw'`. The remaining cost is small but not zero, see [Size and speed](#size-and-speed). You can call `enable()` and `disable()` at any time.

## Privacy

- Values, arguments, Map keys and exception messages are not stored. Arguments can be enabled with `includeArguments`.
- Metadata is copied, limited and redacted before it is stored, so reports, errors, callbacks and JSON never see the original. Keys that contain `password`, `passphrase`, `secret`, `token`, `authorization`, `apiKey`, `privateKey`, `creditCard` or `cookie` are always redacted, in any spelling such as `api_key`.
- **Labels, messages, property names and stacks can contain private data**, for example if you use an e-mail address as a label. Remove it with `redactText`.

More in [SECURITY.md](https://github.com/Wisen-IT-Solutions-Pvt-Ltd/wisen-nulltrace/blob/main/SECURITY.md).

## Memory

A tracer keeps at most `maxEvents` events and `maxTraces` traces, and no references to your objects. If an event is removed that a chain needs, the chain is marked as `incomplete` and its origin becomes `unknown`. `stats().droppedEvents` counts removed events. There are no timers.

A monitored object keeps its own small list of nullish properties, which disappears together with the object. A tracked value holds the real value for as long as you keep it.

## Compatibility

ES2020. The built files are tested with Node.js 18, 20, 22 and 24, Bun and Deno, and in a context without any browser or Node.js functions. Current versions of Chrome, Edge, Firefox and Safari support everything that is used, but there are no automated tests in real browsers yet.

## Size and speed

Minified and gzipped with esbuild:

| Import                 |   Size |
| ---------------------- | -----: |
| Everything of the core | 8129 B |
| Only `isNullish`       |   61 B |
| Core and `/proxy`      | 8856 B |
| Core and `/console`    | 8480 B |
| Core and `/tools`      | 9563 B |

Time per operation, one run on Node.js 24.18 and an Intel Core i7-10870H laptop. Your numbers will differ; run `npm run benchmark`.

| Operation                               | Plain JavaScript | Value is fine | Nullish, recorded | Nullish, disabled |
| --------------------------------------- | ---------------: | ------------: | ----------------: | ----------------: |
| Check or `capture`                      |             2 ns |         15 ns |            1.4 µs |             11 ns |
| `capture` with stack                    |                  |               |             40 µs |                   |
| Function call, wrapped                  |             6 ns |        137 ns |            1.8 µs |             40 ns |
| `await` of an async function, wrapped   |            57 ns |        253 ns |                   |                   |
| Property, `trace.read`                  |             6 ns |         81 ns |            2.1 µs |            158 ns |
| Two nested properties, monitored object |                  |        367 ns |            3.1 µs |                   |

A report of 1,000 linked events takes 0.6 ms, one of 10,000 events 6.8 ms. After one million events in 200,000 traces with default limits, memory use was the same as after ten thousand.

This is fast enough for requests, services and user interfaces. Do not wrap functions that run millions of times per second.

## Alternatives

| Approach                            | Good at                                              | Does not show                                          |
| ----------------------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| TypeScript `strictNullChecks`       | Finds problems before the program runs. Use it first | Wrong data from APIs, `any`, wrong type assertions     |
| Schema validation (Zod, Valibot, …) | Rejects bad data at the border of the program        | What happens to optional values afterwards             |
| Error tracking and stack traces     | Shows where the program failed                       | Where the value came from                              |
| Debugger, `console.log`             | One problem that you can repeat                      | Problems that happen rarely or only with many requests |
| `?.` and `??`                       | Handle nullish values                                | That something was missing at all                      |
| OpenTelemetry                       | Time and flow of requests between services           | Single values                                          |
| **wisen-nulltrace**                 | Origin, path and handling of nullish values          | Everything that is not instrumented                    |

## Known limitations

- Only instrumented code is seen, and links between ordinary values are inferred, see [above](#how-values-are-linked).
- With ordinary values, all later steps are attached to the origin and not to each other, because their order is not known. Tracked values show the exact tree.
- Stacks show where a value was observed. For `capture`, this can be after it was created.
- In a bundled application, stack lines of this library may be visible, and file names are those of the bundle unless source maps are applied.
- `trace.report()` contains one trace. If you use `from` with an event of another trace, `tracer.report()` shows the complete chain.
- `monitor` links a read to the last assignment that it saw. It does not notice changes to the original object in between.
- Automatic instrumentation by a compiler plugin does not exist. It is an idea for a later version.

## Contributing

See [CONTRIBUTING.md](https://github.com/Wisen-IT-Solutions-Pvt-Ltd/wisen-nulltrace/blob/main/CONTRIBUTING.md) and the [changelog](https://github.com/Wisen-IT-Solutions-Pvt-Ltd/wisen-nulltrace/blob/main/CHANGELOG.md).

## Learn more

Wisen IT Solutions teaches the language features behind this library, from property descriptors and Proxies to Promises, in its <a href="https://www.javascripttrainingcourses.com/javascript-training/" title="Javascript Online Training">Javascript Online Training</a> and its <a href="https://www.javascripttrainingcourses.com/javascript-course/" title="Javascript Online Course">Javascript Online Course</a>. More courses are on the <a href="https://www.javascripttrainingcourses.com/" title="JavaScript Training Courses by Wisen IT Solutions">Wisen IT Solutions home page</a>.

## Support

For bug reports or feature requests, open an issue on [GitHub](https://github.com/Wisen-IT-Solutions-Pvt-Ltd/wisen-nulltrace/issues). Report security issues privately to [info@wisenitsolutions.com](mailto:info@wisenitsolutions.com). Please include the version and a small example, without personal data.

## Authors and license

Kannan Wisen (Kannan Subash) and Gym Prathap, [Wisen IT Solutions](https://www.javascripttrainingcourses.com/ 'Wisen IT Solutions'), Chennai, India.

[MIT](https://github.com/Wisen-IT-Solutions-Pvt-Ltd/wisen-nulltrace/blob/main/LICENSE)
