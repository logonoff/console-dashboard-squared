/**
 * Layered cache: in-memory LRU + filesystem tier.
 *
 * The FS tier is self-disabling on read-only or inaccessible filesystems,
 * so deployment on Vercel (/tmp) and in containers works without config.
 *
 * Singleton is pinned to globalThis so Turbopack HMR module re-evaluation
 * doesn't create a fresh (empty) instance on every hot reload.
 */

import { FsTier } from "./fs";
import type { TtlMs } from "./keys";
import { MemoryTier } from "./memory";

export type { TtlMs } from "./keys";

export interface CacheEntry<T> {
  v: T;
  /** Unix ms expiry; null = immutable (never expires) */
  exp: number | null;
}

export interface CacheTier {
  readonly name: string;
  get: <T>(key: string) => Promise<CacheEntry<T> | undefined>;
  set: <T>(key: string, entry: CacheEntry<T>) => Promise<void>;
  delete: (key: string) => Promise<void>;
  clearPrefix: (prefix: string) => Promise<void>;
}

export interface CacheStats {
  hits: number;
  misses: number;
  fsEnabled: boolean;
}

export interface Cache {
  get: <T>(key: string) => Promise<T | undefined>;
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- T is the caller-chosen cache entry type
  set: <T>(key: string, value: T, ttl: TtlMs) => Promise<void>;
  getOrLoad: <T>(
    key: string,
    ttl: TtlMs,
    load: () => Promise<T>,
    opts?: { force?: boolean },
  ) => Promise<T>;
  invalidate: (key: string) => Promise<void>;
  invalidatePrefix: (prefix: string) => Promise<void>;
  stats: () => CacheStats;
}

// ---------------------------------------------------------------------------
// LayeredCache
// ---------------------------------------------------------------------------

class LayeredCache implements Cache {
  private readonly memory: MemoryTier;
  private readonly fs: FsTier;
  private hits = 0;
  private misses = 0;
  // In-flight dedupe: concurrent callers for the same key share one Promise.
  private readonly inFlight = new Map<string, Promise<unknown>>();
  // Monotonic per-key load counter. A load only writes its result if no later
  // load for the same key has started, so a slow unforced load cannot
  // overwrite the fresher value a force-refresh just stored.
  private readonly generation = new Map<string, number>();

  constructor() {
    this.memory = new MemoryTier();
    this.fs = new FsTier();
  }

  async get<T>(key: string): Promise<T | undefined> {
    // Memory tier
    const memEntry = await this.memory.get<T>(key);
    if (memEntry && (memEntry.exp === null || memEntry.exp > Date.now())) {
      this.hits += 1;
      return memEntry.v;
    }
    // FS tier
    const fsEntry = await this.fs.get<T>(key);
    if (fsEntry && (fsEntry.exp === null || fsEntry.exp > Date.now())) {
      this.hits += 1;
      // Promote into memory
      await this.memory.set(key, fsEntry);
      return fsEntry.v;
    }
    this.misses += 1;
    return undefined;
  }

  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- T is the caller-chosen cache entry type
  async set<T>(key: string, value: T, ttl: TtlMs): Promise<void> {
    const exp = ttl === "immutable" ? null : Date.now() + ttl;
    const entry: CacheEntry<T> = { v: value, exp };
    await this.memory.set(key, entry);
    await this.fs.set(key, entry);
  }

  async getOrLoad<T>(
    key: string,
    ttl: TtlMs,
    load: () => Promise<T>,
    opts?: { force?: boolean },
  ): Promise<T> {
    if (opts?.force) {
      // A forced caller is asking to bypass the cache. Joining a load that
      // started before the refresh was requested would hand back exactly the
      // value it asked to replace, so it runs on its own.
      return this.runLoad(key, ttl, load);
    }
    const cached = await this.get<T>(key);
    if (cached !== undefined) {
      return cached;
    }
    // Dedupe concurrent loads for the same key
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing as Promise<T>;
    }

    const promise = this.runLoad(key, ttl, load).finally(() => {
      this.inFlight.delete(key);
    });

    this.inFlight.set(key, promise);
    return promise;
  }

  /** Run `load`, storing its result only if a later load has not superseded it. */
  private async runLoad<T>(
    key: string,
    ttl: TtlMs,
    load: () => Promise<T>,
  ): Promise<T> {
    const mine = (this.generation.get(key) ?? 0) + 1;
    this.generation.set(key, mine);
    const value = await load();
    if (this.generation.get(key) === mine) {
      this.generation.delete(key);
      await this.set(key, value, ttl);
    }
    return value;
  }

  async invalidate(key: string): Promise<void> {
    await this.memory.delete(key);
    await this.fs.delete(key);
  }

  async invalidatePrefix(prefix: string): Promise<void> {
    await this.memory.clearPrefix(prefix);
    await this.fs.clearPrefix(prefix);
  }

  stats(): CacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      fsEnabled: !this.fs.disabled,
    };
  }
}

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

const CACHE_SYMBOL = Symbol.for("console-dashboard-squared.cache");
type GlobalWithCache = typeof globalThis & { [CACHE_SYMBOL]?: Cache };

export function getCache(): Cache {
  const g = globalThis as GlobalWithCache;
  let cache = g[CACHE_SYMBOL];
  if (!cache) {
    cache = new LayeredCache();
    g[CACHE_SYMBOL] = cache;
  }
  return cache;
}
