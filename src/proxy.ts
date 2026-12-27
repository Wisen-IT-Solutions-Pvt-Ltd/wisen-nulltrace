import type { EventInput, NullTracer, TraceContext } from './types.js';
import { isNullish, kindOf } from './utils.js';

export interface MonitorOptions {
  /** The name of the object in reports, e.g. `user`. */
  label?: string;
  /** Also monitor plain objects and arrays inside the object. Default: false. */
  deep?: boolean;
  /** Record reads of nullish and missing properties. Default: true. */
  reads?: boolean;
  /** Record assignments of nullish values and deleted properties. Default: true. */
  writes?: boolean;
  /**
   * Missing properties that are not recorded. Default: `then`, `toJSON` and `constructor`, which
   * `await`, `JSON.stringify` and logging look for. Symbols are never recorded if missing.
   */
  ignoreKeys?: readonly string[];
}

const hasSlots = (value: object): boolean =>
  ArrayBuffer.isView(value) ||
  [Map, Set, WeakMap, WeakSet, Date, RegExp, Promise, ArrayBuffer].some(
    (type) => value instanceof type,
  );

function isPlain(value: object): boolean {
  if (Array.isArray(value)) return true;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/**
 * Returns a Proxy that records nullish reads and writes of properties. Changes go to the original
 * object. Code that uses the original object directly is not seen.
 */
export function monitor<T extends object>(
  tracer: NullTracer | TraceContext,
  target: T,
  options: MonitorOptions = {},
): T {
  if ((typeof target !== 'object' && typeof target !== 'function') || target === null) {
    throw new TypeError('wisen-nulltrace: monitor() needs an object');
  }
  if (hasSlots(target)) {
    throw new TypeError(
      'wisen-nulltrace: monitor() does not support Map, Set, Date, Promise, RegExp or binary data',
    );
  }
  const { label = 'object', deep = false, reads = true, writes = true } = options;
  const ignored = new Set<PropertyKey>(options.ignoreKeys ?? ['then', 'toJSON', 'constructor']);
  const proxies = new WeakMap<object, object>();
  const originals = new WeakMap<object, object>();
  /** The event that made a property nullish. */
  const writers = new WeakMap<object, Map<PropertyKey, string>>();

  const unwrap = (value: unknown): unknown =>
    typeof value === 'object' && value !== null ? (originals.get(value) ?? value) : value;

  const wrap = (object: object, path: string): object => {
    const existing = proxies.get(object);
    if (existing) return existing;
    if (originals.has(object)) return object;

    const nameOf = (key: PropertyKey) => `${path}.${String(key)}`;
    const record = (key: PropertyKey, event: Omit<EventInput, 'label' | 'propertyPath'>) =>
      ('current' in tracer ? tracer.current() : tracer).record({
        ...event,
        label: nameOf(key),
        propertyPath: [key],
      });
    const remember = (key: PropertyKey, id: string | undefined) => {
      const keys = writers.get(object) ?? new Map<PropertyKey, string>();
      if (id === undefined) keys.delete(key);
      else writers.set(object, keys.set(key, id));
    };

    const proxy: object = new Proxy(object, {
      get(owner, key, receiver) {
        // Getters see the original object, so that private fields work.
        const value: unknown = Reflect.get(owner, key, receiver === proxy ? owner : receiver);
        if (isNullish(value)) {
          if (!reads) return value;
          const exists = Reflect.has(owner, key);
          if (!exists && (typeof key === 'symbol' || ignored.has(key))) return value;
          const kind = kindOf(value);
          const index = Array.isArray(owner) && typeof key === 'string' && /^\d+$/.test(key);
          record(key, {
            category: exists
              ? kind
              : !index
                ? 'missing_property'
                : Number(key) < owner.length
                  ? 'array_hole'
                  : 'missing_array_element',
            operation: 'property_read',
            valueKind: kind,
            from: writers.get(owner)?.get(key),
          });
          return value;
        }
        if (!deep || typeof value !== 'object' || hasSlots(value) || !isPlain(value)) return value;
        // A Proxy has to return the real value of a property that can never change.
        const property = Reflect.getOwnPropertyDescriptor(owner, key);
        if (property && !property.configurable && !property.writable) return value;
        return wrap(value, nameOf(key));
      },
      set(owner, key, assigned: unknown, receiver) {
        const value = unwrap(assigned);
        const done = Reflect.set(owner, key, value, receiver === proxy ? owner : receiver);
        if (done && receiver === proxy && writes) {
          const kind = isNullish(value) ? kindOf(value) : undefined;
          remember(
            key,
            kind && record(key, { category: kind, operation: 'assignment', valueKind: kind }),
          );
        }
        return done;
      },
      deleteProperty(owner, key) {
        const existed = Object.prototype.hasOwnProperty.call(owner, key);
        const done = Reflect.deleteProperty(owner, key);
        if (done && existed && writes) {
          remember(
            key,
            record(key, {
              category: 'property_deleted',
              operation: 'delete',
              valueKind: 'not_applicable',
            }),
          );
        }
        return done;
      },
    });
    proxies.set(object, proxy);
    originals.set(proxy, object);
    return proxy;
  };
  return wrap(target, label) as T;
}
