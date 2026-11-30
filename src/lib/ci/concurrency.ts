/**
 * Bounded concurrent worker pool.
 * Accepts an array of async tasks and runs at most `limit` concurrently.
 */
export async function pool<T>(
  tasks: (() => Promise<T>)[],
  limit: number,
): Promise<T[]> {
  const results: (T | undefined)[] = Array.from({ length: tasks.length });
  let idx = 0;

  async function worker(): Promise<void> {
    while (idx < tasks.length) {
      const i = idx;
      idx += 1;
      results[i] = await tasks[i]();
    }
  }

  // A limit below 1 would start no workers at all: Promise.all([]) resolves
  // at once and every result slot stays a hole, which the cast below would
  // hand back as an array of undefined.
  const workers = Array.from(
    { length: Math.min(Math.max(1, limit || 1), tasks.length) },
    () => worker(),
  );
  await Promise.all(workers);
  // Every index is claimed by exactly one worker, so all slots are filled.
  return results as T[];
}
