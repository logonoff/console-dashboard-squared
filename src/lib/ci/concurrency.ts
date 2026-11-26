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

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () =>
    worker(),
  );
  await Promise.all(workers);
  // Every index is claimed by exactly one worker, so all slots are filled.
  return results as T[];
}
