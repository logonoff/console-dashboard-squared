/**
 * In-memory LRU cache tier.
 *
 * Eviction policy: LRU by insertion order (delete + re-insert on access).
 * Two caps: max entry count and approx byte size (via JSON.stringify length).
 *
 * The tier is synchronous inside; the methods return resolved promises rather
 * than being `async` so they satisfy CacheTier without claiming to await.
 */

import type { CacheEntry, CacheTier } from "./index";

const MAX_ENTRIES = 500;
const MAX_BYTES = 64 * 1024 * 1024; // 64 MB

export class MemoryTier implements CacheTier {
  readonly name = "memory";
  private readonly map = new Map<
    string,
    { entry: CacheEntry<unknown>; bytes: number }
  >();
  private totalBytes = 0;

  get<T>(key: string): Promise<CacheEntry<T> | undefined> {
    const hit = this.map.get(key);
    if (hit) {
      // LRU: move to end
      this.map.delete(key);
      this.map.set(key, hit);
    }
    return Promise.resolve(hit?.entry as CacheEntry<T> | undefined);
  }

  set<T>(key: string, entry: CacheEntry<T>): Promise<void> {
    // Remove old entry bytes
    const old = this.map.get(key);
    if (old) {
      this.totalBytes -= old.bytes;
      this.map.delete(key);
    }
    const bytes = JSON.stringify(entry.v).length;
    this.map.set(key, { entry, bytes });
    this.totalBytes += bytes;
    this.evict();
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    const old = this.map.get(key);
    if (old) {
      this.totalBytes -= old.bytes;
      this.map.delete(key);
    }
    return Promise.resolve();
  }

  clearPrefix(prefix: string): Promise<void> {
    for (const [key, val] of this.map.entries()) {
      if (key.startsWith(prefix)) {
        this.totalBytes -= val.bytes;
        this.map.delete(key);
      }
    }
    return Promise.resolve();
  }

  private evict(): void {
    // Oldest first — Map iterates in insertion order and `set` re-inserts on
    // access, so the head of the iteration is the least recently used.
    for (const [key, val] of this.map) {
      if (this.map.size <= MAX_ENTRIES && this.totalBytes <= MAX_BYTES) {
        return;
      }
      this.totalBytes -= val.bytes;
      this.map.delete(key);
    }
  }
}
