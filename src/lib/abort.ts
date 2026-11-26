/**
 * Read an AbortSignal's state through a call. Type-level narrowing of
 * `signal.aborted` is unsound across awaits — the flag can flip while a
 * promise is in flight — so post-await re-checks must go through here.
 */
export function signalAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

/** Same escape from narrowing for boolean cancel refs mutated by other closures. */
export function flagSet(ref: { readonly current: boolean }): boolean {
  return ref.current;
}
