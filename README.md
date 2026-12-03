# hcacher

Flexible in-memory cache manager with optional TTL, FIFO or strict-LRU eviction, and an event bus.

> English | [Русский](https://github.com/dirold2/hcacher/tree/main/lang/ru)

[![npm version](https://img.shields.io/npm/v/hcacher)](https://www.npmjs.com/package/hcacher)
[![npm downloads](https://img.shields.io/npm/dm/hcacher)](https://www.npmjs.com/package/hcacher)
[![license](https://img.shields.io/npm/l/hcacher)](./LICENSE)
[![typescript](https://img.shields.io/badge/TypeScript-strict-blue)](https://www.typescriptlang.org/)

## Install

```sh
npm install hcacher
```

```sh
pnpm install hcacher
```

```sh
bun install hcacher
```

## Usage

```ts
import { CacheManager } from "hcacher";

// Basic usage
const cache = new CacheManager<string>({ maxSize: 100, ttl: 60_000 });
cache.set("key", "value");
console.log(cache.get("key")); // "value"

// With factory (deduplicates concurrent requests)
const result = await cache.getOrSet("key", async () => {
  const res = await fetch("https://api.example.com/data");
  return res.json();
});

// Events
cache.on("hit", (key, data) => console.log(`Cache hit: ${key}`));
cache.on("miss", (key) => console.log(`Cache miss: ${key}`));
cache.on("evict", (key, data) => console.log(`Evicted: ${key}`));
cache.on("expire", (key, data) => console.log(`Expired: ${key}`));
```

## API

### `new CacheManager<T>(options?)`

| Option       | Default    | Description                                                           |
| ------------ | ---------- | --------------------------------------------------------------------- |
| `maxSize`    | `Infinity` | Positive safe-integer maximum entries; `Infinity` disables eviction   |
| `ttl`        | `Infinity` | Non-negative lifetime in milliseconds; `Infinity` disables expiration |
| `touchOnGet` | `false`    | Enables strict LRU; otherwise a bounded cache uses FIFO eviction      |
| `enabled`    | `true`     | Enables or disables caching                                           |

```ts
// Defaults: unbounded cache, no expiration. Set finite limits for long-running services.
new CacheManager<string>();

// Bounded caches use FIFO by default: reads and overwrites preserve insertion order.
new CacheManager<string>({ maxSize: 100, ttl: 30_000 });

// Opt in to strict LRU: reads and overwrites move an entry to the newest position.
new CacheManager<string>({ maxSize: 100, ttl: 30_000, touchOnGet: true });

// Positional arguments are also supported.
new CacheManager<string>(100, 30_000, true, true);
```

### Eviction behavior

- With `maxSize: Infinity` (the default), no entries are evicted for capacity.
- With finite `maxSize` and `touchOnGet: false` (the default), the oldest inserted entry is evicted first (FIFO). Reading or overwriting an existing entry does not change its position.
- With finite `maxSize` and `touchOnGet: true`, the least recently used entry is evicted first (strict LRU). Reading or overwriting an existing entry moves it to the newest position.
- `evict` is emitted synchronously after removal. If its listener fills the cache again, the outer insertion throws unless the listener inserted that same key. An insertion requiring another eviction inside an `evict` listener also throws. Listener exceptions propagate; changes already made are not rolled back.

### Methods

- **`get(key)`** — Get value by key. Returns `undefined` on miss or expiration.
- **`getEntry(key)`** — Get full entry with `etag`/`lastModified` metadata.
- **`set(key, data, meta?)`** — Store value with optional `etag`/`lastModified`.
- **`getOrSet(key, factory, meta?)`** — Get or create via factory.
  Deduplicates concurrent calls for the same key. `set`, `delete`, and `clear` invalidate pending results but do not cancel the factory; existing callers still receive its result.
- **`has(key)`** — Check if key exists and is not expired.
- **`delete(key)`** — Remove an entry and invalidate its pending factory.
- **`clear()`** — Remove all entries and invalidate all pending factories.
- **`prune()`** — Remove expired entries and return their count.
- **`size`** — Current number of non-expired entries. With finite TTL it scans entries in O(n), removes expired entries and synchronously emits `expire` events.

- **`toArray()`** — Collect unexpired values directly into a new shallow array in insertion order. Prefer this to `Array.from(cache.values())` when an array is needed; TTL checks and `expire` listener mutations remain live during collection.
- **`values()`** — Live iterator over unexpired values in insertion order (not LRU order).
- **`forEach(callback, thisArg?)`** — Visit unexpired values as `callback(value, key, cache)` without creating a result array.

Traversal checks TTL on each visit, removes expired entries and emits `expire`, but does not emit `hit`/`miss` or update LRU order. It observes additions and overwrites and skips deleted entries. Exhausted iterators stay finished. As with Map traversal, callbacks or expiration listeners that continually insert entries can prevent traversal from finishing.

### Events

| Event    | Payload       | Description                                     |
| -------- | ------------- | ----------------------------------------------- |
| `hit`    | `(key, data)` | Cache hit                                       |
| `miss`   | `(key)`       | Cache miss                                      |
| `set`    | `(key, data)` | Entry stored                                    |
| `evict`  | `(key, data)` | Entry evicted because the bounded cache is full |
| `expire` | `(key, data)` | Entry expired (TTL)                             |

## Benchmarks

```sh
bun run benchmark
# After building, focus on traversal and allocation sites:
BENCH_FILTER='values|forEach|to-array' node benchmark/cache.bench.mjs
# Timing only on Bun or Deno (no Node allocation profiler):
BENCH_ALLOCATIONS=0 bun benchmark/cache.bench.mjs
BENCH_ALLOCATIONS=0 deno run -A benchmark/cache.bench.mjs
```

`benchmark/cache.bench.mjs` compares Map controls with FIFO, TTL, LRU and eviction-listener paths on 128 entries. Each case and round runs in a fresh Node process; order reverses between rounds. It reports median throughput, p50/p95 latency in microseconds and V8 sampled B/op, with the top five allocation sites per round. Latency and allocation phases are separate; setup is excluded. Values and keys are prebuilt, so insertion cases measure cache overhead, not payload creation. One traversal operation visits the entire cache. Map controls do not implement TTL or cache events.

Defaults: `BENCH_ROUNDS=3`, `BENCH_WARMUP_MS=200`, `BENCH_DURATION_MS=300`, `BENCH_SAMPLES=5000`, `BENCH_ALLOCATION_ITERATIONS=20000`. `BENCH_FILTER` is a regular expression. Run against a fresh build without competing workloads.


Allocation sampling uses a 1024-byte interval and includes collected objects. B/op estimates allocations, not retained heap, exact counts or per-request percentiles. Profiling can change optimization behavior. Small values near zero are profiler noise, not proof of zero allocation. Latency includes timer overhead; prefer batched throughput for very short operations. Site locations refer to minified `dist` code or runtime internals. Results apply only to the measured Node version, not Bun, Deno or browsers.

## License

MIT
