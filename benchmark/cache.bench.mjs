const allocations = process.env.BENCH_ALLOCATIONS !== "0";
const { Session } = allocations ? await import("node:inspector") : {};
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { CacheManager } from "../dist/index.js";

function integer(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new Error(`${name} must be a positive integer`);
  return value;
}
const rounds = integer("BENCH_ROUNDS", 3);
const warmup = integer("BENCH_WARMUP_MS", 200);
const duration = integer("BENCH_DURATION_MS", 300);
const samples = integer("BENCH_SAMPLES", 5000);
const iterations = integer("BENCH_ALLOCATION_ITERATIONS", 20000);
const capacity = 128;
const keys = Array.from({ length: capacity * 2 }, (_, i) => `key-${i}`);
const payload = { duration: 12, operationKey: "GET /widgets", bytesReceived: 128 };
let sink;

function setup(name) {
  const map = name.startsWith("map/");
  const lru = name.includes("lru");
  const cache = map
    ? new Map()
    : new CacheManager({
        maxSize: capacity,
        ttl: name.includes("ttl") ? 3_600_000 : Infinity,
        touchOnGet: lru,
      });
  if (name.includes("listener")) cache.on("evict", () => {});
  for (let i = 0; i < capacity; i++) cache.set(keys[i], payload);
  let cursor = 0;
  const sumValue = (value) => {
    sink = value.duration;
  };
  if (name.endsWith("get"))
    return () => {
      sink = cache.get(keys[cursor++ % capacity]);
    };
  if (name.endsWith("overwrite")) return () => cache.set(keys[cursor++ % capacity], payload);
  if (name.includes("evict"))
    return () => {
      const key = keys[cursor++ % keys.length];
      if (map && cache.size >= capacity && !cache.has(key)) cache.delete(cache.keys().next().value);
      cache.set(key, payload);
    };
  if (name.endsWith("to-array"))
    return () => {
      sink = cache.toArray();
    };
  if (name.endsWith("values-array"))
    return () => {
      sink = Array.from(cache.values());
    };
  if (name.endsWith("values-scan"))
    return () => {
      let total = 0;
      for (const value of cache.values()) total += value.duration;
      sink = total;
    };
  if (name.endsWith("prune"))
    return () => {
      sink = cache.prune();
    };
  if (name.endsWith("size"))
    return () => {
      sink = cache.size;
    };
  if (name.endsWith("forEach")) return () => cache.forEach(sumValue);
  throw new Error(`Unknown case: ${name}`);
}

const cases = [
  "map/get",
  "fifo/get",
  "fifo-ttl/get",
  "lru/get",
  "map/overwrite",
  "fifo/overwrite",
  "map/evict",
  "fifo/evict",
  "fifo-ttl/evict",
  "fifo-listener/evict",
  "lru/evict",
  "map/values-array",
  "fifo/values-array",
  "fifo-ttl/values-array",
  "fifo/to-array",
  "fifo-ttl/to-array",
  "map/values-scan",
  "fifo/values-scan",
  "fifo-ttl/values-scan",
  "map/forEach",
  "fifo/forEach",
  "fifo-ttl/forEach",
  "fifo-ttl/prune",
  "fifo-ttl/size",
];

function post(session, method, params = {}) {
  return new Promise((resolve, reject) =>
    session.post(method, params, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    }),
  );
}

async function measure(name) {
  // Separate instances keep setup and state from one phase out of another phase.
  const throughput = setup(name);
  let deadline = performance.now() + warmup;
  while (performance.now() < deadline) for (let i = 0; i < 256; i++) throughput();
  const start = performance.now();
  deadline = start + duration;
  let count = 0;
  do {
    for (let i = 0; i < 256; i++) throughput();
    count += 256;
  } while (performance.now() < deadline);
  const ops = count / ((performance.now() - start) / 1000);

  const latency = setup(name);
  for (let i = 0; i < 10000; i++) latency();
  const times = new Float64Array(samples);
  for (let i = 0; i < samples; i++) {
    const before = performance.now();
    latency();
    times[i] = (performance.now() - before) * 1000;
  }
  times.sort();

  let bytes = 0;
  const sites = new Map();
  if (allocations) {
    const operation = setup(name);
    for (let i = 0; i < 10000; i++) operation();
    const session = new Session();
    session.connect();
    let profile;
    try {
      await post(session, "HeapProfiler.startSampling", {
        samplingInterval: 1024,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
      for (let i = 0; i < iterations; i++) operation();
      ({ profile } = await post(session, "HeapProfiler.stopSampling"));
    } finally {
      session.disconnect();
    }
    const nodes = [profile.head];
    while (nodes.length) {
      const node = nodes.pop();
      bytes += node.selfSize;
      if (node.selfSize) {
        const frame = node.callFrame;
        const site = `${frame.functionName || "(anonymous)"} ${frame.url}:${frame.lineNumber + 1}`;
        sites.set(site, (sites.get(site) ?? 0) + node.selfSize);
      }
      nodes.push(...node.children);
    }
  }
  return {
    name,
    observed: sink !== undefined,
    ops,
    p50: times[Math.floor(samples * 0.5)],
    p95: times[Math.floor(samples * 0.95)],
    bytes: allocations ? bytes / iterations : null,
    sites: [...sites]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([site, size]) => ({ site, bytes: size / iterations })),
  };
}

if (process.argv[2] === "--case") {
  console.log(JSON.stringify(await measure(process.argv[3])));
} else {
  const filter = new RegExp(process.env.BENCH_FILTER ?? ".");
  const selected = cases.filter((name) => filter.test(name));
  if (!selected.length) throw new Error("BENCH_FILTER matched no cases");
  const results = new Map(selected.map((name) => [name, []]));
  for (let round = 0; round < rounds; round++) {
    const ordered = round % 2 ? [...selected].reverse() : selected;
    for (const name of ordered) {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--case", name], {
        encoding: "utf8",
        timeout: 60000,
      });
      if (child.status !== 0)
        throw new Error(`${name}: ${child.stderr || child.error || child.stdout}`);
      const result = JSON.parse(child.stdout);
      results.get(name).push(result);
      console.log(JSON.stringify({ round: round + 1, ...result }));
    }
  }
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const runtime =
    typeof Bun !== "undefined"
      ? `Bun ${Bun.version}`
      : typeof Deno !== "undefined"
        ? `Deno ${Deno.version.deno}`
        : `Node ${process.version}`;
  console.log(
    `${runtime}; ${capacity} entries; fresh process per case/round; p50/p95 in µs; sampled B/op`,
  );
  console.table(
    [...results].map(([name, rows]) => ({
      case: name,
      "ops/s": Math.round(median(rows.map((r) => r.ops))),
      p50: median(rows.map((r) => r.p50)).toFixed(3),
      p95: median(rows.map((r) => r.p95)).toFixed(3),
      "sampled B/op": allocations ? median(rows.map((r) => r.bytes)).toFixed(2) : "n/a",
    })),
  );
}
