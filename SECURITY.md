# Security policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.1.x   | Yes       |

## Reporting a vulnerability

Please report security issues privately to [info@wisenitsolutions.com](mailto:info@wisenitsolutions.com), not in a public issue. Include the version and, if possible, a small example without personal data. We aim to acknowledge reports within five working days.

## What the library does and does not do

- It contains no network, storage or telemetry code, and no `eval()` or `new Function()`. It prints nothing unless you use `wisen-nulltrace/console`.
- It never changes your objects, and it does not replace or patch global functions.
- It stores no values, arguments, Map keys, array contents or exception messages. Labels, property names and metadata are what you pass in.
- `read` and `readPath` do not call getters unless you set `accessors: 'invoke'`. Metadata getters are never called.
- Metadata is copied, limited in size and redacted by key before it is stored. Reports, callbacks and errors all use this copy.
- Stored events and traces are limited.
- Control and text-direction characters are escaped in all text. `formatMarkdown` also escapes HTML, Markdown and links.

## What you need to know

- **Redaction works by key.** Values of keys such as `password`, `token` or `apiKey` are replaced. A secret inside a label, a message, a property name or another metadata value is not recognized. Use `redactText` for these.
- **`includeArguments` is off by default.** Arguments have no name, so `login('user', 'secret')` cannot be redacted by key.
- **Stacks contain function and file names.** `rawStack` also stores full paths.
- **Proxies run their own code.** Reading a property of a Proxy runs its traps, also without `accessors: 'invoke'`.
- **Monitored objects behave normally**, so reading a property through `monitor()` does run its getter.
