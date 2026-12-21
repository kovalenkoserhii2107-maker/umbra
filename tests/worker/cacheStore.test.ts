import { describe, expect, it } from "vitest";
import {
  SharedCache,
  memoryStore,
  sharedCache,
} from "../../worker/src/cacheStore";
import { cacheKey, cached } from "../../worker/src/http";
import type { Deps } from "../../worker/src/env";

/** Durable Objects of the test, one per name, as Cloudflare keeps them. */
function namespace() {
  const objects = new Map<string, SharedCache>();
  let trips = 0;
  return {
    trips: () => trips,
    objects,
    idFromName: (name: string) => name,
    get(id: unknown) {
      const name = String(id);
      if (!objects.has(name)) {
        const data = new Map<string, unknown>();
        objects.set(
          name,
          new SharedCache({
            storage: {
              get: async <T>(k: string) => data.get(k) as T | undefined,
              put: async <T>(k: string, v: T) => void data.set(k, v),
              deleteAll: async () => data.clear(),
              setAlarm: async () => undefined,
            },
          }),
        );
      }
      const object = objects.get(name)!;
      return {
        fetch: (url: string, init?: RequestInit) => {
          trips++;
          return object.fetch(new Request(url, init));
        },
      };
    },
  };
}

function worker(ns: ReturnType<typeof namespace>) {
  const tasks: Promise<unknown>[] = [];
  const deps = {
    cache: sharedCache(ns),
    waitUntil: (t: Promise<unknown>) => tasks.push(t),
  } as unknown as Deps;
  return { deps, done: () => Promise.all(tasks) };
}

describe("the worker's cache", () => {
  it("answers from memory, and another isolate from the shared store", async () => {
    const ns = namespace();
    let loads = 0;
    const load = async () => `{"n":${++loads}}`;
    const a = worker(ns);
    expect(await cached(a.deps, "k", 60, load)).toEqual({
      body: '{"n":1}',
      hit: false,
    });
    await a.done();
    const trips = ns.trips();
    expect((await cached(a.deps, "k", 60, load)).hit).toBe(true);
    expect(ns.trips()).toBe(trips);
    const b = worker(ns);
    expect(await cached(b.deps, "k", 60, load)).toEqual({
      body: '{"n":1}',
      hit: true,
    });
    expect(loads).toBe(1);
  });

  it("is only a miss when the store fails", async () => {
    const broken = sharedCache({
      idFromName: (n) => n,
      get: () => ({
        fetch: async () => {
          throw new Error("down");
        },
      }),
    });
    expect(await broken.match(cacheKey("k"))).toBeUndefined();
    await broken.put(
      cacheKey("k"),
      new Response("{}", { headers: { "Cache-Control": "max-age=60" } }),
    );
    expect(await (await broken.match(cacheKey("k")))?.text()).toBe("{}");
  });

  it("forgets what is out of date and keeps memory small", () => {
    let now = 0;
    const m = memoryStore(() => now);
    m.set("a", { body: "x", until: 10 });
    expect(m.get("a")?.body).toBe("x");
    now = 10;
    expect(m.get("a")).toBeUndefined();
    for (let i = 0; i < 100; i++)
      m.set(`k${i}`, { body: "y".repeat(200_000), until: 1000 });
    expect(m.get("k0")).toBeUndefined();
    expect(m.get("k99")).toBeDefined();
  });
});
