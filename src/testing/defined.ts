/**
 * Narrowing assertion for tests.
 *
 * `expect(x).toBeDefined()` asserts at runtime but does not narrow the type,
 * so the lines after it still need a non-null assertion. This throws with a
 * useful message and returns the value already narrowed, which keeps `!` out
 * of the test suite entirely.
 */
export function defined<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${what} to be defined, got ${String(value)}`);
  }
  return value;
}
