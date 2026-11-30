import { describe, expect, it } from "vitest";
import { pool } from "./concurrency";

describe("bounded worker pool", () => {
  it("returns results in task order, not completion order", async () => {
    const delays = [30, 1, 20, 2];
    const tasks = delays.map(
      (ms, i) => async () =>
        new Promise<number>((resolve) => {
          setTimeout(() => {
            resolve(i);
          }, ms);
        }),
    );
    await expect(pool(tasks, 4)).resolves.toStrictEqual([0, 1, 2, 3]);
  });

  it("runs at most `limit` tasks concurrently", async () => {
    let running = 0;
    let peak = 0;
    const tasks = Array.from({ length: 10 }, (_, i) => async () => {
      running += 1;
      peak = Math.max(peak, running);
      await Promise.resolve();
      running -= 1;
      return i;
    });

    const results = await pool(tasks, 3);

    expect(peak).toBe(3);
    expect(results).toStrictEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("starts no workers and resolves empty for an empty task list", async () => {
    await expect(pool([], 6)).resolves.toStrictEqual([]);
  });

  it("caps the worker count at the task count when limit exceeds it", async () => {
    let started = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tasks = Array.from({ length: 2 }, () => async () => {
      started += 1;
      await gate;
      return started;
    });

    const run = pool(tasks, 50);
    await Promise.resolve();
    expect(started).toBe(2);
    release?.();
    await run;
  });

  it.each([0, -1, Number.NaN])(
    "still runs every task when the limit is %p",
    async (limit) => {
      // A blank CI_MAX_CONCURRENCY makes Number("") === 0. Starting no workers
      // would resolve at once and hand back an array of holes typed as T[].
      const tasks = [1, 2, 3].map((n) => () => Promise.resolve(n * 10));
      await expect(pool(tasks, limit)).resolves.toStrictEqual([10, 20, 30]);
    },
  );

  it("rejects when a task rejects", async () => {
    const tasks = [
      () => Promise.resolve(1),
      () => Promise.reject(new Error("task failed")),
    ];
    await expect(pool(tasks, 2)).rejects.toThrow("task failed");
  });
});
