/**
 * Filesystem cache tier.
 *
 * Self-disabling on read-only / inaccessible filesystems (Vercel read-only FS).
 * Uses /tmp by default, or CI_CACHE_DIR if set.
 *
 * Keys are namespaced (first segment) so clearPrefix only has to walk one
 * directory. The key is stored inside the entry because the filename is a
 * hash and cannot be matched against a prefix.
 * Writes are atomic: writeFile(tmp) → rename(tmp, final).
 *
 * Imports node: builtins explicitly so accidental client bundling fails loudly.
 */

import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CacheEntry, CacheTier } from "./index";

/** Narrow an unknown caught value to a Node errno exception. */
function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}

const DISABLE_CODES = new Set([
  "EROFS",
  "EACCES",
  "EPERM",
  "ENOSPC",
  "EMFILE",
  "ENOTDIR",
]);
const ROOT =
  process.env.CI_CACHE_DIR ??
  path.join(tmpdir(), "console-dashboard-squared-cache");

function keyToPath(key: string): string {
  const [namespace] = key.split(":");
  const hash = createHash("sha256").update(key).digest("hex");
  const shard = hash.slice(0, 2);
  return path.join(ROOT, namespace, shard, `${hash}.json`);
}

function namespaceDir(prefix: string): string {
  const [namespace] = prefix.split(":");
  return path.join(/* turbopackIgnore: true */ ROOT, namespace);
}

/** On-disk entry: the cache entry plus the key it was stored under. */
interface StoredEntry<T> extends CacheEntry<T> {
  k?: string;
}

export class FsTier implements CacheTier {
  readonly name = "fs";
  disabled = false;
  private initPromise: Promise<void> | null = null;

  private async init(): Promise<void> {
    this.initPromise ??= mkdir(ROOT, { recursive: true })
      .then(() => {})
      .catch((err: unknown) => {
        if (isErrnoException(err) && DISABLE_CODES.has(err.code ?? "")) {
          this.disabled = true;
          console.warn(`[cache/fs] disabled: ${err.code} on ${ROOT}`);
        }
      });
    return this.initPromise;
  }

  /** Reads the flag through a call so control-flow analysis cannot narrow it away after init(). */
  private isDisabled(): boolean {
    return this.disabled;
  }

  private handleError(err: unknown, op: string): void {
    if (
      isErrnoException(err) &&
      DISABLE_CODES.has(err.code ?? "") &&
      !this.disabled
    ) {
      this.disabled = true;
      console.warn(`[cache/fs] disabled: ${err.code} during ${op}`);
    }
  }

  async get<T>(key: string): Promise<CacheEntry<T> | undefined> {
    if (this.isDisabled()) {
      return undefined;
    }
    await this.init();
    if (this.isDisabled()) {
      return undefined;
    }
    const filePath = keyToPath(key);
    try {
      const raw = await readFile(filePath, "utf8");
      const stored = JSON.parse(raw) as StoredEntry<T>;
      return { v: stored.v, exp: stored.exp };
    } catch (err) {
      if (isErrnoException(err) && err.code === "ENOENT") {
        return undefined;
      }
      if (err instanceof Error && err.name === "SyntaxError") {
        await unlink(filePath).catch(() => {});
        return undefined;
      }
      this.handleError(err, "get");
      return undefined;
    }
  }

  async set<T>(key: string, entry: CacheEntry<T>): Promise<void> {
    if (this.isDisabled()) {
      return;
    }
    await this.init();
    if (this.isDisabled()) {
      return;
    }
    const filePath = keyToPath(key);
    const dir = path.join(filePath, "..");
    const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    const body = JSON.stringify({ ...entry, k: key } satisfies StoredEntry<T>);
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(tmp, body, "utf8");
      await rename(tmp, filePath);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      if (isErrnoException(err) && err.code === "ENOENT") {
        // mkdir might have raced; try once more
        try {
          await mkdir(dir, { recursive: true });
          await writeFile(tmp, body, "utf8");
          await rename(tmp, filePath);
        } catch (err_) {
          this.handleError(err_, "set-retry");
        }
      } else {
        this.handleError(err, "set");
      }
    }
  }

  async delete(key: string): Promise<void> {
    if (this.disabled) {
      return;
    }
    const filePath = keyToPath(key);
    await unlink(filePath).catch(() => {});
  }

  /**
   * Remove every entry whose key starts with `prefix`.
   *
   * Deleting the whole namespace directory would be simpler, but the memory
   * tier matches the exact prefix — and dropping an entire namespace of
   * immutable run results because one build was invalidated means re-reading
   * every one of them from GCS.
   */
  async clearPrefix(prefix: string): Promise<void> {
    if (this.disabled) {
      return;
    }
    try {
      const dir = namespaceDir(prefix);
      const entries = await readdir(dir, {
        recursive: true,
        withFileTypes: true,
      });
      await Promise.all(
        entries
          .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
          .map(async (entry) => {
            const filePath = path.join(entry.parentPath, entry.name);
            const raw = await readFile(filePath, "utf8").catch(() => null);
            if (raw === null) {
              return;
            }
            let stored: StoredEntry<unknown>;
            try {
              stored = JSON.parse(raw) as StoredEntry<unknown>;
            } catch {
              return;
            }
            if (stored.k?.startsWith(prefix)) {
              await unlink(filePath).catch(() => {});
            }
          }),
      );
    } catch (err) {
      if (!(isErrnoException(err) && err.code === "ENOENT")) {
        this.handleError(err, "clearPrefix");
      }
    }
  }
}
