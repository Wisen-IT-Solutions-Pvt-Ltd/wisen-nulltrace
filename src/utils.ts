/** True only for `null` and `undefined`, not for other falsy values. */
export const isNullish = (value: unknown): value is null | undefined =>
  value === null || value === undefined;

export const kindOf = (value: null | undefined): 'null' | 'undefined' =>
  value === null ? 'null' : 'undefined';

export const MAX_TEXT = 200;

/** Makes text safe to print: no control or text-direction characters, and a limited length. */
export function cleanText(text: string, max = MAX_TEXT): string {
  return (text.length > max ? `${text.slice(0, max)}…` : text).replace(
    /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

const SENSITIVE =
  /password|passwd|passphrase|secret|token|authorization|apikey|privatekey|creditcard|cookie/;
const normalize = (key: string) => key.toLowerCase().replace(/[\s_-]/g, '');

export type Redactor = (path: readonly string[]) => boolean;

export function createRedactor(extra: readonly string[]): Redactor {
  const custom = new Set(extra.map(normalize));
  return (path) => {
    const key = normalize(path[path.length - 1] as string);
    return SENSITIVE.test(key) || custom.has(key) || custom.has(normalize(path.join('.')));
  };
}

/**
 * Copies metadata into plain, frozen data. Never runs getters, and copies only plain objects and
 * arrays.
 */
export function sanitize(
  root: unknown,
  redact: Redactor,
  text: (value: string, max: number) => string,
  budget: number,
): unknown {
  const parents: object[] = [];
  const path: string[] = [];

  const visit = (value: unknown): unknown => {
    if (budget <= 0) return '[Truncated]';
    budget -= 4;
    if (typeof value === 'string') {
      const copy = text(value, budget);
      budget -= copy.length;
      return copy;
    }
    if (typeof value === 'function') return '[Function]';
    if (typeof value === 'symbol' || typeof value === 'bigint') return text(String(value), 100);
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
    if (typeof value !== 'object' || value === null) return value;
    if (parents.includes(value)) return '[Circular]';
    if (parents.length > 8) return '[Truncated]';
    try {
      const isArray = Array.isArray(value);
      const prototype: unknown = Object.getPrototypeOf(value);
      if (value instanceof Date) {
        const time = Date.prototype.getTime.call(value);
        return Number.isNaN(time) ? 'Invalid Date' : new Date(time).toISOString();
      }
      if (!isArray && prototype !== null && Object.getPrototypeOf(prototype) !== null) {
        return '[Object]';
      }
      parents.push(value);
      const entries: [string, unknown][] = [];
      for (const key of Object.keys(value)) {
        if (budget <= 0) {
          entries.push(['…', '[Truncated]']);
          break;
        }
        budget -= key.length;
        path.push(key);
        const property = Object.getOwnPropertyDescriptor(value, key);
        entries.push([
          text(key, MAX_TEXT),
          redact(path)
            ? '[REDACTED]'
            : property && 'value' in property
              ? visit(property.value)
              : '[Accessor]',
        ]);
        path.pop();
      }
      parents.pop();
      // Object.fromEntries() creates own properties, so a key "__proto__" does no harm.
      return Object.freeze(
        isArray ? entries.map((entry) => entry[1]) : Object.fromEntries(entries),
      );
    } catch {
      return '[Unreadable]'; // A Proxy that throws.
    }
  };
  return visit(root);
}

// "at fn (file:1:2)", "at file:1:2" (V8) and "fn@file:1:2" (Firefox, Safari).
const FRAME = /^\s*(?:at (?:(.*?) \()?|(.*?)@)(.*?):(\d+)(?::\d+)?\)?$/;
const INTERNAL = /wisen-nulltrace(?:[\\/](?:dist|src)[\\/]|[\w.-]*\.m?js)|^node:/;

/** Returns readable stack lines such as `getUser (user-service.ts:42)`. */
export function parseStack(stack: string | undefined, limit: number): string | undefined {
  const lines: string[] = [];
  for (const line of (stack ?? '').split('\n')) {
    const match = FRAME.exec(line.slice(0, 1000));
    if (!match || INTERNAL.test(match[3] as string)) continue;
    const file = (match[3] as string).replace(/[?#].*$/, '').replace(/^.*[\\/]/, '');
    lines.push(cleanText(`${match[1] || match[2] || '<anonymous>'} (${file}:${match[4]})`));
    if (lines.length === limit) break;
  }
  return lines.length ? lines.join('\n') : undefined;
}

export const formatPath = (path: readonly PropertyKey[]): string => path.map(String).join('.');

declare const performance: { now(): number } | undefined; // Not in every runtime.

/** Reads the monotonic clock if there is one. */
export const now = (): number =>
  typeof performance === 'undefined' ? Date.now() : performance.now();
