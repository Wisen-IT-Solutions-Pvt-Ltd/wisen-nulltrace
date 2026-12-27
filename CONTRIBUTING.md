# Contributing

Bug reports and pull requests are welcome. For a new option or function, please open an issue first: the library should stay small.

## Setup

You need Node.js 22.18 or later for development. The published files run on Node.js 18 and later.

```bash
npm ci
npm run build
npm run validate
```

`npm run validate` runs everything that CI checks: formatting, lint, types, tests with coverage, build, smoke test, bundle size and package contents. The single steps are scripts in `package.json`.

## Where things are

| File                                                | Task                                                 |
| --------------------------------------------------- | ---------------------------------------------------- |
| `src/types.ts`                                      | All public types, with their documentation           |
| `src/tracer.ts`                                     | Tracer, traces, tracked values, links, event storage |
| `src/report.ts`                                     | Follows links, finds root causes, builds reports     |
| `src/format.ts`                                     | Reports as text                                      |
| `src/error.ts`                                      | `NullTraceError` and `assertNonNullish`              |
| `src/utils.ts`                                      | Nullish checks, redaction, safe text, stack lines    |
| `src/proxy.ts`, `node.ts`, `console.ts`, `tools.ts` | Separate entry points                                |

## Rules

- No runtime dependencies, and no changes to global objects.
- Transparent functions return the original value. A diagnostic problem must never break the application.
- Never present a guess as a fact. If a link is not certain, it is `inferred` or `unknown`.
- Never store values of the application.
- Every bug fix comes with a test.
- The core has to stay under 8 KB (8192 bytes, minified and gzipped); `scripts/size.mjs` checks this. New features usually belong in a separate entry point.
- `tsup.config.ts` shortens some internal names. Do not use one of them in `src/types.ts`.
