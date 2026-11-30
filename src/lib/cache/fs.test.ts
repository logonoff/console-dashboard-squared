import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  type rename,
  rm,
  type unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsTier } from "./fs";

/** The slice of node:fs/promises the tier uses. */
interface FsModule {
  mkdir: typeof mkdir;
  readdir: typeof readdir;
  readFile: typeof readFile;
  rename: typeof rename;
  unlink: typeof unlink;
  writeFile: typeof writeFile;
}
type AnyFsFunction = (...args: never[]) => unknown;
type FsOverrides = Partial<Record<keyof FsModule, AnyFsFunction>>;
type Rejecting = () => Promise<never>;

/** Build a rejection that looks like a Node errno exception. */
function errno(code: string): NodeJS.ErrnoException {
  const err: NodeJS.ErrnoException = new Error(`simulated ${code}`);
  err.code = code;
  return err;
}

/** A stand-in for an fs/promises function that always fails. */
function rejectWith(value: unknown) {
  return vi.fn<Rejecting>().mockRejectedValue(value);
}

let root: string;
let warn: ReturnType<typeof vi.spyOn>;

/**
 * ROOT is read from the environment when the module is evaluated, so every
 * tier is loaded through a fresh module registry pointed at this test's dir.
 */
async function loadTier(overrides: FsOverrides = {}): Promise<FsTier> {
  vi.resetModules();
  vi.doMock(import("node:fs/promises"), async () => {
    const actual = await vi.importActual<FsModule>("node:fs/promises");
    return { ...actual, ...overrides } as FsModule;
  });
  const mod = await import("./fs");
  return new mod.FsTier();
}

/** Every `.json` file the tier has written under the cache root. */
async function storedFiles(): Promise<string[]> {
  const entries = await readdir(root, {
    recursive: true,
    withFileTypes: true,
  }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .toSorted();
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "cache-fs-test-"));
  process.env.CI_CACHE_DIR = root;
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.doUnmock("node:fs/promises");
  vi.resetModules();
  vi.restoreAllMocks();
  delete process.env.CI_CACHE_DIR;
  await rm(root, { recursive: true, force: true });
});

describe("entry round trips on disk", () => {
  it("is named so cache diagnostics can tell the tiers apart", async () => {
    const tier = await loadTier();

    expect(tier.name).toBe("fs");
    expect(tier.disabled).toBe(false);
  });

  it("reads back a stored entry with its expiry", async () => {
    const tier = await loadTier();

    await tier.set("runresult:v3:1", { v: { suites: 3 }, exp: null });

    await expect(tier.get("runresult:v3:1")).resolves.toStrictEqual({
      v: { suites: 3 },
      exp: null,
    });
  });

  it("keeps a numeric expiry across the write", async () => {
    const tier = await loadTier();

    await tier.set("runs:v1:job", { v: [1, 2], exp: 1_700_000_000_000 });

    await expect(tier.get("runs:v1:job")).resolves.toStrictEqual({
      v: [1, 2],
      exp: 1_700_000_000_000,
    });
  });

  it("shards files by key hash under the namespace directory", async () => {
    const tier = await loadTier();

    await tier.set("catalog:v1:openshift/console", { v: 1, exp: null });

    const [file] = await storedFiles();

    expect(path.relative(root, file).split(path.sep)[0]).toBe("catalog");
  });

  it("returns undefined for a key that was never written", async () => {
    const tier = await loadTier();

    await expect(tier.get("catalog:v1:missing")).resolves.toBeUndefined();
  });

  it("creates the cache root only once across many calls", async () => {
    const mkdirSpy = vi.fn<typeof mkdir>(mkdir);
    const tier = await loadTier({ mkdir: mkdirSpy });

    await tier.get("catalog:v1:a");
    await tier.get("catalog:v1:b");

    const rootCalls = mkdirSpy.mock.calls.filter(([dir]) => dir === root);

    expect(rootCalls).toHaveLength(1);
  });
});

describe("corrupt cache files", () => {
  it("drops a file whose contents are not valid JSON", async () => {
    const tier = await loadTier();
    await tier.set("catalog:v1:repo", { v: 1, exp: null });
    const [file] = await storedFiles();
    await writeFile(file, "{ not json", "utf8");

    await expect(tier.get("catalog:v1:repo")).resolves.toBeUndefined();
    await expect(storedFiles()).resolves.toStrictEqual([]);
  });

  it("still reports a miss when the corrupt file cannot be removed", async () => {
    const tier = await loadTier({ unlink: rejectWith(errno("EBUSY")) });
    await tier.set("catalog:v1:repo", { v: 1, exp: null });
    const [file] = await storedFiles();
    await writeFile(file, "{ not json", "utf8");

    await expect(tier.get("catalog:v1:repo")).resolves.toBeUndefined();
    await expect(storedFiles()).resolves.toHaveLength(1);
  });

  it("reports a miss when the read fails for an unrelated reason", async () => {
    const tier = await loadTier({ readFile: rejectWith(errno("EISDIR")) });

    await expect(tier.get("catalog:v1:repo")).resolves.toBeUndefined();
    expect(tier.disabled).toBe(false);
  });
});

describe("self-disabling on an unusable filesystem", () => {
  it.each(["EROFS", "EACCES", "EPERM", "ENOSPC", "EMFILE", "ENOTDIR"])(
    "disables itself when the root cannot be created (%s)",
    async (code) => {
      const tier = await loadTier({ mkdir: rejectWith(errno(code)) });

      await expect(tier.get("catalog:v1:repo")).resolves.toBeUndefined();

      expect(tier.disabled).toBe(true);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`disabled: ${code}`),
      );
    },
  );

  it("skips the filesystem entirely once disabled", async () => {
    const readFileSpy = vi.fn<typeof readFile>(readFile);
    const tier = await loadTier({
      mkdir: rejectWith(errno("EROFS")),
      readFile: readFileSpy,
    });
    await tier.get("catalog:v1:repo");

    await expect(tier.get("catalog:v1:repo")).resolves.toBeUndefined();
    await expect(
      tier.set("catalog:v1:repo", { v: 1, exp: null }),
    ).resolves.toBeUndefined();

    expect(readFileSpy).not.toHaveBeenCalled();
    await expect(storedFiles()).resolves.toStrictEqual([]);
  });

  it("stays enabled when the root already exists as something else", async () => {
    const tier = await loadTier({ mkdir: rejectWith(errno("EEXIST")) });

    await expect(tier.get("catalog:v1:repo")).resolves.toBeUndefined();

    expect(tier.disabled).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("stays enabled when the failure is not an Error at all", async () => {
    const tier = await loadTier({ mkdir: rejectWith("not an error") });

    await expect(tier.get("catalog:v1:repo")).resolves.toBeUndefined();

    expect(tier.disabled).toBe(false);
  });

  it("stays enabled when the Error carries no errno code", async () => {
    const tier = await loadTier({ mkdir: rejectWith(new Error("plain")) });

    await expect(tier.get("catalog:v1:repo")).resolves.toBeUndefined();

    expect(tier.disabled).toBe(false);
  });

  it("falls back to the system temp directory when CI_CACHE_DIR is unset", async () => {
    delete process.env.CI_CACHE_DIR;
    const tier = await loadTier({ mkdir: rejectWith(errno("EROFS")) });

    await tier.get("catalog:v1:repo");

    expect(warn).toHaveBeenCalledWith(
      `[cache/fs] disabled: EROFS on ${path.join(tmpdir(), "console-dashboard-squared-cache")}`,
    );
  });

  it("stays enabled when the errno code is present but undefined", async () => {
    const bare = Object.assign(new Error("no code"), { code: undefined });
    const tier = await loadTier({ mkdir: rejectWith(bare) });

    await expect(tier.get("catalog:v1:repo")).resolves.toBeUndefined();

    expect(tier.disabled).toBe(false);
  });
});

describe("atomic writes", () => {
  it("retries once when the shard directory vanished mid-write", async () => {
    const writeFileSpy = vi
      .fn<typeof writeFile>(writeFile)
      .mockRejectedValueOnce(errno("ENOENT"));
    const tier = await loadTier({ writeFile: writeFileSpy });

    await tier.set("catalog:v1:repo", { v: "retried", exp: null });

    expect(writeFileSpy).toHaveBeenCalledTimes(2);
    await expect(tier.get("catalog:v1:repo")).resolves.toStrictEqual({
      v: "retried",
      exp: null,
    });
    expect(tier.disabled).toBe(false);
  });

  it("disables itself when the retried write hits a fatal code", async () => {
    const writeFileSpy = vi
      .fn<typeof writeFile>(writeFile)
      .mockRejectedValueOnce(errno("ENOENT"))
      .mockRejectedValueOnce(errno("ENOSPC"));
    const tier = await loadTier({ writeFile: writeFileSpy });

    await tier.set("catalog:v1:repo", { v: 1, exp: null });

    expect(tier.disabled).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("during set-retry"),
    );
  });

  it("swallows a retried write that fails without a fatal code", async () => {
    const tier = await loadTier({ writeFile: rejectWith(errno("ENOENT")) });

    await expect(
      tier.set("catalog:v1:repo", { v: 1, exp: null }),
    ).resolves.toBeUndefined();

    expect(tier.disabled).toBe(false);
  });

  it("disables itself when the first write hits a fatal code", async () => {
    const tier = await loadTier({ writeFile: rejectWith(errno("EROFS")) });

    await tier.set("catalog:v1:repo", { v: 1, exp: null });

    expect(tier.disabled).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("during set"));
  });

  it("stays enabled when the write error carries an undefined code", async () => {
    const bare = Object.assign(new Error("no code"), { code: undefined });
    const tier = await loadTier({ writeFile: rejectWith(bare) });

    await tier.set("catalog:v1:repo", { v: 1, exp: null });

    expect(tier.disabled).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns only once when concurrent writes both fail fatally", async () => {
    const tier = await loadTier({ writeFile: rejectWith(errno("EROFS")) });

    await Promise.all([
      tier.set("catalog:v1:a", { v: 1, exp: null }),
      tier.set("catalog:v1:b", { v: 2, exp: null }),
    ]);

    expect(tier.disabled).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("writes nothing once disabled", async () => {
    const tier = await loadTier();
    tier.disabled = true;

    await tier.set("catalog:v1:repo", { v: 1, exp: null });

    await expect(storedFiles()).resolves.toStrictEqual([]);
  });
});

describe("single-key deletion", () => {
  it("removes the file backing the key", async () => {
    const tier = await loadTier();
    await tier.set("catalog:v1:repo", { v: 1, exp: null });

    await tier.delete("catalog:v1:repo");

    await expect(tier.get("catalog:v1:repo")).resolves.toBeUndefined();
    await expect(storedFiles()).resolves.toStrictEqual([]);
  });

  it("ignores a key that has no file", async () => {
    const tier = await loadTier();

    await expect(tier.delete("catalog:v1:absent")).resolves.toBeUndefined();
  });

  it("deletes nothing once disabled", async () => {
    const tier = await loadTier();
    await tier.set("catalog:v1:repo", { v: 1, exp: null });
    tier.disabled = true;

    await tier.delete("catalog:v1:repo");

    await expect(storedFiles()).resolves.toHaveLength(1);
  });
});

describe("prefix clearing within a namespace", () => {
  it("removes only the keys matching the prefix, not the namespace", async () => {
    const tier = await loadTier();
    await tier.set("runresult:v3:a", { v: "a", exp: null });
    await tier.set("runresult:v3:b", { v: "b", exp: null });
    await tier.set("runresult:v1:c", { v: "c", exp: null });
    await tier.set("catalog:v1:repo", { v: "repo", exp: null });

    await tier.clearPrefix("runresult:v3:");

    await expect(tier.get("runresult:v3:a")).resolves.toBeUndefined();
    await expect(tier.get("runresult:v3:b")).resolves.toBeUndefined();
    await expect(tier.get("runresult:v1:c")).resolves.toStrictEqual({
      v: "c",
      exp: null,
    });
    await expect(tier.get("catalog:v1:repo")).resolves.toStrictEqual({
      v: "repo",
      exp: null,
    });
  });

  it("ignores a namespace directory that was never created", async () => {
    const tier = await loadTier();

    await expect(tier.clearPrefix("runresult:v3:")).resolves.toBeUndefined();

    expect(tier.disabled).toBe(false);
  });

  it("skips files that are not cache entries", async () => {
    const tier = await loadTier();
    await tier.set("runresult:v3:a", { v: "a", exp: null });
    const [file] = await storedFiles();
    const stray = path.join(path.dirname(file), "leftover.tmp");
    await writeFile(stray, JSON.stringify({ k: "runresult:v3:a" }), "utf8");

    await tier.clearPrefix("runresult:v3:");

    await expect(readFile(stray, "utf8")).resolves.toContain("runresult");
  });

  it("leaves a file it cannot read", async () => {
    const seed = await loadTier();
    await seed.set("runresult:v3:a", { v: "a", exp: null });
    const tier = await loadTier({ readFile: rejectWith(errno("EIO")) });

    await tier.clearPrefix("runresult:v3:");

    await expect(storedFiles()).resolves.toHaveLength(1);
  });

  it("leaves a file whose contents are not valid JSON", async () => {
    const tier = await loadTier();
    await mkdir(path.join(root, "runresult", "ab"), { recursive: true });
    const garbage = path.join(root, "runresult", "ab", "garbage.json");
    await writeFile(garbage, "{ not json", "utf8");

    await tier.clearPrefix("runresult:v3:");

    await expect(storedFiles()).resolves.toStrictEqual([garbage]);
  });

  it("leaves an entry that records no key", async () => {
    const tier = await loadTier();
    await mkdir(path.join(root, "runresult", "ab"), { recursive: true });
    const keyless = path.join(root, "runresult", "ab", "keyless.json");
    await writeFile(keyless, JSON.stringify({ v: 1, exp: null }), "utf8");

    await tier.clearPrefix("runresult:v3:");

    await expect(storedFiles()).resolves.toStrictEqual([keyless]);
  });

  it("survives an unlink that fails", async () => {
    const seed = await loadTier();
    await seed.set("runresult:v3:a", { v: "a", exp: null });
    const tier = await loadTier({ unlink: rejectWith(errno("EBUSY")) });

    await expect(tier.clearPrefix("runresult:v3:")).resolves.toBeUndefined();

    await expect(storedFiles()).resolves.toHaveLength(1);
  });

  it("disables itself when the namespace cannot be listed", async () => {
    const tier = await loadTier({ readdir: rejectWith(errno("EMFILE")) });

    await tier.clearPrefix("runresult:v3:");

    expect(tier.disabled).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("during clearPrefix"),
    );
  });

  it("clears nothing once disabled", async () => {
    const tier = await loadTier();
    await tier.set("runresult:v3:a", { v: "a", exp: null });
    tier.disabled = true;

    await tier.clearPrefix("runresult:v3:");

    await expect(storedFiles()).resolves.toHaveLength(1);
  });
});
