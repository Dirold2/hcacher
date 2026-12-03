import { afterEach, describe, expect, it, vi } from "vitest";
import { CacheManager } from "../src/index.js";

describe("CacheManager", () => {
  afterEach(() => vi.useRealTimers());

  it("iterates values in insertion order without touching LRU or emitting hits", () => {
    const cache = new CacheManager<number>({ maxSize: 2, touchOnGet: true });
    const hit = vi.fn();
    const miss = vi.fn();
    cache.on("hit", hit);
    cache.on("miss", miss);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.get("a");
    hit.mockClear();
    expect([...cache.values()]).toEqual([1, 2]);
    const visited: unknown[] = [];
    const receiver = {};
    cache.forEach(function (this: unknown, value, key, owner) {
      expect(this).toBe(receiver);
      expect(owner).toBe(cache);
      visited.push([key, value]);
    }, receiver);
    expect(visited).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
    expect(hit).not.toHaveBeenCalled();
    expect(miss).not.toHaveBeenCalled();
    cache.set("c", 3);
    expect(cache.has("b")).toBe(false);
  });

  it("collects independent shallow arrays without touching LRU or emitting hits", () => {
    const cache = new CacheManager<object | undefined>({ maxSize: 2, touchOnGet: true });
    const value = {};
    const hit = vi.fn();
    const miss = vi.fn();
    cache.on("hit", hit);
    cache.on("miss", miss);
    cache.set("a", value);
    cache.set("b", undefined);
    const snapshot = cache.toArray();
    expect(snapshot).toEqual([value, undefined]);
    expect(snapshot[0]).toBe(value);
    expect(cache.toArray()).not.toBe(snapshot);
    expect(hit).not.toHaveBeenCalled();
    expect(miss).not.toHaveBeenCalled();
    cache.set("c", {});
    expect(cache.has("a")).toBe(false);
    expect(snapshot).toEqual([value, undefined]);
    expect(new CacheManager().toArray()).toEqual([]);
    expect(new CacheManager({ enabled: false }).toArray()).toEqual([]);
  });

  it("checks each toArray deadline and observes expire listener mutations", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const cache = new CacheManager<number>({ ttl: 100 });
    cache.set("a", 1);
    cache.set("b", 2);
    const expired: string[] = [];
    cache.on("expire", (key) => {
      expired.push(key);
      if (key === "a") {
        cache.delete("b");
        cache.set("c", 3);
        cache.set("d", 4);
        cache.set("e", 5);
      }
    });
    vi.setSystemTime(1_100);
    expect(cache.toArray()).toEqual([3, 4, 5]);
    expect(expired).toEqual(["a"]);
    vi.setSystemTime(1_200);
    expect(cache.toArray()).toEqual([]);
    expect(expired).toEqual(["a", "c", "d", "e"]);
  });

  it("propagates expiration errors from toArray", () => {
    vi.useFakeTimers();
    const cache = new CacheManager({ ttl: 0 });
    cache.set("a", 1);
    cache.on("expire", () => {
      throw new Error("expire listener");
    });
    expect(() => cache.toArray()).toThrow("expire listener");
  });

  it("checks TTL on each iterator visit and emits expiration once", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const cache = new CacheManager<number>({ ttl: 100 });
    const expired = vi.fn();
    cache.on("expire", expired);
    cache.set("a", 1);
    cache.set("b", 2);
    const iterator = cache.values();
    expect(iterator.next().value).toBe(1);
    vi.setSystemTime(1_100);
    expect(iterator.next().done).toBe(true);
    expect(expired).toHaveBeenCalledExactlyOnceWith("b", 2);
    cache.forEach(() => {
      throw new Error("expired value visited");
    });
    expect(expired).toHaveBeenCalledTimes(2);
    expect(cache.size).toBe(0);
  });

  it("keeps traversal live across delete, overwrite, clear and append", () => {
    const cache = new CacheManager<number>();
    cache.set("a", 1);
    cache.set("b", 2);
    const iterator = cache.values();
    expect(iterator.next().value).toBe(1);
    cache.delete("b");
    cache.set("c", 3);
    cache.set("c", 4);
    expect(iterator.next().value).toBe(4);
    cache.clear();
    cache.set("d", 5);
    expect(iterator.next().value).toBe(5);
    expect(iterator.next().done).toBe(true);
    cache.set("e", 6);
    expect(iterator.next().done).toBe(true);
    const visited: number[] = [];
    cache.forEach((value, key) => {
      visited.push(value);
      if (key === "d") {
        cache.delete("e");
        cache.set("f", 7);
      }
    });
    expect(visited).toEqual([5, 7]);
  });

  it("visits replacements inserted by expiration listeners", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const cache = new CacheManager<number>({ ttl: 100 });
    cache.set("a", 1);
    vi.setSystemTime(1_100);
    cache.on("expire", (key) => cache.set(key, 2));
    expect([...cache.values()]).toEqual([2]);
  });

  it("handles disabled traversal and propagates callback errors", () => {
    const cache = new CacheManager<number>({ enabled: false });
    const callback = vi.fn();
    expect([...cache.values()]).toEqual([]);
    cache.forEach(callback);
    expect(callback).not.toHaveBeenCalled();
    expect(() => cache.forEach(null as never)).toThrow(TypeError);
    const active = new CacheManager<number>();
    active.set("a", 1);
    expect(() =>
      active.forEach(() => {
        throw new Error("callback");
      }),
    ).toThrow("callback");
    expect(active.get("a")).toBe(1);
  });

  it("closes value iterators on early return and expiration errors", () => {
    const cache = new CacheManager<number>();
    cache.set("a", 1);
    const iterator = cache.values();
    expect(iterator.return?.()).toEqual({ value: undefined, done: true });
    expect(iterator.next().done).toBe(true);

    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const expiring = new CacheManager<number>({ ttl: 1 });
    expiring.set("a", 1);
    expiring.on("expire", () => {
      throw new Error("expire listener");
    });
    const failed = expiring.values();
    vi.setSystemTime(1_001);
    expect(() => failed.next()).toThrow("expire listener");
    expiring.set("b", 2);
    expect(failed.next().done).toBe(true);
  });

  it("keeps returned entry snapshots unchanged after overwrite", () => {
    const cache = new CacheManager<number>();
    cache.set("a", 1, { etag: "first" });
    const entry = cache.getEntry("a");
    cache.set("a", 2);
    expect(entry).toEqual({ data: 1, etag: "first", lastModified: undefined });
    expect(cache.getEntry("a")).toEqual({ data: 2, etag: undefined, lastModified: undefined });
  });

  it("preserves snapshots, metadata and live iteration when recycling evicted nodes", () => {
    for (const touchOnGet of [false, true]) {
      const cache = new CacheManager<number>({ maxSize: 2, touchOnGet });
      cache.set("a", 1, { etag: "first" });
      const snapshot = cache.getEntry("a");
      cache.set("b", 2);
      const iterator = cache.values();
      expect(iterator.next().value).toBe(1);
      const evicted: unknown[] = [];
      cache.on("evict", (key, value) => {
        evicted.push([key, value]);
        expect(snapshot).toEqual({ data: 1, etag: "first", lastModified: undefined });
      });
      cache.set("c", 3);
      expect(iterator.next().value).toBe(2);
      expect(iterator.next().value).toBe(3);
      expect(iterator.next().done).toBe(true);
      expect(cache.getEntry("c")).toEqual({ data: 3, etag: undefined, lastModified: undefined });
      cache.set("d", 4);
      expect(evicted).toEqual([
        ["a", 1],
        ["b", 2],
      ]);
      expect([...cache.values()]).toEqual([3, 4]);
      expect(snapshot).toEqual({ data: 1, etag: "first", lastModified: undefined });
    }
  });

  it("stores, reads, checks, deletes, and clears entries", () => {
    const cache = new CacheManager<string>();
    cache.set("key", "value", { etag: "etag-1", lastModified: "yesterday" });

    expect(cache.get("key")).toBe("value");
    expect(cache.getEntry("key")).toEqual({
      data: "value",
      etag: "etag-1",
      lastModified: "yesterday",
    });
    expect(cache.has("key")).toBe(true);
    expect(cache.size).toBe(1);
    expect(cache.delete("key")).toBe(true);
    expect(cache.delete("key")).toBe(false);

    cache.set("a", "1");
    cache.set("b", "2");
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get("a")).toBeUndefined();
  });

  it("updates an existing entry without increasing its size", () => {
    const cache = new CacheManager<string>();
    cache.set("key", "first");
    cache.set("key", "second");

    expect(cache.get("key")).toBe("second");
    expect(cache.size).toBe(1);
  });

  it("expires entries at their exact TTL deadline", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const cache = new CacheManager<string>({ ttl: 100 });
    cache.set("key", "value");

    vi.setSystemTime(1_099);
    expect(cache.get("key")).toBe("value");
    vi.setSystemTime(1_100);
    expect(cache.get("key")).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("prunes expired entries and returns the removed count", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const cache = new CacheManager<string>({ ttl: 100 });
    cache.set("a", "1");
    cache.set("b", "2");
    vi.setSystemTime(1_100);

    expect(cache.prune()).toBe(2);
    expect(cache.prune()).toBe(0);
  });

  it("checks TTL during prune and visits replacements from expiration listeners", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const cache = new CacheManager<number>({ ttl: 100, maxSize: 2 });
    cache.set("a", 1);
    vi.setSystemTime(1_050);
    cache.set("b", 2);
    vi.setSystemTime(1_100);
    const expired: string[] = [];
    cache.on("expire", (key) => {
      expired.push(key);
      if (key === "a") {
        vi.setSystemTime(1_150);
        cache.set("a", 3);
      }
    });
    expect(cache.prune()).toBe(2);
    expect(expired).toEqual(["a", "b"]);
    expect([...cache.values()]).toEqual([3]);
    expect(cache.size).toBe(1);
    cache.set("c", 4);
    cache.set("d", 5);
    expect(cache.has("a")).toBe(false);
  });

  it("uses FIFO by default and preserves overwrite order", () => {
    const cache = new CacheManager<string>({ maxSize: 2 });
    cache.set("a", "1");
    cache.set("b", "2");
    expect(cache.get("a")).toBe("1");
    cache.set("a", "updated");
    cache.set("c", "3");

    expect(cache.has("a")).toBe(false);
    expect(cache.get("b")).toBe("2");
    expect(cache.get("c")).toBe("3");
  });

  it("keeps capacity when an eviction listener reinserts the evicted key", () => {
    const cache = new CacheManager<number>({ maxSize: 1 });
    cache.set("a", 1);
    cache.on("evict", (key) => {
      if (key === "a") cache.set("a", 2);
    });
    expect(() => cache.set("b", 3)).toThrow("Eviction callback refilled the cache");
    expect(cache.size).toBe(1);
    expect(cache.get("a")).toBe(2);
    expect(cache.has("b")).toBe(false);
  });

  it("rejects recursive eviction without corrupting the cache", () => {
    const cache = new CacheManager<number>({ maxSize: 1 });
    cache.set("a", 1);
    cache.on("evict", () => {
      cache.set("nested", 2);
      cache.set("recursive", 3);
    });
    expect(() => cache.set("b", 4)).toThrow("during an eviction callback");
    expect(cache.size).toBe(1);
    expect(cache.get("nested")).toBe(2);
    cache.removeAllListeners();
    cache.set("next", 5);
    expect(cache.size).toBe(1);
    expect(cache.get("next")).toBe(5);
  });

  it("uses strict LRU when touchOnGet is enabled", () => {
    const cache = new CacheManager<string>({ maxSize: 2, touchOnGet: true });
    cache.set("a", "1");
    cache.set("b", "2");
    expect(cache.get("a")).toBe("1");
    cache.set("c", "3");

    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(false);
    expect(cache.has("c")).toBe(true);
  });

  it("moves overwrites to newest in strict LRU mode", () => {
    const cache = new CacheManager<string>({ maxSize: 2, touchOnGet: true });
    cache.set("a", "1");
    cache.set("b", "2");
    cache.set("a", "updated");
    cache.set("c", "3");

    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(false);
  });

  it("returns cached values without calling getOrSet factory", async () => {
    const cache = new CacheManager<string>();
    const factory = vi.fn(() => "created");
    cache.set("key", "cached");

    await expect(cache.getOrSet("key", factory)).resolves.toBe("cached");
    expect(factory).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent getOrSet factories", async () => {
    const cache = new CacheManager<string>();
    let resolveFactory!: (value: string) => void;
    const factory = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveFactory = resolve;
        }),
    );

    const first = cache.getOrSet("key", factory);
    const second = cache.getOrSet("key", factory);
    await Promise.resolve();
    resolveFactory("created");

    await expect(first).resolves.toBe("created");
    await expect(second).resolves.toBe("created");
    expect(factory).toHaveBeenCalledTimes(1);
    expect(cache.get("key")).toBe("created");
  });

  it("does not store a factory result after deletion", async () => {
    const cache = new CacheManager<string>();
    let resolveFactory!: (value: string) => void;
    const pending = cache.getOrSet(
      "key",
      () =>
        new Promise<string>((resolve) => {
          resolveFactory = resolve;
        }),
    );
    await Promise.resolve();

    expect(cache.delete("key")).toBe(false);
    resolveFactory("late value");
    await expect(pending).resolves.toBe("late value");
    expect(cache.get("key")).toBeUndefined();
  });

  it("keeps newer getOrSet requests after set, delete, or clear invalidation", async () => {
    for (const invalidate of [
      (cache: CacheManager<string>) => {
        cache.set("key", "explicit");
        cache.delete("key");
      },
      (cache: CacheManager<string>) => cache.delete("key"),
      (cache: CacheManager<string>) => cache.clear(),
    ]) {
      const cache = new CacheManager<string>();
      const resolvers: Array<(value: string) => void> = [];
      const factory = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            resolvers.push(resolve);
          }),
      );

      const first = cache.getOrSet("key", factory);
      await Promise.resolve();
      invalidate(cache);
      const second = cache.getOrSet("key", factory);
      await Promise.resolve();

      resolvers[0]("stale");
      await expect(first).resolves.toBe("stale");
      expect(cache.get("key")).toBeUndefined();

      resolvers[1]("fresh");
      await expect(second).resolves.toBe("fresh");
      expect(cache.get("key")).toBe("fresh");
      expect(factory).toHaveBeenCalledTimes(2);
    }
  });

  it("does not retain invalidation generations after set, delete, or clear", async () => {
    const cache = new CacheManager<string>();
    const resolvers: Array<(value: string) => void> = [];
    const requests: Array<Promise<string>> = [];

    for (let index = 0; index < 100; index += 1) {
      const key = `key-${index}`;
      requests.push(
        cache.getOrSet(
          key,
          () =>
            new Promise<string>((resolve) => {
              resolvers.push(resolve);
            }),
        ),
      );
    }
    await Promise.resolve();

    cache.set("key-0", "explicit");
    cache.delete("key-1");
    cache.clear();
    for (const resolve of resolvers) resolve("late");
    await expect(Promise.all(requests)).resolves.toHaveLength(100);

    expect(cache.size).toBe(0);
    expect(cache).not.toHaveProperty("generations");
  });

  it("does not store or read values when disabled", async () => {
    const cache = new CacheManager<string>({ enabled: false });
    const factory = vi.fn(() => "created");
    cache.set("key", "value");

    expect(cache.get("key")).toBeUndefined();
    expect(cache.has("key")).toBe(false);
    expect(cache.size).toBe(0);
    await expect(cache.getOrSet("key", factory)).resolves.toBe("created");
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("emits hit, miss, set, expire, and evict events", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const cache = new CacheManager<string>({ maxSize: 1, ttl: 100 });
    const events = {
      hit: vi.fn(),
      miss: vi.fn(),
      set: vi.fn(),
      evict: vi.fn(),
      expire: vi.fn(),
    };

    cache.on("hit", events.hit);
    cache.on("miss", events.miss);
    cache.on("set", events.set);
    cache.on("evict", events.evict);
    cache.on("expire", events.expire);
    cache.set("a", "1");
    expect(cache.get("a")).toBe("1");
    expect(cache.get("missing")).toBeUndefined();
    cache.set("b", "2");
    vi.setSystemTime(1_100);
    expect(cache.get("b")).toBeUndefined();

    expect(events.set).toHaveBeenCalledTimes(2);
    expect(events.hit).toHaveBeenCalledWith("a", "1");
    expect(events.miss).toHaveBeenCalledWith("missing");
    expect(events.evict).toHaveBeenCalledWith("a", "1");
    expect(events.expire).toHaveBeenCalledWith("b", "2");
  });

  it("supports listener removal and method chaining", () => {
    const cache = new CacheManager<string>();
    const listener = vi.fn();

    expect(cache.on("hit", listener)).toBe(cache);
    expect(cache.off("hit", listener)).toBe(cache);
    expect(cache.removeAllListeners()).toBe(cache);
    cache.set("key", "value");
    cache.get("key");

    expect(listener).not.toHaveBeenCalled();
  });
});
