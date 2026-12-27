# Changelog

## 0.1.0 - 2026-12-27

First release.

- `createNullTracer`: captures, traces, tracked values, wrapped functions, reads of properties, paths, arrays and Maps, asynchronous operations, expectations, fallbacks and expected values.
- Reports with root causes, confidence, status and incomplete chains. Text formats: detailed, compact, tree and JSON.
- Limited storage, redaction, optional stacks, statistics.
- `wisen-nulltrace/proxy`: monitored objects.
- `wisen-nulltrace/node`: finds the current trace with AsyncLocalStorage.
- `wisen-nulltrace/console`: console groups, tables and an event reporter.
- `wisen-nulltrace/tools`: scan data for empty fields, explain a TypeError, group events, Markdown reports, and an assertion for tests.
