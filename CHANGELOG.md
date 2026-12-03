# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.2] - 2026-12-03

### Added

- Live `values()` and `forEach()` traversal in insertion order, with lazy expiration and no LRU touches or hit/miss events. Consumers can collect cache history without maintaining a second index.
- `toArray()` collects current values directly into a new shallow array in insertion order, avoiding the public iterator overhead of `Array.from(cache.values())`. Per-entry TTL checks and mutations from expiration listeners remain visible during collection.
- A standalone benchmark covering reads, overwrites, eviction, traversal, array collection and TTL, with Map controls, throughput, p50/p95 latency and optional Node/V8 allocation sampling. Timing-only runs support Bun and Deno.

### Fixed

- Prevent unbounded retention of invalidated pending-request generation metadata.
- Enforce `maxSize` during reentrant eviction callbacks and prevent recursive eviction.

### Changed

- `values()` projects native Map iterator results without allocating an additional result wrapper for each value; exhausted or closed iterators remain finished.
- Capacity eviction reuses the detached internal list node for the replacement entry, reducing allocation without mutating previously returned `CacheEntry` objects.
- `prune()` and TTL-aware `size` traverse stored entries directly, avoiding temporary key/value tuples while retaining per-entry TTL checks and live expiration events.
- Eviction now removes the entry before notifying listeners. An insertion throws if an eviction callback refills the cache or attempts recursive eviction; completed callback mutations are not rolled back.

## [0.3.0] - 2026-08-26

### Changed

- **Breaking:** default `maxSize` and `ttl` are now `Infinity`, and `touchOnGet` defaults to `false`; a finite cache with `touchOnGet: false` uses FIFO eviction, while `touchOnGet: true` opts in to strict LRU behavior.
- LRU ordering uses an intrusive doubly linked list to avoid iterator allocation during eviction.
- Eviction skips an unnecessary storage lookup when no `evict` listener is registered.
- The hot `get()` path avoids an intermediate cache-entry lookup.
- Updates to existing keys reuse their LRU node, avoiding redundant Map delete/set operations while preserving reentrant eviction checks.
- LRU reads avoid reordering an entry that is already the newest entry.

### Fixed

- Expired entries are removed lazily on access or by calling `prune()`.

## [0.2.0] - 2026-08-21

### Added

- `prune()` to remove expired entries explicitly and report how many were removed.

### Changed

- `size` now excludes expired entries.
- `getOrSet()` bypasses cache lookup and request deduplication when caching is disabled.
- `delete()`, `clear()`, and manual `set()` now invalidate an in-flight factory for the same key.
- Cache configuration validates `maxSize` and `ttl` values.
- Event listener storage no longer uses `any` or `Function`.
- Package `module` metadata points to the published ESM bundle.
- Development dependencies were updated.

### Fixed

- Pending factories can no longer restore a value after its key is deleted or the cache is cleared.
- A completed older factory can no longer remove a newer pending request for the same key.
- `getOrSet()` correctly treats a cached `undefined` as a cache hit.
- TTL expires at its exact deadline.

## [0.1.0] - 2026-07-01

### Added

- Initial release with in-memory caching, TTL, LRU eviction, request deduplication, and cache events.
