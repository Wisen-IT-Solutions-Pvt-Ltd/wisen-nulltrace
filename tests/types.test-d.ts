import { expectTypeOf, it } from 'vitest';
import { assertNonNullish, createNullTracer, isNullish } from '../src/index.js';

interface User {
  name: string;
  email?: string;
}
declare const user: User | undefined;
const tracer = createNullTracer();
const trace = tracer.start('t');

it('keeps the types of values', () => {
  expectTypeOf(tracer.capture(user, 'x')).toEqualTypeOf<User | undefined>();
  expectTypeOf(trace.expect(user)).toEqualTypeOf<User | undefined>();
  expectTypeOf(trace.allowNullish(user)).toEqualTypeOf<User | undefined>();
  expectTypeOf(trace.fallback(user, 1)).toEqualTypeOf<User | number>();
  expectTypeOf(trace.recover(user, () => 'x')).toEqualTypeOf<User | string>();
  expectTypeOf(trace.runAsync('x', () => Promise.resolve(user))).toEqualTypeOf<
    Promise<User | undefined>
  >();
});

it('knows the types of reads', () => {
  expectTypeOf(trace.read(user, 'name')).toEqualTypeOf<string | undefined>();
  expectTypeOf(trace.read(user, 'other')).toEqualTypeOf<unknown>();
  expectTypeOf(trace.at([1], 0)).toEqualTypeOf<number | undefined>();
  expectTypeOf(
    trace.find([1, 'a'], (value): value is string => typeof value === 'string'),
  ).toEqualTypeOf<string | undefined>();
  expectTypeOf(trace.mapGet(new Map<string, User>(), 'a')).toEqualTypeOf<User | undefined>();
  const tracked = trace.track(user);
  expectTypeOf(tracked.value).toEqualTypeOf<User | undefined>();
  expectTypeOf(tracked.read('name').value).toEqualTypeOf<string | undefined>();
  expectTypeOf(tracked.map((value) => value?.name.length).value).toEqualTypeOf<
    number | undefined
  >();
  expectTypeOf(trace.combine([tracked, trace.track(1)], (a, b) => ({ a, b })).value).toEqualTypeOf<{
    a: User | undefined;
    b: number;
  }>();
});

it('keeps generic, overloaded and extended functions', () => {
  const wrapped = tracer.wrap(<T>(value: T): T => value);
  expectTypeOf(wrapped<string>('a')).toEqualTypeOf<string>();
  function parse(value: string): string;
  function parse(value: number): number;
  function parse(value: string | number) {
    return value;
  }
  expectTypeOf(tracer.wrap(parse)).toEqualTypeOf<typeof parse>();
});

it('narrows only where the value is guaranteed', () => {
  if (isNullish(user)) expectTypeOf(user).toEqualTypeOf<undefined>();
  else expectTypeOf(user).toEqualTypeOf<User>();
  const value = user;
  assertNonNullish(value, 'User', trace);
  expectTypeOf(value).toEqualTypeOf<User>();
});
