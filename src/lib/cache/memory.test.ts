import { beforeEach, describe, expect, it } from "vitest";
import type { CacheEntry } from "./index";
import { MemoryTier } from "./memory";

/** Half the 64 MB byte cap, rounded up: two of these overflow it. */
const HALF_CAP_CHARS = 34_000_000;

function entry<T>(v: T, exp: number | null = null): CacheEntry<T> {
  return { v, exp };
}

/** Fills the tier to exactly the 500-entry cap. */
async function fillToCap(tier: MemoryTier): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    await tier.set(`fill:${i}`, entry(i));
  }
}

let tier: MemoryTier;

beforeEach(() => {
  tier = new MemoryTier();
});

describe("basic entry storage", () => {
  it("is named so cache diagnostics can tell the tiers apart", () => {
    expect(tier.name).toBe("memory");
  });

  it("returns undefined for a key that was never stored", async () => {
    await expect(tier.get("absent")).resolves.toBeUndefined();
  });

  it("returns the stored entry including its expiry", async () => {
    await tier.set("catalog:v1:repo", entry(["a", "b"], 1_700_000_000_000));

    await expect(tier.get("catalog:v1:repo")).resolves.toStrictEqual({
      v: ["a", "b"],
      exp: 1_700_000_000_000,
    });
  });

  it("keeps an immutable entry's null expiry intact", async () => {
    await tier.set("runresult:v3:1", entry({ ok: true }));

    const hit = await tier.get("runresult:v3:1");

    expect(hit?.exp).toBeNull();
  });

  it("replaces the value when the same key is written twice", async () => {
    await tier.set("k", entry("first"));
    await tier.set("k", entry("second"));

    await expect(tier.get("k")).resolves.toStrictEqual({
      v: "second",
      exp: null,
    });
  });

  it("drops a deleted entry", async () => {
    await tier.set("k", entry("v"));
    await tier.delete("k");

    await expect(tier.get("k")).resolves.toBeUndefined();
  });

  it("ignores a delete for a key it never held", async () => {
    await expect(tier.delete("absent")).resolves.toBeUndefined();
  });
});

describe("prefix clearing", () => {
  it("removes only the keys that start with the prefix", async () => {
    await tier.set("runresult:v3:a", entry(1));
    await tier.set("runresult:v3:b", entry(2));
    await tier.set("runresult:v1:c", entry(3));
    await tier.set("catalog:v1:repo", entry(4));

    await tier.clearPrefix("runresult:v3:");

    await expect(tier.get("runresult:v3:a")).resolves.toBeUndefined();
    await expect(tier.get("runresult:v3:b")).resolves.toBeUndefined();
    await expect(tier.get("runresult:v1:c")).resolves.toStrictEqual(entry(3));
    await expect(tier.get("catalog:v1:repo")).resolves.toStrictEqual(entry(4));
  });

  it("leaves the tier untouched when nothing matches", async () => {
    await tier.set("catalog:v1:repo", entry(1));

    await tier.clearPrefix("runresult:");

    await expect(tier.get("catalog:v1:repo")).resolves.toStrictEqual(entry(1));
  });
});

describe("LRU eviction order", () => {
  it("evicts the oldest entry once the entry cap is passed", async () => {
    await fillToCap(tier);

    await tier.set("fill:500", entry(500));

    await expect(tier.get("fill:0")).resolves.toBeUndefined();
    await expect(tier.get("fill:1")).resolves.toStrictEqual(entry(1));
    await expect(tier.get("fill:500")).resolves.toStrictEqual(entry(500));
  });

  it("holds exactly the cap without evicting anything", async () => {
    await fillToCap(tier);

    await expect(tier.get("fill:0")).resolves.toStrictEqual(entry(0));
    await expect(tier.get("fill:499")).resolves.toStrictEqual(entry(499));
  });

  it("spares a recently read entry by moving it to the back of the queue", async () => {
    await fillToCap(tier);

    await tier.get("fill:0");
    await tier.set("fill:500", entry(500));

    await expect(tier.get("fill:0")).resolves.toStrictEqual(entry(0));
    await expect(tier.get("fill:1")).resolves.toBeUndefined();
  });
});

describe("byte-size accounting", () => {
  const huge = "x".repeat(HALF_CAP_CHARS);

  it("evicts the oldest entry once the byte cap is passed", async () => {
    await tier.set("big:1", entry(huge));
    await tier.set("big:2", entry(huge));

    await expect(tier.get("big:1")).resolves.toBeUndefined();
    const survivor = await tier.get<string>("big:2");
    expect(survivor?.v).toHaveLength(HALF_CAP_CHARS);
  });

  it("releases the old value's bytes when a key is overwritten", async () => {
    await tier.set("big:1", entry(huge));
    await tier.set("big:1", entry("small"));

    await tier.set("big:2", entry(huge));

    await expect(tier.get("big:1")).resolves.toStrictEqual(entry("small"));
    const survivor = await tier.get<string>("big:2");
    expect(survivor?.v).toHaveLength(HALF_CAP_CHARS);
  });

  it("releases a deleted entry's bytes", async () => {
    await tier.set("big:1", entry(huge));
    await tier.delete("big:1");

    await tier.set("big:2", entry(huge));

    const survivor = await tier.get<string>("big:2");
    expect(survivor?.v).toHaveLength(HALF_CAP_CHARS);
  });

  it("releases the bytes of every entry a prefix clear removed", async () => {
    await tier.set("big:1", entry(huge));
    await tier.clearPrefix("big:");

    await tier.set("other:1", entry(huge));

    const survivor = await tier.get<string>("other:1");
    expect(survivor?.v).toHaveLength(HALF_CAP_CHARS);
  });
});
